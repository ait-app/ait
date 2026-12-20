//! Batched snapshot reads: two Git processes resolve and read any number of `revision:path` blobs.

use std::collections::HashMap;
use std::path::Path;

use super::{GitInvocation, GitRunOptions, READ_TIMEOUT, run_git_raw};

/// Upper bound of one `--batch-check` answer line beyond the echoed request.
const CHECK_LINE_BYTES: u64 = 160;

/// A blob that a `revision:path` request names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct BlobId {
    /// Full object name; immutable, so it keys content caches.
    pub(super) oid: String,
    /// Content size in bytes.
    pub(super) size: u64,
}

const OPTIONS: GitRunOptions = GitRunOptions {
    timeout: READ_TIMEOUT,
    noninteractive: false,
};

/// Resolve every `revision:path` request with one `git cat-file --batch-check`.
///
/// # Returns
/// One entry per request, in order; `None` for a missing object, a non-blob, a failed Git run,
/// or a request that cannot be written on one line.
pub(super) fn resolve(cwd: &Path, requests: &[String]) -> Vec<Option<BlobId>> {
    let mut resolved = vec![None; requests.len()];
    let sendable = requests
        .iter()
        .enumerate()
        .filter(|(_, request)| !request.contains(['\n', '\r']))
        .collect::<Vec<_>>();
    if sendable.is_empty() {
        return resolved;
    }
    let mut input = String::new();
    for (_, request) in &sendable {
        input.push_str(request);
        input.push('\n');
    }
    let limit = u64::try_from(input.len())
        .unwrap_or(u64::MAX)
        .saturating_add(
            CHECK_LINE_BYTES.saturating_mul(u64::try_from(sendable.len()).unwrap_or(u64::MAX)),
        );
    let Ok(output) = run_git_raw(
        cwd,
        GitInvocation {
            arguments: &[
                "cat-file",
                "--batch-check=%(objectname) %(objecttype) %(objectsize)",
            ],
            input: Some(input.as_bytes()),
            accepted_exit_codes: &[0],
            output_limit: limit,
        },
        OPTIONS,
    ) else {
        return resolved;
    };
    let answers = String::from_utf8_lossy(&output.stdout);
    for ((index, _), answer) in sendable.into_iter().zip(answers.lines()) {
        resolved[index] = parse_check(answer);
    }
    resolved
}

fn parse_check(answer: &str) -> Option<BlobId> {
    let mut fields = answer.split(' ');
    let (oid, kind, size) = (fields.next()?, fields.next()?, fields.next()?);
    if kind != "blob" || fields.next().is_some() {
        return None;
    }
    Some(BlobId {
        oid: oid.to_owned(),
        size: size.parse().ok()?,
    })
}

/// Read the blobs `ids` with one `git cat-file --batch`.
///
/// # Returns
/// Content by object name, decoded as lossy UTF-8 like other Git output; empty when Git fails.
pub(super) fn read<'a>(cwd: &Path, ids: &[&'a BlobId]) -> HashMap<&'a str, String> {
    let mut contents = HashMap::with_capacity(ids.len());
    if ids.is_empty() {
        return contents;
    }
    let mut input = String::new();
    let mut limit = 0_u64;
    for id in ids {
        input.push_str(&id.oid);
        input.push('\n');
        limit = limit
            .saturating_add(id.size)
            .saturating_add(CHECK_LINE_BYTES);
    }
    let Ok(output) = run_git_raw(
        cwd,
        GitInvocation {
            arguments: &["cat-file", "--batch"],
            input: Some(input.as_bytes()),
            accepted_exit_codes: &[0],
            output_limit: limit,
        },
        OPTIONS,
    ) else {
        return contents;
    };
    let mut rest = output.stdout.as_slice();
    for id in ids {
        let Some(content) = next_object(&mut rest, id) else {
            break;
        };
        contents.insert(
            id.oid.as_str(),
            String::from_utf8_lossy(content).into_owned(),
        );
    }
    contents
}

/// Split the next `<oid> <type> <size>\n<content>\n` record for `id` off `rest`.
fn next_object<'a>(rest: &mut &'a [u8], id: &BlobId) -> Option<&'a [u8]> {
    let header_end = memchr::memchr(b'\n', rest)?;
    let header = std::str::from_utf8(&rest[..header_end]).ok()?;
    let found = parse_check(header)?;
    if found != *id {
        return None;
    }
    let start = header_end + 1;
    let end = start.checked_add(usize::try_from(found.size).ok()?)?;
    let content = rest.get(start..end)?;
    *rest = rest.get(end + 1..)?;
    Some(content)
}

#[cfg(test)]
mod tests;
