//! Read a Claude transcript backwards in bounded blocks. The first main record owns
//! the launch directory even after a shell changes directories later in the session.
use std::collections::HashSet;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use domain::agent_runtime::AgentPersistenceHandle;
use provider_core::ports::agent_session::{AgentSessionError as Error, AgentTurnEvent};
use provider_core::ports::native_history::HistoryPage;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{ClaudeClient, MAX_FRAME, Stream, project_dir, validate_handle};

const BLOCK: usize = 64 * 1024;
const PAGE_BYTES: u64 = 4 * 1024 * 1024;
const PAGE_RECORDS: usize = 100;

#[derive(Serialize, Deserialize, PartialEq)]
struct Cursor {
    before: u64,
    anchor: [u8; 32],
}

fn cursor(
    file: &mut File,
    handle: &AgentPersistenceHandle,
    cwd: &str,
    before: u64,
) -> Result<Cursor, Error> {
    let mut bytes = [0; 256];
    let length = usize::try_from(before)
        .unwrap_or(usize::MAX)
        .min(bytes.len());
    file.seek(SeekFrom::Start(before - length as u64))
        .and_then(|_| file.read_exact(&mut bytes[..length]))
        .map_err(|_| Error::Failed)?;
    if length == 0 || bytes[length - 1] != b'\n' {
        return Err(Error::Rejected);
    }
    let anchor = Sha256::new()
        .chain_update(&handle.session_id)
        .chain_update(cwd)
        .chain_update(before.to_le_bytes())
        .chain_update(&bytes[..length])
        .finalize()
        .into();
    Ok(Cursor { before, anchor })
}

/// Validate the launch record without replaying display items. Only a fresh session
/// may have no file. A missing accepted session must never be recreated.
fn open(
    client: &ClaudeClient,
    handle: &AgentPersistenceHandle,
    cwd: &str,
) -> Result<Option<File>, Error> {
    validate_handle(handle)?;
    let path = project_dir(client, cwd)?.join(format!("{}.jsonl", handle.session_id));
    match path.symlink_metadata() {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            super::super::rewind::fresh_history(handle, cwd)?.ok_or(Error::Unavailable)?;
            return Ok(None);
        }
        Ok(meta) if meta.is_file() => {}
        _ => return Err(Error::Failed),
    }
    let file = File::open(path).map_err(|_| Error::Failed)?;
    let mut reader = BufReader::new(&file);
    let mut line = Vec::new();
    loop {
        line.clear();
        Read::by_ref(&mut reader)
            .take(MAX_FRAME as u64)
            .read_until(b'\n', &mut line)
            .map_err(|_| Error::Failed)?;
        if line.last() != Some(&b'\n') {
            return Err(Error::Failed);
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let record: Value = serde_json::from_slice(&line).map_err(|_| Error::Failed)?;
        if record["isSidechain"] == true {
            continue;
        }
        check_id(&record, &handle.session_id)?;
        if let Some(launch) = record["cwd"].as_str() {
            if Path::new(launch)
                .canonicalize()
                .map_err(|_| Error::Rejected)?
                != Path::new(cwd).canonicalize().map_err(|_| Error::Rejected)?
            {
                return Err(Error::Rejected);
            }
            return Ok(Some(file));
        }
    }
}

fn check_id(record: &Value, id: &str) -> Result<(), Error> {
    if record["sessionId"]
        .as_str()
        .is_some_and(|actual| actual != id)
    {
        return Err(Error::Rejected);
    }
    Ok(())
}

/// Return recent optional observations for an existing writer, or none for a fresh one.
/// Invalid native identity or workspace prevents resumption. Display errors do not.
pub(crate) fn resume(
    client: &ClaudeClient,
    handle: &AgentPersistenceHandle,
    cwd: &str,
) -> Result<Option<Vec<Value>>, Error> {
    let Some(mut file) = open(client, handle, cwd)? else {
        return Ok(None);
    };
    let end = file.metadata().map_err(|_| Error::Failed)?.len();
    let records = match records(&mut file, end, &handle.session_id) {
        Ok((_, records)) => records,
        Err(Error::Rejected) => return Err(Error::Rejected),
        Err(_) => Vec::new(),
    };
    Ok(Some(records))
}

