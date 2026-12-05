//! `.worktreeinclude`: Git-ignored local files, such as `.env`, that a new worktree takes from
//! its source checkout before setup, terminals or the first Agent start.
//!
//! The file sits at the root of the source checkout and uses gitignore syntax. Only files Git
//! ignores there qualify; an existing destination file is kept. A directory Git ignores as a
//! whole, such as `node_modules/`, is searched only when a pattern names it or a path inside it.

use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};

use super::{READ_TIMEOUT, WorktreeError, git_bounded};

/// Name of the pattern file at the root of the source checkout.
pub(super) const FILE_NAME: &str = ".worktreeinclude";

/// Every ignored entry of a large checkout is listed; collapsed directories keep this small.
const STATUS_OUTPUT_LIMIT: u64 = 16 * 1024 * 1024;

/// Copy the files that `source/.worktreeinclude` selects into the same relative paths below
/// `target`.
///
/// # Arguments
///
/// * `source` - Root of the source checkout
/// * `target` - Root of the new worktree
///
/// # Errors
///
/// Returns `WorktreeError::Io` when Git cannot list ignored files, a file cannot be read or
/// written, or a destination directory is a symlink or not a directory.
pub(super) fn copy(source: &Path, target: &Path) -> Result<(), WorktreeError> {
    let Some(patterns) = Patterns::read(&source.join(FILE_NAME))? else {
        return Ok(());
    };
    let copier = Copier {
        source,
        target,
        patterns: &patterns,
    };
    for (path, is_dir) in ignored_entries(source)? {
        if is_dir {
            copier.directory(&path)?;
        } else if patterns.includes(&path, false) {
            copier.file(&path)?;
        }
    }
    Ok(())
}

/// Ignored entries of `source` as `(relative path, is directory)`. A directory appears once,
/// without its contents, when an ignore rule matches the directory itself.
fn ignored_entries(source: &Path) -> Result<Vec<(String, bool)>, WorktreeError> {
    let output = git_bounded(
        source,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--ignored=matching",
            "--untracked-files=all",
            "--no-renames",
            "--ignore-submodules=all",
        ],
        READ_TIMEOUT,
        &[0],
        STATUS_OUTPUT_LIMIT,
    )?;
    Ok(output
        .stdout
        .split('\0')
        .filter_map(|record| record.strip_prefix("!! "))
        .map(|path| match path.strip_suffix('/') {
            Some(directory) => (directory.to_owned(), true),
            None => (path.to_owned(), false),
        })
        .collect())
}

struct Copier<'a> {
    source: &'a Path,
    target: &'a Path,
    patterns: &'a Patterns,
}

impl Copier<'_> {
    /// Copy what the patterns select inside an ignored directory, or all of it when they
    /// select the directory itself.
    fn directory(&self, path: &str) -> Result<(), WorktreeError> {
        if self.patterns.includes(path, true) {
            self.walk(path, true)
        } else if self.patterns.may_select_inside(path) {
            self.walk(path, false)
        } else {
            Ok(())
        }
    }

    fn walk(&self, directory: &str, everything: bool) -> Result<(), WorktreeError> {
        let entries = std::fs::read_dir(self.source.join(directory)).map_err(io)?;
        for entry in entries {
            let entry = entry.map_err(io)?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name == ".git" {
                continue;
            }
            let path = format!("{directory}/{name}");
            if entry.file_type().map_err(io)?.is_dir() {
                if everything || self.patterns.includes(&path, true) {
                    self.walk(&path, true)?;
                } else if self.patterns.may_select_inside(&path) {
                    self.walk(&path, false)?;
                }
            } else if everything || self.patterns.includes(&path, false) {
                self.file(&path)?;
            }
        }
        Ok(())
    }

    /// Copy one file, keeping its permissions. A symlink is copied as the regular file it
    /// points at, and is skipped when it points at anything else. An existing destination is
    /// left untouched; a symlink among its parent directories stops the copy.
    fn file(&self, path: &str) -> Result<(), WorktreeError> {
        let source = self.source.join(path);
        let metadata = match std::fs::metadata(&source) {
            Ok(metadata) if metadata.is_file() => metadata,
            Ok(_) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(io(error)),
        };
        let destination = self.prepare_parent(path)?;
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            options.mode(metadata.permissions().mode() & 0o7777);
        }
        let mut output = match options.open(destination) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => return Ok(()),
            Err(error) => return Err(io(error)),
        };
        let mut input = File::open(source).map_err(io)?;
        std::io::copy(&mut input, &mut output).map_err(io)?;
        Ok(())
    }

    /// Create the destination's parent directories, refusing any that is not a real directory:
    /// a tracked symlink there could lead the write outside the worktree.
    fn prepare_parent(&self, path: &str) -> Result<PathBuf, WorktreeError> {
        let mut destination = self.target.to_path_buf();
        let mut components = path.split('/').peekable();
        while let Some(component) = components.next() {
            destination.push(component);
            if components.peek().is_none() {
                break;
            }
            match destination.symlink_metadata() {
                Ok(metadata) if metadata.is_dir() => {}
                Ok(_) => {
                    return Err(WorktreeError::Io(format!(
                        "{FILE_NAME} cannot copy through {}: not a directory",
                        destination.display()
                    )));
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    std::fs::create_dir(&destination).map_err(io)?;
                }
                Err(error) => return Err(io(error)),
            }
        }
        Ok(destination)
    }
}

