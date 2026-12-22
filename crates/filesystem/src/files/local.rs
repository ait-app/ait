//! Local process and filesystem adapters.
//!
//! Scoped filesystem adapter for the independent server.

use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};

use chrono::{DateTime, SecondsFormat, Utc};

use crate::files::ports::{
    EntryKind, FileCreate, FileEdit, FileEdited, FileEntry, FileError, FileInfo, FileKind,
    FileReader, FileSearch, FileSystem, FileUpload, FileVersion, FileWrite, FileWritten,
    UploadedFile,
};

mod daemon_state;
mod search;
mod upload;

use daemon_state::DaemonState;

const MAX_EDITABLE: u64 = 1024 * 1024;
/// Leading bytes inspected to tell text from binary; covers every inline preview and edit.
const CLASSIFY_LIMIT: u64 = MAX_EDITABLE;
const OUTSIDE: &str = "Access outside of workspace is not allowed";

/// Local filesystem access with explicit home and upload roots.
#[derive(Debug)]
pub struct LocalFiles {
    home: PathBuf,
    uploads: PathBuf,
    state: DaemonState,
}

impl LocalFiles {
    /// Use the supplied home for tilde expansion and data directory for uploads.
    ///
    /// Everything under `data_directory` except its `worktrees`, `uploads`,
    /// `agents/provider-images` and `notepads` subtrees is refused, even when a workspace root
    /// such as the home directory contains it.
    #[must_use]
    pub fn new(home: PathBuf, data_directory: &Path) -> Self {
        Self {
            home,
            uploads: data_directory.join("uploads"),
            state: DaemonState::new(data_directory),
        }
    }

    fn expand(&self, path: &str) -> PathBuf {
        if path == "~" {
            self.home.clone()
        } else if let Some(rest) = path.strip_prefix("~/") {
            self.home.join(rest)
        } else {
            PathBuf::from(path)
        }
    }

    fn scoped(&self, cwd: &str, path: &str) -> Result<Scoped, FileError> {
        if cwd.trim().is_empty() {
            return fail("cwd is required");
        }
        let root = absolute(self.expand(cwd))?;
        let requested = self.expand(path);
        let requested = normalize(&if requested.is_absolute() {
            requested
        } else {
            root.join(requested)
        });
        if !requested.starts_with(&root) {
            return fail(OUTSIDE);
        }
        let real_root = fs::canonicalize(&root)?;
        let resolved = resolve_missing(&requested)?;
        if !resolved.starts_with(&real_root) {
            return fail(OUTSIDE);
        }
        self.state.guard(&resolved)?;
        Ok(Scoped {
            root: real_root,
            relative: relative(&root, &requested)?,
            requested,
            resolved,
        })
    }

