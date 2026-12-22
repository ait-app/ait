//! Blocking adapter boundaries.
//!
//! Workspace file access and streaming ports.

use std::fmt::Debug;
use std::io::{Read, Write};

/// File access failure with a client-facing diagnostic.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct FileError(pub String);

impl From<std::io::Error> for FileError {
    fn from(error: std::io::Error) -> Self {
        Self(error.to_string())
    }
}

/// Directory entry category.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    /// Regular file or an in-scope symbolic link.
    File,
    /// Directory.
    Directory,
}

/// One directory entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileEntry {
    /// Display name.
    pub(crate) name: String,
    /// Workspace-relative path.
    pub(crate) path: String,
    /// Entry category.
    pub(crate) kind: EntryKind,
    /// Size in bytes.
    pub(crate) size: u64,
    /// ISO timestamp with millisecond precision.
    pub(crate) modified_at: String,
}

/// File metadata and opaque disk revision.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileInfo {
    /// Canonical scope captured while the file was opened.
    pub(crate) root: String,
    /// Canonical target captured while the file was opened.
    pub(crate) absolute_path: String,
    /// Workspace-relative path.
    pub(crate) path: String,
    /// Download name.
    pub(crate) file_name: String,
    /// Content type.
    pub mime_type: String,
    /// Classification.
    pub(crate) kind: FileKind,
    /// Size in bytes.
    pub size: u64,
    /// ISO modification timestamp.
    pub(crate) modified_at: String,
    /// High precision identity and modification token.
    pub(crate) revision: String,
}

/// Preview classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FileKind {
    /// UTF-8 text.
    Text,
    /// Recognized image extension.
    Image,
    /// Arbitrary binary data.
    Binary,
}

/// Observable file version, preserving missing-file subscriptions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileVersion {
    /// Current file metadata.
    Ready(FileInfo),
    /// The file no longer exists.
    Missing,
    /// The path cannot be inspected.
    Error(String),
}

/// Optimistic text write.
#[derive(Debug, Clone)]
pub struct FileWrite {
    /// Root directory.
    pub(crate) cwd: String,
    /// Scoped path.
    pub(crate) path: String,
    /// Replacement UTF-8 text.
    pub(crate) content: String,
    /// Legacy timestamp guard.
    pub(crate) expected_modified_at: Option<String>,
    /// Preferred high precision guard.
    pub(crate) expected_revision: Option<String>,
    /// Create the file when missing and no expected version guard is supplied.
    pub(crate) create_if_missing: bool,
    /// Create missing parent directories inside the workspace root when creating a file.
    pub(crate) create_parents: bool,
}

/// Surgical literal replacement edit on an existing UTF-8 text file.
#[derive(Debug, Clone)]
pub struct FileEdit {
    /// Root directory.
    pub(crate) cwd: String,
    /// Scoped path.
    pub(crate) path: String,
    /// Literal text to find and replace.
    pub(crate) old_text: String,
    /// Literal replacement text.
    pub(crate) new_text: String,
    /// Replace every non-overlapping match instead of requiring exactly one match.
    pub(crate) replace_all: bool,
    /// Legacy timestamp guard.
    pub(crate) expected_modified_at: Option<String>,
    /// Preferred high precision guard.
    pub(crate) expected_revision: Option<String>,
}

/// Result of a surgical edit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileEdited {
    /// Atomically replaced and synced file with the number of replacements applied.
    Edited {
        /// Updated file metadata.
        info: FileInfo,
        /// Number of occurrences replaced.
        replacements: usize,
    },
    /// Existing content was preserved because the file was missing or changed.
    Conflict(FileVersion),
}

/// Exclusive creation of a file or directory entry.
#[derive(Debug, Clone)]
pub struct FileCreate {
    /// Root directory.
    pub(crate) cwd: String,
    /// Parent directory relative to `cwd`.
    pub(crate) parent_path: String,
    /// Entry name without path separators.
    pub(crate) name: String,
    /// File or directory discriminator.
    pub(crate) kind: EntryKind,
    /// Optional initial UTF-8 content for file entries.
    pub(crate) content: Option<String>,
    /// Create missing parent directories inside the workspace root.
    pub(crate) create_parents: bool,
}

/// Result of an optimistic write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileWritten {
    /// Atomically replaced and synced file.
    Written(FileInfo),
    /// Existing content was preserved.
    Conflict(FileVersion),
}

