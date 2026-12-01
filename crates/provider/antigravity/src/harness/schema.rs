//! Validate native descriptors before using private Connect methods or persisted protobufs.
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use sha2::{Digest, Sha256};

const CHUNK: usize = 64 * 1024;
const LIMIT: u64 = 512 * 1024 * 1024;
const MODEL_DESCRIPTOR: &[u8] = b"third_party/jetski/codeium_common_pb/codeium_common.proto";

struct Descriptor<'a> {
    name: &'a [u8],
    length: usize,
    digest: &'a str,
}

// Only descriptor hashes are retained, never the native executable or its prompt templates.
const DESCRIPTORS: &[Descriptor<'_>] = &[
    Descriptor {
        name: b"third_party/jetski/cortex_pb/cortex.proto",
        length: 222_054,
        digest: "4a5b6c669172fd779d88dede5f1242f571a55dd7a94268fee7427725cdb73ed4",
    },
    Descriptor {
        name: b"third_party/jetski/codeium_common_pb/codeium_common.proto",
        length: 188_522,
        digest: "841938a08467f1565c98716e4e1071bcc981f2c7cdfe604fd6f8361ee7e8cbef",
    },
    Descriptor {
        name: b"third_party/jetski/language_server_pb/language_server.proto",
        length: 169_374,
        digest: "893dc17f34bbddb6fac3eaa4d4d8b4c5b0c6018f8107b3efe2538bad22c553ec",
    },
];

/// Scan once with bounded memory; an unknown binary keeps ACP available without private controls.
pub(super) fn compatible(program: &Path) -> bool {
    verify(program, DESCRIPTORS).unwrap_or(false)
}

/// Read the model enum descriptor only after every required native fingerprint matches.
/// The executable is inspected with bounded memory and is never launched.
pub(super) fn verified_model_descriptor(program: &Path) -> Option<Vec<u8>> {
    scan(program, DESCRIPTORS, Some(MODEL_DESCRIPTOR))
        .ok()
        .flatten()
        .and_then(|verified| verified.captured)
}

struct Verified {
    captured: Option<Vec<u8>>,
}

fn verify(program: &Path, descriptors: &[Descriptor<'_>]) -> std::io::Result<bool> {
    Ok(scan(program, descriptors, None)?.is_some())
}

fn scan(
    program: &Path,
    descriptors: &[Descriptor<'_>],
    capture: Option<&[u8]>,
) -> std::io::Result<Option<Verified>> {
    let mut file = File::open(program)?;
    let before = file.metadata()?;
    if !before.is_file() || before.len() > LIMIT {
        return Ok(None);
    }
    let markers = descriptors
        .iter()
        .map(|descriptor| {
            let mut marker = vec![
                10,
                u8::try_from(descriptor.name.len()).expect("short descriptor name"),
            ];
            marker.extend_from_slice(descriptor.name);
            marker
        })
        .collect::<Vec<_>>();
    let finders = markers
        .iter()
        .map(memchr::memmem::Finder::new)
        .collect::<Vec<_>>();
    let overlap = markers.iter().map(Vec::len).max().unwrap_or(1) - 1;
    let mut verified = vec![false; descriptors.len()];
    let mut captured = None;
    let mut buffer = vec![0; CHUNK + overlap];
    let mut retained = 0;
    let mut position = 0;
    loop {
        let read = file.read(&mut buffer[retained..])?;
        if read == 0 {
            break;
        }
        let size = retained + read;
        let end = position + u64::try_from(size).expect("bounded buffer");
        for (index, finder) in finders.iter().enumerate() {
            if verified[index] {
                continue;
            }
            if let Some(offset) = finder.find(&buffer[..size]) {
                let start = position + u64::try_from(offset).expect("bounded offset");
                file.seek(SeekFrom::Start(start))?;
                let retain = capture == Some(descriptors[index].name);
                let Some(bytes) = read_verified(&mut file, &descriptors[index], retain)? else {
                    return Ok(None);
                };
                if retain {
                    captured = Some(bytes);
                }
                verified[index] = true;
                file.seek(SeekFrom::Start(end))?;
            }
        }
        if verified.iter().all(|value| *value) {
            break;
        }
        retained = overlap.min(size);
        buffer.copy_within(size - retained..size, 0);
        position = end - u64::try_from(retained).expect("bounded overlap");
    }
    let after = file.metadata()?;
    Ok((verified.iter().all(|value| *value)
        && before.len() == after.len()
        && before.modified()? == after.modified()?)
    .then_some(Verified { captured }))
}

fn read_verified(
    file: &mut File,
    descriptor: &Descriptor<'_>,
    retain: bool,
) -> std::io::Result<Option<Vec<u8>>> {
    let mut digest = Sha256::new();
    let mut remaining = descriptor.length;
    let mut buffer = vec![0; CHUNK];
    let mut captured = Vec::with_capacity(if retain { descriptor.length } else { 0 });
    while remaining > 0 {
        let length = remaining.min(buffer.len());
        file.read_exact(&mut buffer[..length])?;
        digest.update(&buffer[..length]);
        if retain {
            captured.extend_from_slice(&buffer[..length]);
        }
        remaining -= length;
    }
    Ok((format!("{:x}", digest.finalize()) == descriptor.digest).then_some(captured))
}

#[cfg(test)]
mod tests;