    fn open_local(&self, cwd: &str, path: &str) -> Result<LocalReader, FileError> {
        let scoped = self.scoped(cwd, path)?;
        let mut file = open_regular(&scoped.resolved)?;
        let stats = file.metadata()?;
        let mut info = metadata_info(&scoped, &stats);
        let extension = scoped
            .resolved
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        if let Some(mime) = image_mime(&extension) {
            info.kind = FileKind::Image;
            mime.clone_into(&mut info.mime_type);
        } else if extension == "pdf" {
            info.kind = FileKind::Binary;
            "application/pdf".clone_into(&mut info.mime_type);
        } else if file_is_binary(&mut file, stats.len())? {
            info.kind = FileKind::Binary;
            "application/octet-stream".clone_into(&mut info.mime_type);
        } else if extension == "json" {
            "application/json".clone_into(&mut info.mime_type);
        }
        file.seek(SeekFrom::Start(0))?;
        let reader = LocalReader { file, info };
        reader.verify()?;
        Ok(reader)
    }
    fn read_editable(
        &self,
        cwd: &str,
        path: &str,
    ) -> Result<Option<(Scoped, LocalReader, String)>, FileError> {
        let scoped = self.scoped(cwd, path)?;
        let mut reader = match self.open_local(cwd, path) {
            Ok(reader) => reader,
            Err(error) => {
                return match self.version(cwd, path) {
                    FileVersion::Missing => Ok(None),
                    _ => Err(error),
                };
            }
        };
        if reader.info.size > MAX_EDITABLE {
            return fail("File is too large to edit");
        }
        let mut bytes = Vec::new();
        reader
            .by_ref()
            .take(MAX_EDITABLE + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_EDITABLE {
            return fail("File is too large to edit");
        }
        if binary(&bytes) {
            return fail("Binary files cannot be edited");
        }
        let text = String::from_utf8(bytes)
            .map_err(|_| FileError("Binary files cannot be edited".to_owned()))?;
        Ok(Some((scoped, reader, text)))
    }

    fn ensure_parents(&self, cwd: &str, path: &str) -> Result<Scoped, FileError> {
        let scoped = self.scoped(cwd, path)?;
        protect_root(&scoped, "create")?;
        if let Some(parent) = scoped.resolved.parent() {
            if !parent.starts_with(&scoped.root) {
                return fail(OUTSIDE);
            }
            fs::create_dir_all(parent)?;
        }
        self.scoped(cwd, path)
    }

    fn persist_existing(
        &self,
        scoped: &Scoped,
        reader: &LocalReader,
        cwd: &str,
        path: &str,
        content: &str,
        guard: (Option<&str>, Option<&str>),
    ) -> Result<Result<FileInfo, FileVersion>, FileError> {
        let parent = scoped
            .resolved
            .parent()
            .ok_or_else(|| FileError(OUTSIDE.to_owned()))?;
        let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
        temporary
            .as_file()
            .set_permissions(reader.file.metadata()?.permissions())?;
        temporary.write_all(content.as_bytes())?;
        temporary.as_file().sync_all()?;
        let latest = self.scoped(cwd, path)?;
        if latest.resolved != scoped.resolved {
            return fail("File target changed during write");
        }
        let version = self.version(cwd, path);
        if !matches!(&version, FileVersion::Ready(info) if matches_expected_guard(info, guard.0, guard.1))
        {
            return Ok(Err(version));
        }
        temporary
            .persist(&scoped.resolved)
            .map_err(|error| FileError(error.error.to_string()))?;
        let stats = fs::metadata(&scoped.resolved)?;
        Ok(Ok(metadata_info(scoped, &stats)))
    }

    fn create_new_file(
        &self,
        cwd: &str,
        path: &str,
        content: &str,
        create_parents: bool,
    ) -> Result<Result<FileInfo, std::io::Error>, FileError> {
        validate_editable_content(content)?;
        let scoped = if create_parents {
            self.ensure_parents(cwd, path)?
        } else {
            self.scoped(cwd, path)?
        };
        protect_root(&scoped, "create")?;
        let parent = scoped
            .resolved
            .parent()
            .ok_or_else(|| FileError(OUTSIDE.to_owned()))?;
        let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
        temporary.write_all(content.as_bytes())?;
        temporary.as_file().sync_all()?;
        let latest = self.scoped(cwd, path)?;
        if latest.resolved != scoped.resolved {
            return fail("File target changed during write");
        }
        match temporary.persist_noclobber(&scoped.resolved) {
            Ok(file) => {
                let stats = file.metadata()?;
                Ok(Ok(metadata_info(&scoped, &stats)))
            }
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                Ok(Err(error.error))
            }
            Err(error) => Err(FileError(error.error.to_string())),
        }
    }
}

