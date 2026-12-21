//! Extract the embedded `Model` enum descriptor on demand for optional SQLite recovery.
//!
//! Live harness extensions are not gated on this file; recovery skips gracefully if absent.

use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use super::history::wire::{Field, Message};

const CHUNK: usize = 64 * 1024;
const LIMIT: u64 = 512 * 1024 * 1024;
/// Upper bound on the embedded `codeium_common.proto` file descriptor.
const WINDOW: u64 = 2 * 1024 * 1024;
const MODEL_DESCRIPTOR: &[u8] = b"third_party/jetski/codeium_common_pb/codeium_common.proto";

/// Read the embedded `codeium_common.proto` descriptor from `program` with bounded memory.
/// The executable is inspected and never launched; returns `None` if absent or unreadable.
pub(super) fn model_descriptor(program: &Path) -> Option<Vec<u8>> {
    scan_model_descriptor(program).ok().flatten()
}

fn scan_model_descriptor(program: &Path) -> std::io::Result<Option<Vec<u8>>> {
    let mut file = File::open(program)?;
    let before = file.metadata()?;
    if !before.is_file() || before.len() > LIMIT {
        return Ok(None);
    }
    // A serialized `FileDescriptorProto` starts with field 1, its short file name.
    let marker = [
        &[
            10,
            u8::try_from(MODEL_DESCRIPTOR.len()).expect("short descriptor name"),
        ],
        MODEL_DESCRIPTOR,
    ]
    .concat();
    let finder = memchr::memmem::Finder::new(&marker);
    let overlap = marker.len() - 1;
    let mut buffer = vec![0; CHUNK + overlap];
    let mut retained = 0;
    let mut position = 0;
    let found = loop {
        let read = file.read(&mut buffer[retained..])?;
        if read == 0 {
            return Ok(None);
        }
        let size = retained + read;
        let end = position + u64::try_from(size).expect("bounded buffer");
        if let Some(offset) = finder.find(&buffer[..size]) {
            let start = position + u64::try_from(offset).expect("bounded offset");
            file.seek(SeekFrom::Start(start))?;
            let mut window = Vec::new();
            (&mut file).take(WINDOW).read_to_end(&mut window)?;
            let length = extent(&window);
            if length == 0 {
                return Ok(None);
            }
            window.truncate(length);
            break window;
        }
        retained = overlap.min(size);
        buffer.copy_within(size - retained..size, 0);
        position = end - u64::try_from(retained).expect("bounded overlap");
    };
    let after = file.metadata()?;
    Ok((before.len() == after.len() && before.modified()? == after.modified()?).then_some(found))
}

/// Length of the `FileDescriptorProto` at the start of `window`.
///
/// Serialized descriptors carry no length of their own, so the descriptor ends before the first
/// bytes that cannot be its next top-level field in ascending number order.
fn extent(window: &[u8]) -> usize {
    let mut fields = Message(window).fields();
    let mut previous = 0;
    let mut end = 0;
    while let Some(Ok((number, value))) = fields.next() {
        let expected = matches!(
            (number, value),
            (1..=9 | 12, Field::Bytes(_)) | (10 | 11 | 14, Field::Integer(_))
        );
        if !expected || number < previous || (number == 1 && previous == 1) {
            break;
        }
        previous = number;
        end = window.len() - fields.remaining();
    }
    end
}

#[cfg(test)]
mod tests;