#[allow(clippy::needless_pass_by_value, reason = "used as a map_err callback")]
fn io(error: std::io::Error) -> WorktreeError {
    WorktreeError::Io(format!("{FILE_NAME}: {error}"))
}

/// Parsed `.worktreeinclude` rules, in file order.
#[derive(Debug)]
struct Patterns {
    rules: Vec<Rule>,
}

impl Patterns {
    /// Rules from `path`, or `None` when the file is missing or selects nothing.
    fn read(path: &Path) -> Result<Option<Self>, WorktreeError> {
        match std::fs::read_to_string(path) {
            Ok(text) => Ok(Self::parse(&text)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(io(error)),
        }
    }

    fn parse(text: &str) -> Option<Self> {
        let rules = text.lines().filter_map(Rule::parse).collect::<Vec<_>>();
        rules
            .iter()
            .any(|rule| !rule.negated)
            .then_some(Self { rules })
    }

    /// Whether `path` is selected: by its own last matching rule, or because one of its parent
    /// directories is, which a later `!` rule cannot undo, as in gitignore.
    fn includes(&self, path: &str, is_dir: bool) -> bool {
        let segments = path.split('/').collect::<Vec<_>>();
        (1..segments.len()).any(|end| self.selects(&segments[..end], true))
            || self.selects(&segments, is_dir)
    }

    fn selects(&self, segments: &[&str], is_dir: bool) -> bool {
        self.rules
            .iter()
            .rev()
            .find(|rule| rule.matches(segments, is_dir))
            .is_some_and(|rule| !rule.negated)
    }

    /// Whether a rule with a path could select something below the directory `path`. A bare
    /// name such as `.env` does not search ignored directories.
    fn may_select_inside(&self, path: &str) -> bool {
        let segments = path.split('/').collect::<Vec<_>>();
        self.rules
            .iter()
            .any(|rule| !rule.negated && rule.anchored && could_enter(&rule.segments, &segments))
    }
}

#[derive(Debug, PartialEq, Eq)]
struct Rule {
    negated: bool,
    directory_only: bool,
    /// The pattern holds a `/` before its end, so it matches from the checkout root.
    anchored: bool,
    segments: Vec<Segment>,
}

impl Rule {
    fn parse(line: &str) -> Option<Self> {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let trimmed = line.trim_end_matches(' ');
        // An escaped trailing space is part of the pattern.
        let line = if trimmed.ends_with('\\') && trimmed.len() < line.len() {
            &line[..=trimmed.len()]
        } else {
            trimmed
        };
        if line.is_empty() || line.starts_with('#') {
            return None;
        }
        let (negated, line) = match line.strip_prefix('!') {
            Some(rest) => (true, rest),
            None => (false, line),
        };
        let (directory_only, line) = match line.strip_suffix('/') {
            Some(rest) => (true, rest),
            None => (false, line),
        };
        let anchored = line.contains('/');
        let segments = line
            .split('/')
            .filter(|segment| !segment.is_empty())
            .map(Segment::parse)
            .collect::<Vec<_>>();
        (!segments.is_empty()).then_some(Self {
            negated,
            directory_only,
            anchored,
            segments,
        })
    }

