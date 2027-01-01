//! Parsing of Git diff, log, raw status and numstat output.

use std::collections::BTreeMap;
use std::path::Path;

use crate::git::ports::checkout::{
    CheckoutCommitFile, CheckoutCommitFileStatus, CheckoutRuntimeError, DiffHunk, DiffLine,
    DiffLineKind, ParsedDiffFile, ParsedDiffStatus,
};

use super::{COMMIT_FIELD_SEPARATOR, COMMIT_OUTPUT_LIMIT, COMMIT_RECORD_SEPARATOR, paths, run_git};

#[derive(Debug)]
pub(super) struct CommitRecord {
    pub(super) sha: String,
    pub(super) short_sha: String,
    pub(super) author_name: String,
    pub(super) author_date: String,
    pub(super) subject: String,
    pub(super) files: Vec<CheckoutCommitFile>,
}

pub(super) fn parse_diff(text: &str) -> Vec<ParsedDiffFile> {
    diff_sections(text).filter_map(parse_diff_section).collect()
}

/// Each file's patch in `text`, after its `diff --git ` header prefix.
pub(super) fn diff_sections(text: &str) -> impl Iterator<Item = &str> {
    const HEADER_PREFIX: &str = "diff --git ";
    let mut headers = text
        .match_indices(HEADER_PREFIX)
        .filter(|(start, _)| *start == 0 || text.as_bytes()[*start - 1] == b'\n')
        .map(|(start, _)| start)
        .peekable();
    std::iter::from_fn(move || {
        let start = headers.next()?;
        let end = headers.peek().copied().unwrap_or(text.len());
        Some(&text[start + HEADER_PREFIX.len()..end])
    })
}

pub(super) fn parse_diff_section(section: &str) -> Option<ParsedDiffFile> {
    let lines = section.lines().collect::<Vec<_>>();
    let header = *lines.first()?;
    let is_new = section.contains("\nnew file mode ") || section.contains("\n--- /dev/null");
    let is_deleted =
        section.contains("\ndeleted file mode ") || section.contains("\n+++ /dev/null");
    let old_path = lines
        .iter()
        .find_map(|line| line.strip_prefix("rename from "))
        .map(|path| paths::decode(path).into_owned());
    let renamed_path = lines
        .iter()
        .find_map(|line| line.strip_prefix("rename to "));
    let metadata_path = lines
        .iter()
        .find_map(|line| line.strip_prefix("+++ "))
        .filter(|path| *path != "/dev/null")
        .or_else(|| {
            lines
                .iter()
                .find_map(|line| line.strip_prefix("--- "))
                .filter(|path| *path != "/dev/null")
        });
    // Rename headers carry bare paths; only `---`/`+++` paths have `a/` and `b/` prefixes.
    let path = renamed_path
        .map(|path| paths::decode(path).into_owned())
        .or_else(|| {
            metadata_path
                .map(|path| path.strip_suffix('\t').unwrap_or(path))
                .map(|path| strip_diff_prefix(&paths::decode(path)).to_owned())
        })
        .or_else(|| header.split_once(" b/").map(|(_, path)| path.to_owned()))
        .or_else(|| {
            header.rsplit_once(" \"b/").map(|(_, path)| {
                paths::decode(&format!("\"b/{path}"))
                    .trim_start_matches("b/")
                    .to_owned()
            })
        })?;
    let binary = section
        .lines()
        .any(|line| line.starts_with("Binary files ") || line.starts_with("GIT binary patch"));
    let mut hunks = Vec::new();
    let mut current: Option<DiffHunk> = None;
    let mut additions = 0_u64;
    let mut deletions = 0_u64;
    for line in lines.iter().skip(1) {
        if let Some((old_start, old_count, new_start, new_count, header)) = parse_hunk_header(line)
        {
            if let Some(hunk) = current.take() {
                hunks.push(hunk);
            }
            current = Some(DiffHunk {
                old_start,
                old_count,
                new_start,
                new_count,
                lines: vec![DiffLine {
                    kind: DiffLineKind::Header,
                    content: header,
                    tokens: None,
                }],
            });
            continue;
        }
        let Some(hunk) = current.as_mut() else {
            continue;
        };
        let (kind, content) = if let Some(content) = line.strip_prefix('+') {
            additions = additions.saturating_add(1);
            (DiffLineKind::Add, content)
        } else if let Some(content) = line.strip_prefix('-') {
            deletions = deletions.saturating_add(1);
            (DiffLineKind::Remove, content)
        } else if let Some(content) = line.strip_prefix(' ') {
            (DiffLineKind::Context, content)
        } else {
            continue;
        };
        hunk.lines.push(DiffLine {
            kind,
            content: content.to_owned(),
            tokens: None,
        });
    }
    if let Some(hunk) = current {
        hunks.push(hunk);
    }
    Some(ParsedDiffFile {
        path,
        old_path,
        is_new,
        is_deleted,
        additions,
        deletions,
        hunks,
        status: binary.then_some(ParsedDiffStatus::Binary),
    })
}

pub(super) fn strip_diff_prefix(path: &str) -> &str {
    path.strip_prefix("a/")
        .or_else(|| path.strip_prefix("b/"))
        .unwrap_or(path)
}

