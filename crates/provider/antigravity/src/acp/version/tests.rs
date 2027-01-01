use super::*;

#[test]
fn classifies_supported_old_and_unverified_release_strings() {
    for old in ["1.3.0", "1.5.13", "1.5.14\n"] {
        let status = classify(old.as_bytes());
        assert_eq!(status, Status::Legacy(old.trim().to_owned()));
        assert!(!status.has_completion_fixes());
        let guidance = status.upgrade_guidance().unwrap();
        assert!(guidance.contains(old.trim()));
        assert!(guidance.contains("1.5.15"));
    }
    for bad in [
        "1.5.15-beta",
        "unknown",
        "",
        "agy 1.5.18",
        "1.5",
        "1.5.18.1",
    ] {
        let status = classify(bad.as_bytes());
        assert_eq!(status, Status::Unverified, "{bad}");
        assert!(!status.has_completion_fixes());
        assert!(status.upgrade_guidance().unwrap().contains("1.5.15"));
    }
    for ok in ["1.5.16", "1.5.18\n", "1.6.0", "2.0.0"] {
        let status = classify(ok.as_bytes());
        assert_eq!(status, Status::Supported(ok.trim().to_owned()), "{ok}");
        assert!(status.has_completion_fixes());
        assert_eq!(status.upgrade_guidance(), None);
    }
}

#[test]
fn completion_fix_does_not_claim_child_approval_support() {
    let status = classify(b"1.5.15");
    assert!(status.has_completion_fixes());
    let guidance = status.upgrade_guidance().unwrap();
    assert!(guidance.contains("1.5.16"));
    assert!(guidance.contains("new session"));
    assert!(guidance.contains("approval"));
}

#[test]
fn only_a_parsed_older_release_predates_a_feature() {
    for (version, older) in [
        ("1.5.21", true),
        ("1.3.0", true),
        ("1.5.22", false),
        ("1.6.2", false),
        ("2.0.0", false),
        ("1.5.21-beta", false),
        ("unknown", false),
    ] {
        let status = classify(version.as_bytes());
        assert_eq!(status.predates((1, 5, 22)), older, "{version}");
    }
}