impl FileSystem for LocalFiles {
    fn list(&self, cwd: &str, path: &str) -> Result<(String, Vec<FileEntry>), FileError> {
        let scoped = self.scoped(cwd, path)?;
        if !scoped.resolved.is_dir() {
            return fail("Requested path is not a directory");
        }
        let mut entries = Vec::new();
        for entry in fs::read_dir(&scoped.requested)? {
            let entry = entry?;
            if entries.len() >= 20_000 {
                return fail("Directory contains too many entries");
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let child = self.scoped(cwd, &format!("{}/{}", scoped.relative, name));
            let Ok(child) = child else {
                continue;
            };
            // One unavailable child must not hide the rest of the directory.
            let Ok(stats) = fs::metadata(&child.resolved) else {
                continue;
            };
            entries.push(FileEntry {
                name,
                path: child.relative,
                kind: if stats.is_dir() {
                    EntryKind::Directory
                } else {
                    EntryKind::File
                },
                size: stats.len(),
                modified_at: modified(&stats),
            });
        }
        entries.sort_by(|a, b| {
            b.modified_at
                .cmp(&a.modified_at)
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok((scoped.relative, entries))
    }

    fn open(&self, cwd: &str, path: &str) -> Result<Box<dyn FileReader>, FileError> {
        Ok(Box::new(self.open_local(cwd, path)?))
    }

    fn version(&self, cwd: &str, path: &str) -> FileVersion {
        let scoped = match self.scoped(cwd, path) {
            Ok(scoped) => scoped,
            Err(error) => return FileVersion::Error(error.0),
        };
        match fs::metadata(&scoped.resolved) {
            Ok(stats) if stats.is_file() => FileVersion::Ready(metadata_info(&scoped, &stats)),
            Ok(_) => FileVersion::Error("Requested path is not a file".to_owned()),
            Err(error) if missing(&error) => FileVersion::Missing,
            Err(error) => FileVersion::Error(error.to_string()),
        }
    }

    fn write(&self, request: &FileWrite) -> Result<FileWritten, FileError> {
        validate_editable_content(&request.content)?;
        let expected_modified = request.expected_modified_at.as_deref();
        let expected_revision = request.expected_revision.as_deref();
        let guarded = has_expected(expected_modified, expected_revision);
        let Some((scoped, reader, _)) = self.read_editable(&request.cwd, &request.path)? else {
            if !request.create_if_missing || guarded {
                return Ok(FileWritten::Conflict(FileVersion::Missing));
            }
            return match self.create_new_file(
                &request.cwd,
                &request.path,
                &request.content,
                request.create_parents,
            )? {
                Ok(info) => Ok(FileWritten::Written(info)),
                Err(_) => Ok(FileWritten::Conflict(
                    self.version(&request.cwd, &request.path),
                )),
            };
        };
        if !guarded || !matches_expected_guard(&reader.info, expected_modified, expected_revision) {
            return Ok(FileWritten::Conflict(FileVersion::Ready(reader.info)));
        }
        match self.persist_existing(
            &scoped,
            &reader,
            &request.cwd,
            &request.path,
            &request.content,
            (expected_modified, expected_revision),
        )? {
            Ok(info) => Ok(FileWritten::Written(info)),
            Err(version) => Ok(FileWritten::Conflict(version)),
        }
    }

    fn edit(&self, request: &FileEdit) -> Result<FileEdited, FileError> {
        if request.old_text.is_empty() {
            return fail("oldText must not be empty");
        }
        if request.old_text == request.new_text {
            return fail("newText must differ from oldText");
        }
        if request.old_text.contains('\0') || request.new_text.contains('\0') {
            return fail("Binary content is not allowed in text edits");
        }
        let Some((scoped, reader, mut original)) =
            self.read_editable(&request.cwd, &request.path)?
        else {
            return Ok(FileEdited::Conflict(FileVersion::Missing));
        };
        let expected_modified = request.expected_modified_at.as_deref();
        let expected_revision = request.expected_revision.as_deref();
        if has_expected(expected_modified, expected_revision)
            && !matches_expected_guard(&reader.info, expected_modified, expected_revision)
        {
            return Ok(FileEdited::Conflict(FileVersion::Ready(reader.info)));
        }
        let replacements = if request.replace_all {
            let count = original.matches(&request.old_text).count();
            if count == 0 {
                return fail("oldText not found");
            }
            original = original.replace(&request.old_text, &request.new_text);
            count
        } else {
            let Some(start) = original.find(&request.old_text) else {
                return fail("oldText not found");
            };
            let tail = &original[start + request.old_text.ceil_char_boundary(1)..];
            if tail.contains(&request.old_text) {
                return fail(
                    "Multiple matches found; include more surrounding context or set replaceAll to true",
                );
            }
            original.replace_range(start..start + request.old_text.len(), &request.new_text);
            1
        };
        validate_editable_content(&original)?;
        let current_revision = reader.info.revision.clone();
        match self.persist_existing(
            &scoped,
            &reader,
            &request.cwd,
            &request.path,
            &original,
            (None, Some(&current_revision)),
        )? {
            Ok(info) => Ok(FileEdited::Edited { info, replacements }),
            Err(version) => Ok(FileEdited::Conflict(version)),
        }
    }

    fn create(&self, request: &FileCreate) -> Result<String, FileError> {
        if request.kind == EntryKind::Directory && request.content.is_some() {
            return fail("Directories cannot have initial content");
        }
        let name = valid_name(&request.name)?;
        let parent = if request.create_parents {
            let checked = self.scoped(&request.cwd, &request.parent_path)?;
            if checked.resolved != checked.root {
                self.state.guard(&checked.resolved)?;
            }
            fs::create_dir_all(&checked.resolved)?;
            self.scoped(&request.cwd, &request.parent_path)?
        } else {
            self.scoped(&request.cwd, &request.parent_path)?
        };
        if !parent.resolved.is_dir() {
            return fail("Parent path is not a directory");
        }
        let relative_path = join_relative(&parent.relative, name);
        match request.kind {
            EntryKind::Directory => {
                let target = parent.resolved.join(name);
                fs::create_dir(&target).map_err(|error| collision(error, name))?;
            }
            EntryKind::File => {
                if let Some(content) = &request.content {
                    match self.create_new_file(&request.cwd, &relative_path, content, false)? {
                        Ok(_) => {}
                        Err(error) => return Err(collision(error, name)),
                    }
                } else {
                    let target = parent.resolved.join(name);
                    OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&target)
                        .map(drop)
                        .map_err(|error| collision(error, name))?;
                }
            }
        }
        Ok(relative_path)
    }

    fn rename(&self, cwd: &str, path: &str, name: &str) -> Result<String, FileError> {
        let name = valid_name(name)?;
        let source = self.scoped(cwd, path)?;
        protect_root(&source, "rename")?;
        self.state.guard_tree(&source.resolved, "rename")?;
        let stats = fs::symlink_metadata(&source.requested).map_err(entry_error)?;
        let target = source.requested.with_file_name(name);
        if let Ok(target_stats) = fs::symlink_metadata(&target)
            && !same_case_entry(&source.requested, &target, &stats, &target_stats)
        {
            return fail(format!("\"{name}\" already exists"));
        }
        let target_relative = source
            .relative
            .rsplit_once('/')
            .map_or_else(|| name.to_owned(), |(parent, _)| format!("{parent}/{name}"));
        if source.requested == target {
            return Ok(target_relative);
        }
        // Git stages the rename of tracked entries, matching Paseo's context action.
        let tracked = crate::support::git_command::run(
            &source.root,
            &[
                "--literal-pathspecs",
                "ls-files",
                "--error-unmatch",
                "--",
                &source.relative,
            ],
        )
        .is_ok();
        if tracked {
            crate::support::git_command::run(
                &source.root,
                &["mv", "--", &source.relative, &target_relative],
            )
            .map_err(|_| FileError("Git rename failed".to_owned()))?;
        } else {
            fs::rename(&source.requested, target).map_err(entry_error)?;
        }
        Ok(target_relative)
    }

    fn duplicate(&self, cwd: &str, path: &str) -> Result<String, FileError> {
        let source = self.scoped(cwd, path)?;
        protect_root(&source, "duplicate")?;
        self.state.guard_tree(&source.resolved, "duplicate")?;
        let stats = fs::symlink_metadata(&source.requested).map_err(entry_error)?;
        let name = source
            .requested
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| FileError("Invalid name".to_owned()))?;
        let extension = if stats.is_dir() {
            None
        } else {
            Path::new(name).extension().and_then(|s| s.to_str())
        };
        let stem = extension.map_or(name, |ext| &name[..name.len() - ext.len() - 1]);
        for number in 1..=20_000 {
            let suffix = if number == 1 {
                " copy".to_owned()
            } else {
                format!(" copy {number}")
            };
            let candidate = format!(
                "{stem}{suffix}{}",
                extension.map_or_else(String::new, |ext| format!(".{ext}"))
            );
            let target = source.requested.with_file_name(&candidate);
            if fs::symlink_metadata(&target).is_ok() {
                continue;
            }
            copy_entry(&source.requested, &target, &mut CopyBudget::default(), 0)?;
            return Ok(source
                .relative
                .rsplit_once('/')
                .map_or(candidate.clone(), |(parent, _)| {
                    format!("{parent}/{candidate}")
                }));
        }
        fail("No available copy name")
    }

    fn delete(&self, cwd: &str, path: &str) -> Result<(), FileError> {
        let scoped = self.scoped(cwd, path)?;
        protect_root(&scoped, "delete")?;
        self.state.guard_tree(&scoped.resolved, "delete")?;
        let stats = fs::symlink_metadata(&scoped.requested).map_err(entry_error)?;
        if stats.is_dir() {
            fs::remove_dir_all(&scoped.requested)
        } else {
            fs::remove_file(&scoped.requested)
        }
        .map_err(entry_error)
    }

    fn search(&self, request: &FileSearch) -> Result<Vec<(String, EntryKind)>, FileError> {
        search::search(self, request)
    }

    fn upload(&self, metadata: UploadedFile) -> Result<Box<dyn FileUpload>, FileError> {
        upload::begin(&self.uploads, metadata)
    }
}

#[derive(Debug)]
struct Scoped {
    root: PathBuf,
    requested: PathBuf,
    resolved: PathBuf,
    relative: String,
}

#[derive(Debug)]
struct LocalReader {
    file: File,
    info: FileInfo,
}

impl Read for LocalReader {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        self.file.read(buffer)
    }
}

