use super::{request, split};

#[test]
fn request_splits_namespace_from_path() {
    assert_eq!(
        request("checkout.diff.get.request"),
        Some(("checkout", "diff.get"))
    );
    assert_eq!(
        request("checkout.commit.request"),
        Some(("checkout", "commit"))
    );
}

#[test]
fn request_rejects_names_without_request_suffix() {
    assert_eq!(request("checkout.diff.update"), None);
}

#[test]
fn split_yields_empty_remainder_for_last_segment() {
    assert_eq!(split("stash.save"), ("stash", "save"));
    assert_eq!(split("refresh"), ("refresh", ""));
}
