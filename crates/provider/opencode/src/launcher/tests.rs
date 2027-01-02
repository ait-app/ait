use super::{forks, supported};

#[test]
fn only_supported_v2_releases_have_the_required_catalog() {
    for version in ["2.0.25", "2.0.26", "2.0.27", "2.1.0", "2.12.0"] {
        assert!(supported(version), "{version}");
    }
    for version in [
        "0.9.0", "1.18.4", "1.19.6", "2.0.0", "2.0.20", "2.0.24", "3.0.0", "2.0", "invalid",
    ] {
        assert!(!supported(version), "{version}");
    }
}

#[test]
fn forking_before_a_message_requires_native_2_2() {
    for version in ["2.2.0", "2.2.7", "2.4.4", "2.12.0"] {
        assert!(forks(version), "{version}");
    }
    for version in ["1.18.4", "2.0.25", "2.1.4", "3.0.0", "2", "invalid"] {
        assert!(!forks(version), "{version}");
    }
}