impl FileReader for LocalReader {
    fn info(&self) -> &FileInfo {
        &self.info
    }
    fn verify(&self) -> Result<(), FileError> {
        if revision(&self.file.metadata()?) != self.info.revision {
            return fail("File changed during transfer");
        }
        Ok(())
    }
}

fn open_regular(path: &Path) -> Result<File, FileError> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return fail("Requested path is not a file");
    }
    Ok(file)
}

fn metadata_info(scoped: &Scoped, stats: &Metadata) -> FileInfo {
    FileInfo {
        root: scoped.root.to_string_lossy().into_owned(),
        absolute_path: scoped.resolved.to_string_lossy().into_owned(),
        path: scoped.relative.clone(),
        file_name: scoped
            .requested
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        mime_type: "text/plain".to_owned(),
        kind: FileKind::Text,
        size: stats.len(),
        modified_at: modified(stats),
        revision: revision(stats),
    }
}

fn modified(stats: &Metadata) -> String {
    DateTime::<Utc>::from(stats.modified().unwrap_or(std::time::UNIX_EPOCH))
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn revision(stats: &Metadata) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        format!(
            "{}:{}:{}:{}",
            stats.dev(),
            stats.ino(),
            stats.len(),
            i128::from(stats.mtime()) * 1_000_000_000 + i128::from(stats.mtime_nsec())
        )
    }
    #[cfg(not(unix))]
    {
        format!(
            "{}:{:?}:{:?}",
            stats.len(),
            stats.modified(),
            stats.created()
        )
    }
}