/// Return one chronological window or an error for a changed boundary or invalid record.
pub(crate) fn page(
    client: &ClaudeClient,
    handle: &AgentPersistenceHandle,
    cwd: &str,
    older: Option<&str>,
) -> Result<HistoryPage, Error> {
    let Some(mut file) = open(client, handle, cwd)? else {
        if older.is_some() {
            return Err(Error::Rejected);
        }
        return Ok(HistoryPage {
            entries: Vec::new(),
            older: None,
        });
    };
    let mut end = file.metadata().map_err(|_| Error::Failed)?.len();
    if let Some(older) = older {
        let saved: Cursor = serde_json::from_str(older).map_err(|_| Error::Rejected)?;
        if saved.before >= end || cursor(&mut file, handle, cwd, saved.before)? != saved {
            return Err(Error::Rejected);
        }
        end = saved.before;
    }
    loop {
        let (before, window) = records(&mut file, end, &handle.session_id)?;
        let mut stream = Stream::replay(client.images.clone());
        let mut entries = Vec::new();
        for record in window {
            stream.record(&record)?;
            if record["type"] == "result" {
                stream.result_text(&record, &handle.session_id)?;
            }
            for event in stream.events.drain(..) {
                if let AgentTurnEvent::Timeline(entry) = event {
                    entries.push(entry);
                }
            }
        }
        if entries.is_empty() && before > 0 {
            end = before;
            continue;
        }
        let metadata = |key: &str| handle.metadata.as_ref().and_then(|meta| meta.get(key));
        provider_native::notes::Notes::restore(metadata("controlNotes"))?.history(&mut entries);
        let inputs = super::super::inputs::Inputs::restore(metadata("clientMessageIds"))?;
        for entry in &mut entries {
            inputs.decorate(entry);
        }
        let older = if before > 0 {
            Some(
                serde_json::to_string(&cursor(&mut file, handle, cwd, before)?)
                    .map_err(|_| Error::Failed)?,
            )
        } else {
            None
        };
        return Ok(HistoryPage { entries, older });
    }
}

/// Walk complete lines in reverse. Keep a tool result with the call needed to project it.
fn records(file: &mut File, end: u64, id: &str) -> Result<(u64, Vec<Value>), Error> {
    let mut position = end;
    let mut block = vec![0; BLOCK];
    let mut line = Vec::new();
    let mut records = Vec::new();
    let mut pending = HashSet::new();
    while position > 0 {
        let count = usize::try_from(position).unwrap_or(usize::MAX).min(BLOCK);
        position -= count as u64;
        file.seek(SeekFrom::Start(position))
            .and_then(|_| file.read_exact(&mut block[..count]))
            .map_err(|_| Error::Failed)?;
        for index in (0..count).rev() {
            let offset = position + index as u64;
            let byte = block[index];
            if offset + 1 == end {
                if byte != b'\n' {
                    return Err(Error::Failed);
                }
                continue;
            }
            if byte != b'\n' {
                line.push(byte);
                if line.len() >= MAX_FRAME {
                    return Err(Error::Failed);
                }
                if offset > 0 {
                    continue;
                }
            }
            let before = offset + u64::from(byte == b'\n');
            if !line.iter().all(u8::is_ascii_whitespace) {
                line.reverse();
                let record: Value = serde_json::from_slice(&line).map_err(|_| Error::Failed)?;
                if record["isSidechain"] != true {
                    check_id(&record, id)?;
                    for part in record["message"]["content"]
                        .as_array()
                        .into_iter()
                        .flatten()
                    {
                        if part["type"] == "tool_result"
                            && let Some(call) = part["tool_use_id"].as_str()
                        {
                            pending.insert(call.to_owned());
                        } else if part["type"] == "tool_use"
                            && let Some(call) = part["id"].as_str()
                        {
                            pending.remove(call);
                        }
                    }
                    records.push(record);
                }
            }
            line.clear();
            if (records.len() >= PAGE_RECORDS || end - before >= PAGE_BYTES) && pending.is_empty() {
                records.reverse();
                return Ok((before, records));
            }
            if records.len() >= super::MAX_RECORDS || end - before >= super::MAX_HISTORY {
                return Err(Error::Failed);
            }
        }
    }
    records.reverse();
    Ok((0, records))
}
