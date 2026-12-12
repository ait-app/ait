//! What in a working tree stands in the way of a branch switch, read from porcelain v2 status.

/// Obstacle to a branch switch, ordered from the least to the most pressing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum SwitchObstacle {
    /// Changes a stash can save: tracked changes outside submodules, or untracked files.
    Changes,
    /// A submodule whose commit moved, staged or not, or that was added, removed or replaced.
    /// A stash leaves it in place, so the switch would be refused again.
    Submodule,
    /// An unmerged path of an operation in progress.
    Unmerged,
}

/// The most pressing obstacle that `git status --porcelain=v2` output lists, or `None` when it
/// lists nothing but changes inside submodules' own working trees, which a switch leaves alone.
pub(super) fn obstacle(status: &str) -> Option<SwitchObstacle> {
    status.lines().filter_map(entry_obstacle).max()
}

/// Obstacle of one status entry. A changed entry reads `<kind> <XY> <sub> ...`, where `<sub>` is
/// `N...` for a path that is not a submodule and `S<c><m><u>` for one, with `<c>` `C` when its
/// commit changed. Headers and ignored files are no obstacle; anything unrecognized counts as a
/// change so that it is never switched over silently.
fn entry_obstacle(line: &str) -> Option<SwitchObstacle> {
    let mut fields = line.split(' ');
    match fields.next() {
        Some("u") => Some(SwitchObstacle::Unmerged),
        Some("1" | "2") => match (fields.next(), fields.next()) {
            (Some(".M"), Some(submodule)) if submodule.starts_with("S.") => None,
            (Some(_), Some(submodule)) if submodule.starts_with('S') => {
                Some(SwitchObstacle::Submodule)
            }
            _ => Some(SwitchObstacle::Changes),
        },
        Some("#" | "!") | None => None,
        Some(_) => Some(SwitchObstacle::Changes),
    }
}

#[cfg(test)]
mod tests;