fn has_expected(expected_modified_at: Option<&str>, expected_revision: Option<&str>) -> bool {
    expected_revision.is_some_and(|revision| !revision.is_empty())
        || expected_modified_at.is_some_and(|modified| !modified.is_empty())
}

fn matches_expected_guard(
    info: &FileInfo,
    expected_modified_at: Option<&str>,
    expected_revision: Option<&str>,
) -> bool {
    if let Some(revision) = expected_revision.filter(|revision| !revision.is_empty()) {
        return info.revision == revision;
    }
    if let Some(modified_at) = expected_modified_at.filter(|modified| !modified.is_empty()) {
        return info.modified_at == modified_at;
    }
    false
}

fn validate_editable_content(content: &str) -> Result<(), FileError> {
    if content.len() as u64 > MAX_EDITABLE {
        return fail("File is too large to edit");
    }
    if binary(content.as_bytes()) {
        return fail("Binary files cannot be edited");
    }
    Ok(())
}

fn binary(bytes: &[u8]) -> bool {
    bytes.contains(&0)
        || (!bytes.is_empty()
            && bytes
                .iter()
                .filter(|&&b| (b < 32 && !matches!(b, 9 | 10 | 13)) || b == 127)
                .count()
                * 10
                > bytes.len() * 3)
}

