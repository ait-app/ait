//! Segment-by-segment parsing of canonical request method names.

/// Strip the `.request` suffix and split off the method's namespace.
///
/// # Arguments
/// * `method` - Canonical method name such as `checkout.diff.get.request`.
///
/// # Returns
/// The namespace and the remaining dotted path, or `None` for a non-request name.
pub(crate) fn request(method: &str) -> Option<(&str, &str)> {
    method.strip_suffix(".request").map(split)
}

/// Split a dotted path at its first segment.
///
/// # Arguments
/// * `path` - Dotted method path, such as `diff.get`.
///
/// # Returns
/// The first segment and the remainder; the remainder is empty for a single segment.
pub(crate) fn split(path: &str) -> (&str, &str) {
    path.split_once('.').unwrap_or((path, ""))
}

#[cfg(test)]
mod tests;