pub(super) fn parse_hunk_header(line: &str) -> Option<(u64, u64, u64, u64, String)> {
    let rest = line.strip_prefix("@@ -")?;
    let (old, rest) = rest.split_once(" +")?;
    let (new, suffix) = rest.split_once(" @@")?;
    let (old_start, old_count) = parse_hunk_range(old)?;
    let (new_start, new_count) = parse_hunk_range(new)?;
    Some((
        old_start,
        old_count,
        new_start,
        new_count,
        format!("@@ -{old} +{new} @@{suffix}"),
    ))
}

pub(super) fn parse_hunk_range(value: &str) -> Option<(u64, u64)> {
    let (start, count) = value.split_once(',').unwrap_or((value, "1"));
    Some((start.parse().ok()?, count.parse().ok()?))
}

pub(super) fn commit_records(
    cwd: &Path,
    revision: &str,
    max_count: Option<usize>,
) -> Result<Vec<CommitRecord>, CheckoutRuntimeError> {
    let mut arguments = vec!["log".to_owned(), revision.to_owned()];
    if let Some(max_count) = max_count {
        arguments.push(format!("--max-count={max_count}"));
    }
    arguments.extend([
        "--diff-merges=first-parent".to_owned(),
        "--format=%x1e%H%x00%h%x00%an%x00%aI%x00%s".to_owned(),
        "--raw".to_owned(),
        "--numstat".to_owned(),
        "-M".to_owned(),
    ]);
    let refs = arguments.iter().map(String::as_str).collect::<Vec<_>>();
    let output = run_git(cwd, &refs, &[0], COMMIT_OUTPUT_LIMIT)?.stdout;
    Ok(parse_commit_records(&output))
}

pub(super) fn parse_commit_records(output: &str) -> Vec<CommitRecord> {
    output
        .split(COMMIT_RECORD_SEPARATOR)
        .filter_map(|record| {
            let mut lines = record.lines();
            let fields = lines
                .next()?
                .split(COMMIT_FIELD_SEPARATOR)
                .collect::<Vec<_>>();
            if fields.len() < 5 || fields[0].trim().is_empty() {
                return None;
            }
            let mut stats = BTreeMap::<String, (u64, u64)>::new();
            let mut statuses = BTreeMap::<String, CheckoutCommitFileStatus>::new();
            for line in lines.filter(|line| !line.is_empty()) {
                if line.starts_with(':') {
                    parse_raw_status(line, &mut statuses);
                } else {
                    parse_numstat(line, &mut stats);
                }
            }
            let files = stats
                .into_iter()
                .map(|(path, (additions, deletions))| CheckoutCommitFile {
                    status: statuses.get(&path).copied(),
                    path,
                    additions,
                    deletions,
                })
                .collect();
            Some(CommitRecord {
                sha: fields[0].trim().to_owned(),
                short_sha: fields[1].trim().to_owned(),
                author_name: fields[2].to_owned(),
                author_date: fields[3].trim().to_owned(),
                subject: fields[4].to_owned(),
                files,
            })
        })
        .collect()
}

pub(super) fn parse_raw_status(
    line: &str,
    statuses: &mut BTreeMap<String, CheckoutCommitFileStatus>,
) {
    let parts = line.split('\t').collect::<Vec<_>>();
    let token = parts[0]
        .rsplit_once(' ')
        .map(|(_, token)| token)
        .unwrap_or_default();
    let letter = token.chars().next().unwrap_or_default();
    let status = match letter {
        'A' | 'C' => CheckoutCommitFileStatus::Added,
        'M' | 'T' => CheckoutCommitFileStatus::Modified,
        'D' => CheckoutCommitFileStatus::Deleted,
        'R' => CheckoutCommitFileStatus::Renamed,
        _ => return,
    };
    let path = if matches!(letter, 'R' | 'C') {
        parts.last()
    } else {
        parts.get(1)
    };
    if let Some(path) = path.filter(|path| !path.is_empty()) {
        statuses.insert(paths::decode(path).into_owned(), status);
    }
}

pub(super) fn parse_numstat(line: &str, stats: &mut BTreeMap<String, (u64, u64)>) {
    let mut parts = line.splitn(3, '\t');
    let Some(additions) = parts.next() else {
        return;
    };
    let Some(deletions) = parts.next() else {
        return;
    };
    let Some(path) = parts.next().map(normalize_numstat_path) else {
        return;
    };
    let additions = additions.parse().unwrap_or(0);
    let deletions = deletions.parse().unwrap_or(0);
    stats.insert(path, (additions, deletions));
}

pub(super) fn normalize_numstat_path(path: &str) -> String {
    if path.starts_with('"') {
        return paths::decode(path).into_owned();
    }
    let Some((left, right)) = path.rsplit_once(" => ") else {
        return path.to_owned();
    };
    if let Some(open) = left.rfind('{')
        && let Some(close) = right.find('}')
    {
        return format!(
            "{}{}{}",
            &left[..open],
            &right[..close],
            &right[close + 1..]
        );
    }
    right.to_owned()
}