// Classifies at most `CLASSIFY_LIMIT` leading bytes, so opening a huge file for download
// stays cheap; every file small enough to show inline or edit is still scanned completely.
fn file_is_binary(file: &mut File, size: u64) -> Result<bool, FileError> {
    let sampled = size.min(CLASSIFY_LIMIT);
    let mut remaining = sampled;
    let mut suspicious = 0_u64;
    let mut carry = Vec::with_capacity(3);
    let mut block = vec![0; 256 * 1024 + 3];
    while remaining > 0 {
        let length = usize::try_from(remaining)
            .unwrap_or(usize::MAX)
            .min(256 * 1024);
        let prefix = carry.len();
        block[..prefix].copy_from_slice(&carry);
        file.read_exact(&mut block[prefix..prefix + length])?;
        let bytes = &block[prefix..prefix + length];
        if bytes.contains(&0) {
            return Ok(true);
        }
        suspicious += bytes
            .iter()
            .filter(|&&b| (b < 32 && !matches!(b, 9 | 10 | 13)) || b == 127)
            .count() as u64;
        let complete = &block[..prefix + length];
        carry.clear();
        if let Err(error) = std::str::from_utf8(complete) {
            if error.error_len().is_some() {
                return Ok(true);
            }
            carry.extend_from_slice(&complete[error.valid_up_to()..]);
        }
        remaining -= length as u64;
    }
    // A character split by the sample boundary continues past it; only a complete file
    // can end inside one.
    let truncated_character = !carry.is_empty() && sampled == size;
    Ok(truncated_character || u128::from(suspicious) * 10 > u128::from(sampled) * 3)
}

fn image_mime(extension: &str) -> Option<&'static str> {
    match extension {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn normalize(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                result.pop();
            }
            component => result.push(component.as_os_str()),
        }
    }
    result
}

fn absolute(path: PathBuf) -> Result<PathBuf, FileError> {
    Ok(normalize(&if path.is_absolute() {
        path
    } else {
        std::env::current_dir()?.join(path)
    }))
}

fn resolve_missing(path: &Path) -> Result<PathBuf, FileError> {
    match fs::canonicalize(path) {
        Ok(path) => Ok(path),
        Err(error) if missing(&error) => {
            // Validate existing ancestors even when the final file does not exist.
            if fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink()) {
                return Err(error.into());
            }
            let parent = path.parent().ok_or_else(|| FileError(OUTSIDE.to_owned()))?;
            let name = path
                .file_name()
                .ok_or_else(|| FileError(OUTSIDE.to_owned()))?;
            Ok(resolve_missing(parent)?.join(name))
        }
        Err(error) => Err(error.into()),
    }
}

fn relative(root: &Path, path: &Path) -> Result<String, FileError> {
    let path = path
        .strip_prefix(root)
        .map_err(|_| FileError(OUTSIDE.to_owned()))?;
    Ok(if path.as_os_str().is_empty() {
        ".".to_owned()
    } else {
        path.to_string_lossy().replace('\\', "/")
    })
}

fn join_relative(parent: &str, name: &str) -> String {
    if parent == "." {
        name.to_owned()
    } else {
        format!("{parent}/{name}")
    }
}