/// Directory suggestion options.
#[derive(Debug, Clone)]
pub struct FileSearch {
    /// Optional workspace root; absent selects the home directory.
    pub(crate) cwd: Option<String>,
    /// User query.
    pub(crate) query: String,
    /// Include files.
    pub(crate) include_files: bool,
    /// Include directories.
    pub(crate) include_directories: bool,
    /// Match an exact path suffix rather than a fuzzy subsequence.
    pub(crate) suffix: bool,
    /// Maximum number of results.
    pub(crate) limit: usize,
}

/// Reader bound to one open regular file and its advertised revision.
pub trait FileReader: Debug + Read + Send {
    /// Metadata captured before the transfer starts.
    fn info(&self) -> &FileInfo;
    /// Verify that the open file still has the advertised revision.
    ///
    /// # Errors
    /// Returns an error when a file changes during transfer.
    fn verify(&self) -> Result<(), FileError>;
}

/// Completed upload metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UploadedFile {
    /// Server-generated upload identity.
    pub(crate) id: String,
    /// Sanitized file name.
    pub(crate) file_name: String,
    /// Client-declared MIME type.
    pub(crate) mime_type: String,
    /// Byte count.
    pub(crate) size: u64,
    /// Absolute path of the retained upload.
    pub(crate) path: String,
}

/// Upload writer whose incomplete directory is removed on drop.
pub trait FileUpload: Debug + Write + Send {
    /// Sync and retain a completed upload of the declared size.
    ///
    /// # Errors
    /// Returns an error on mismatched length or persistence failure.
    fn finish(self: Box<Self>) -> Result<UploadedFile, FileError>;
}

/// Blocking local filesystem operations, independent of WebSocket and HTTP.
pub trait FileSystem: Debug + Send {
    /// List scoped children, newest first.
    ///
    /// # Errors
    /// Rejects outside paths and unavailable directories.
    fn list(&self, cwd: &str, path: &str) -> Result<(String, Vec<FileEntry>), FileError>;
    /// Open a scoped regular file with bounded classification reads.
    ///
    /// # Errors
    /// Rejects unavailable, special, and outside files.
    fn open(&self, cwd: &str, path: &str) -> Result<Box<dyn FileReader>, FileError>;
    /// Read the observable file version without loading content.
    fn version(&self, cwd: &str, path: &str) -> FileVersion;
    /// Optimistically replace or create a text file.
    ///
    /// # Errors
    /// Rejects binary, oversized, outside, or unwritable files.
    fn write(&self, request: &FileWrite) -> Result<FileWritten, FileError>;
    /// Apply a surgical literal replacement to an existing text file.
    ///
    /// # Errors
    /// Rejects invalid replacement requests, missing/ambiguous matches, binary, oversized,
    /// outside, or unwritable files.
    fn edit(&self, request: &FileEdit) -> Result<FileEdited, FileError>;
    /// Exclusively create a single child.
    ///
    /// # Errors
    /// Rejects invalid names, collisions, invalid content, and outside paths.
    fn create(&self, request: &FileCreate) -> Result<String, FileError>;
    /// Rename one entry, using Git for tracked paths.
    ///
    /// # Errors
    /// Rejects collisions, root mutation, and invalid paths.
    fn rename(&self, cwd: &str, path: &str, name: &str) -> Result<String, FileError>;
    /// Duplicate an entry under a collision-free sibling name.
    ///
    /// # Errors
    /// Rejects root mutation, invalid paths, and copy failures.
    fn duplicate(&self, cwd: &str, path: &str) -> Result<String, FileError>;
    /// Remove an entry without following its final symbolic link.
    ///
    /// # Errors
    /// Rejects root mutation, invalid paths, and deletion failures.
    fn delete(&self, cwd: &str, path: &str) -> Result<(), FileError>;
    /// Search a bounded directory tree.
    ///
    /// # Errors
    /// Returns directory or query failures.
    fn search(&self, request: &FileSearch) -> Result<Vec<(String, EntryKind)>, FileError>;
    /// Begin a connection-owned upload in the server data directory.
    ///
    /// # Errors
    /// Rejects invalid identity or storage failures.
    fn upload(&self, metadata: UploadedFile) -> Result<Box<dyn FileUpload>, FileError>;
}
