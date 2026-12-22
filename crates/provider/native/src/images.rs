//! Private content-addressed provider image artifacts shared by live and history projections.

use std::borrow::Cow;
use std::fmt::Write as _;
use std::io::Write;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use provider_core::ports::agent_session::AgentSessionError;
use provider_core::protocol::prompt::BOT_INPUT_IMAGES;

/// Display text for a native image whose source is missing or can no longer be read.
pub const UNAVAILABLE_IMAGE: &str = "[Image attachment]";

/// Private directory for rendered native image artifacts referenced from timeline Markdown.
#[derive(Debug, Clone)]
pub struct ImageStore {
    directory: PathBuf,
}

impl Default for ImageStore {
    fn default() -> Self {
        Self::new(std::env::temp_dir().join(format!("ait-provider-images-{}", std::process::id())))
    }
}

impl ImageStore {
    /// Store artifacts under `directory`; nothing is created until an image is rendered.
    #[must_use]
    pub const fn new(directory: PathBuf) -> Self {
        Self { directory }
    }

    /// Render a native image as a Markdown image link to its URL or private artifact.
    ///
    /// # Errors
    /// Returns unsupported content, invalid data or private artifact storage failures.
    pub fn render(&self, image: &Value) -> Result<String, AgentSessionError> {
        Ok(format!("![Image]({})", encode_source(&self.source(image)?)))
    }

    /// Resolve a native image to a URL or private artifact path without embedding its bytes.
    /// # Errors
    /// Returns unsupported content, invalid data or private artifact storage failures.
    pub fn source<'a>(&self, image: &'a Value) -> Result<Cow<'a, str>, AgentSessionError> {
        let source = image.as_str().or_else(|| {
            ["path", "savedPath", "saved_path", "url"]
                .into_iter()
                .find_map(|key| image[key].as_str())
        });
        if let Some(source) = source.filter(|source| {
            !source.starts_with("data:")
                && (source.starts_with("http://")
                    || source.starts_with("https://")
                    || windows_path(source)
                    || Path::new(source).is_absolute())
        }) {
            if source.chars().any(char::is_control) {
                return Err(AgentSessionError::Failed);
            }
            return Ok(Cow::Borrowed(source));
        }
        let data = image["data"]
            .as_str()
            .or_else(|| image["source"]["data"].as_str())
            .or(source)
            .ok_or(AgentSessionError::Failed)?;
        let mime = image["mimeType"]
            .as_str()
            .or_else(|| image["mime_type"].as_str())
            .or_else(|| image["source"]["media_type"].as_str())
            .unwrap_or("image/png");
        let (mime, data) = if let Some(url) = data.strip_prefix("data:") {
            url.split_once(";base64,")
                .ok_or(AgentSessionError::Failed)?
        } else {
            (mime, data)
        };
        let extension = match mime {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            "image/webp" => "webp",
            "image/bmp" => "bmp",
            "image/tiff" => "tiff",
            _ => return Err(AgentSessionError::Failed),
        };
        // Match Paseo's provider-image-output materialization: native image output
        // is not subject to the size limit on client-uploaded prompt images.
        if data.is_empty() {
            return Err(AgentSessionError::Failed);
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| AgentSessionError::Failed)?;
        let name = format!("{:x}.{extension}", Sha256::digest(&bytes));
        // The Host already keeps the picture of a Bot input, within a budget. Naming that file
        // keeps the same picture from also filling this directory, which nothing empties.
        let kept = self.directory.join(BOT_INPUT_IMAGES).join(&name);
        let path = if holds(&kept, &bytes) {
            kept
        } else {
            self.prepare()?;
            let path = self.directory.join(name);
            self.publish(&path, &bytes)?;
            path
        };
        path.into_os_string()
            .into_string()
            .map(Cow::Owned)
            .map_err(|_| AgentSessionError::Failed)
    }

    /// Keep `bytes` at `path` unless a complete copy is already there.
    fn publish(&self, path: &Path, bytes: &[u8]) -> Result<(), AgentSessionError> {
        match path.symlink_metadata() {
            Ok(_) if holds(path, bytes) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let mut temporary = tempfile::NamedTempFile::new_in(&self.directory)
                    .map_err(|_| AgentSessionError::Failed)?;
                temporary
                    .write_all(bytes)
                    .map_err(|_| AgentSessionError::Failed)?;
                temporary
                    .as_file()
                    .sync_all()
                    .map_err(|_| AgentSessionError::Failed)?;
                match temporary.persist_noclobber(path) {
                    Ok(_) => Ok(()),
                    Err(error)
                        if error.error.kind() == std::io::ErrorKind::AlreadyExists
                            && holds(path, bytes) =>
                    {
                        Ok(())
                    }
                    Err(_) => Err(AgentSessionError::Failed),
                }
            }
            Ok(_) | Err(_) => Err(AgentSessionError::Failed),
        }
    }

    fn prepare(&self) -> Result<(), AgentSessionError> {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder
            .create(&self.directory)
            .map_err(|_| AgentSessionError::Failed)?;
        let metadata = self
            .directory
            .symlink_metadata()
            .map_err(|_| AgentSessionError::Failed)?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(AgentSessionError::Failed);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if metadata.permissions().mode() & 0o077 != 0 {
                return Err(AgentSessionError::Failed);
            }
        }
        Ok(())
    }

    /// Split MCP result `content` into bounded display output and stored image references.
    ///
    /// # Errors
    ///
    /// Returns an [`AgentSessionError`] when an image cannot be stored.
    pub fn split(&self, content: &Value) -> Result<(Value, Vec<String>), AgentSessionError> {
        // MCP result metadata can contain opaque screenshot data. It is not display output,
        // so do not copy it into the bounded timeline projection.
        let mut output = match content {
            Value::Object(fields) => Value::Object(
                fields
                    .iter()
                    .filter(|(key, _)| key.as_str() != "_meta")
                    .map(|(key, value)| (key.clone(), value.clone()))
                    .collect(),
            ),
            _ => content.clone(),
        };
        let mut images = Vec::new();
        let blocks = if output.is_array() {
            output.as_array_mut()
        } else {
            output.get_mut("content").and_then(Value::as_array_mut)
        };
        if let Some(blocks) = blocks {
            for block in blocks {
                if block["type"] == "image" {
                    images.push(self.render(block)?);
                    *block = json!({"type":"text","text":"[Image]"});
                }
            }
        }
        Ok((output, images))
    }
}

/// Whether `path` is a regular file that holds exactly `bytes`.
fn holds(path: &Path, bytes: &[u8]) -> bool {
    path.symlink_metadata().is_ok_and(|metadata| {
        metadata.is_file()
            && !metadata.file_type().is_symlink()
            && metadata.len() == bytes.len() as u64
    }) && std::fs::read(path).is_ok_and(|stored| stored == bytes)
}

fn encode_source(source: &str) -> String {
    let normalized;
    let source = if windows_path(source) {
        normalized = source.replace('\\', "/");
        &normalized
    } else {
        source
    };
    let mut encoded = String::with_capacity(source.len());
    for byte in source.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~/:%?=&+#@".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

fn windows_path(source: &str) -> bool {
    source.starts_with("\\\\")
        || (source
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphabetic)
            && source.as_bytes().get(1) == Some(&b':')
            && source
                .as_bytes()
                .get(2)
                .is_some_and(|byte| matches!(byte, b'/' | b'\\')))
}

#[cfg(test)]
mod tests;