fn valid_name(name: &str) -> Result<&str, FileError> {
    let name = name.trim();
    if name.is_empty() || matches!(name, "." | "..") || name.contains('\0') {
        return fail("Invalid name");
    }
    if name.contains(['/', '\\']) {
        return fail("Name cannot contain path separators");
    }
    Ok(name)
}

fn protect_root(scoped: &Scoped, verb: &str) -> Result<(), FileError> {
    if scoped.resolved == scoped.root {
        return fail(format!("Cannot {verb} the workspace root"));
    }
    Ok(())
}

fn missing(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
    )
}

fn collision(error: std::io::Error, name: &str) -> FileError {
    if error.kind() == std::io::ErrorKind::AlreadyExists {
        FileError(format!("\"{name}\" already exists"))
    } else {
        error.into()
    }
}

fn entry_error(error: std::io::Error) -> FileError {
    if missing(&error) {
        FileError("File or folder no longer exists".to_owned())
    } else {
        error.into()
    }
}

fn same_case_entry(source: &Path, target: &Path, left: &Metadata, right: &Metadata) -> bool {
    if source.to_string_lossy().to_lowercase() != target.to_string_lossy().to_lowercase() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        left.dev() == right.dev() && left.ino() == right.ino()
    }
    #[cfg(not(unix))]
    {
        let _ = (left, right);
        fs::canonicalize(source).ok() == fs::canonicalize(target).ok()
    }
}

#[derive(Default)]
struct CopyBudget {
    entries: usize,
    bytes: u64,
}

fn copy_entry(
    source: &Path,
    target: &Path,
    budget: &mut CopyBudget,
    depth: usize,
) -> Result<(), FileError> {
    budget.entries += 1;
    let metadata = fs::symlink_metadata(source)?;
    budget.bytes = budget.bytes.saturating_add(metadata.len());
    if depth > 64 || budget.entries > 20_000 || budget.bytes > 64 * 1024 * 1024 {
        return fail("Copy exceeds filesystem operation limit");
    }
    if metadata.file_type().is_symlink() {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(fs::read_link(source)?, target)?;
            return Ok(());
        }
        #[cfg(not(unix))]
        {
            return fail("Copying symbolic links is unavailable on this platform");
        }
    }
    if metadata.is_dir() {
        fs::create_dir(target)?;
        let copied = copy_directory(source, target, &metadata, budget, depth);
        if copied.is_err() {
            // Remove only the partial tree this call created; the caller reports the error.
            let _ = fs::remove_dir_all(target);
        }
        copied
    } else if metadata.is_file() {
        let mut input = open_regular(source)?;
        let mut output = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(target)?;
        let copied = copy_file(&mut input, &mut output, &metadata);
        if copied.is_err() {
            drop(output);
            let _ = fs::remove_file(target);
        }
        copied
    } else {
        fail("Special files cannot be copied")
    }
}

fn copy_directory(
    source: &Path,
    target: &Path,
    metadata: &Metadata,
    budget: &mut CopyBudget,
    depth: usize,
) -> Result<(), FileError> {
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        copy_entry(
            &entry.path(),
            &target.join(entry.file_name()),
            budget,
            depth + 1,
        )?;
    }
    fs::set_permissions(target, metadata.permissions())?;
    Ok(())
}

fn copy_file(input: &mut File, output: &mut File, metadata: &Metadata) -> Result<(), FileError> {
    let copied = std::io::copy(&mut Read::by_ref(input).take(metadata.len() + 1), output)?;
    if copied != metadata.len() || revision(&input.metadata()?) != revision(metadata) {
        return fail("File changed during copy");
    }
    output.set_permissions(metadata.permissions())?;
    if let Ok(modified) = metadata.modified() {
        output.set_times(fs::FileTimes::new().set_modified(modified))?;
    }
    Ok(())
}

fn fail<T>(message: impl Into<String>) -> Result<T, FileError> {
    Err(FileError(message.into()))
}

#[cfg(test)]
mod tests;