    fn matches(&self, path: &[&str], is_dir: bool) -> bool {
        if self.directory_only && !is_dir {
            return false;
        }
        if self.anchored {
            return match_segments(&self.segments, path);
        }
        match (self.segments.first(), path.last()) {
            (Some(segment), Some(name)) => segment.matches(name),
            _ => false,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Segment {
    /// `**`: any number of directories, including none.
    AnyDepth,
    Glob(Vec<char>),
}

impl Segment {
    fn parse(text: &str) -> Self {
        if text == "**" {
            Self::AnyDepth
        } else {
            Self::Glob(text.chars().collect())
        }
    }

    fn matches(&self, name: &str) -> bool {
        match self {
            Self::AnyDepth => true,
            Self::Glob(pattern) => glob_matches(pattern, &name.chars().collect::<Vec<_>>()),
        }
    }
}

fn match_segments(pattern: &[Segment], path: &[&str]) -> bool {
    match pattern.split_first() {
        None => path.is_empty(),
        Some((Segment::AnyDepth, rest)) => {
            (0..=path.len()).any(|skip| match_segments(rest, &path[skip..]))
        }
        Some((segment, rest)) => path
            .split_first()
            .is_some_and(|(name, path)| segment.matches(name) && match_segments(rest, path)),
    }
}

/// Whether `pattern` can match a path strictly below the directory `path`.
fn could_enter(pattern: &[Segment], path: &[&str]) -> bool {
    match (pattern.split_first(), path.split_first()) {
        (None, _) => false,
        (Some(_), None) | (Some((Segment::AnyDepth, _)), Some(_)) => true,
        (Some((segment, rest)), Some((name, path))) => {
            segment.matches(name) && could_enter(rest, path)
        }
    }
}

/// gitignore glob over one path segment: `*`, `?`, `[...]` classes and `\` escapes.
fn glob_matches(pattern: &[char], name: &[char]) -> bool {
    let (mut pattern_index, mut name_index) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while name_index < name.len() {
        if pattern.get(pattern_index) == Some(&'*') {
            star = Some((pattern_index, name_index));
            pattern_index += 1;
            continue;
        }
        if let Some(next) = match_one(pattern, pattern_index, name[name_index]) {
            pattern_index = next;
            name_index += 1;
            continue;
        }
        let Some((star_index, star_name)) = star else {
            return false;
        };
        pattern_index = star_index + 1;
        name_index = star_name + 1;
        star = Some((star_index, name_index));
    }
    pattern[pattern_index..].iter().all(|token| *token == '*')
}

/// Index after the token at `index` when it matches `character`.
fn match_one(pattern: &[char], index: usize, character: char) -> Option<usize> {
    match *pattern.get(index)? {
        '?' => Some(index + 1),
        '\\' if index + 1 < pattern.len() => (pattern[index + 1] == character).then_some(index + 2),
        '[' => match match_class(pattern, index, character) {
            Some((matched, next)) => matched.then_some(next),
            None => (character == '[').then_some(index + 1),
        },
        literal => (literal == character).then_some(index + 1),
    }
}

/// `(matched, index after ']')` for the class opening at `start`; `None` when it never closes.
fn match_class(pattern: &[char], start: usize, character: char) -> Option<(bool, usize)> {
    let mut index = start + 1;
    let negated = matches!(pattern.get(index), Some('!' | '^'));
    if negated {
        index += 1;
    }
    let first = index;
    let mut matched = false;
    while let Some(&token) = pattern.get(index) {
        if token == ']' && index > first {
            return Some((matched != negated, index + 1));
        }
        if pattern.get(index + 1) == Some(&'-')
            && pattern.get(index + 2).is_some_and(|end| *end != ']')
        {
            matched |= (token..=pattern[index + 2]).contains(&character);
            index += 3;
        } else {
            matched |= token == character;
            index += 1;
        }
    }
    None
}

#[cfg(test)]
mod tests;
