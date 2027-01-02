use serde_json::json;

use super::*;

#[test]
fn reads_missing_and_existing_documents_and_rejects_invalid_json() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().to_str().unwrap();
    let store = LocalProjectConfigStore;
    assert_eq!(
        store.read(root).unwrap(),
        ProjectConfigDocument {
            config: None,
            revision: None
        }
    );
    std::fs::write(
        fixture.path().join(PROJECT_CONFIG_FILE_NAME),
        "{\"future\":true}",
    )
    .unwrap();
    let document = store.read(root).unwrap();
    assert_eq!(document.config, Some(json!({"future":true})));
    assert!(document.revision.is_some());
    std::fs::write(fixture.path().join(PROJECT_CONFIG_FILE_NAME), "invalid").unwrap();
    assert_eq!(store.read(root), Err(ProjectConfigStoreError::Invalid));
}

#[test]
fn reads_a_document_saved_with_a_byte_order_mark_and_writes_it_back_without_one() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().to_str().unwrap();
    let path = fixture.path().join(PROJECT_CONFIG_FILE_NAME);
    std::fs::write(&path, "\u{feff}{\"scripts\":{}}").unwrap();
    let store = LocalProjectConfigStore;

    let document = store.read(root).unwrap();

    assert_eq!(document.config, Some(json!({"scripts":{}})));
    let written = store
        .write(root, &json!({"scripts":{}}), document.revision)
        .unwrap();
    assert!(matches!(written, ProjectConfigWrite::Written { .. }));
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "{\n  \"scripts\": {}\n}\n"
    );
}

#[test]
fn writes_atomically_and_rejects_stale_or_absent_revision_mismatches() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().to_str().unwrap();
    let store = LocalProjectConfigStore;
    let first = store.write(root, &json!({"one":1}), None).unwrap();
    let ProjectConfigWrite::Written { revision, .. } = first else {
        panic!("expected write")
    };
    assert_eq!(
        std::fs::read_to_string(fixture.path().join(PROJECT_CONFIG_FILE_NAME)).unwrap(),
        "{\n  \"one\": 1\n}\n"
    );
    assert!(matches!(
        store.write(root, &json!({"two":2}), None).unwrap(),
        ProjectConfigWrite::Stale {
            current_revision: Some(_)
        }
    ));
    assert_eq!(store.read(root).unwrap().config, Some(json!({"one":1})));
    let second = store
        .write(root, &json!({"two":2}), Some(revision))
        .unwrap();
    assert!(matches!(second, ProjectConfigWrite::Written { .. }));
}

#[test]
fn only_ait_json_determines_the_document_and_its_revision() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().to_str().unwrap();
    std::fs::write(fixture.path().join("paseo.json"), "{}").unwrap();
    let store = LocalProjectConfigStore;
    assert_eq!(
        store.config_path(fixture.path()).unwrap(),
        fixture.path().join("ait.json")
    );
    assert_eq!(
        store.read(root).unwrap(),
        ProjectConfigDocument {
            config: None,
            revision: None
        }
    );
    assert!(matches!(
        store.write(root, &json!({"current": true}), None).unwrap(),
        ProjectConfigWrite::Written { .. }
    ));
}

#[test]
fn oversized_documents_are_rejected_without_parsing() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path().join(PROJECT_CONFIG_FILE_NAME);
    File::create(&path)
        .unwrap()
        .set_len(u64::from(MAX_CONFIG_BYTES) + 1)
        .unwrap();
    assert_eq!(
        LocalProjectConfigStore.read(fixture.path().to_str().unwrap()),
        Err(ProjectConfigStoreError::Invalid)
    );
}

#[cfg(unix)]
#[test]
fn a_written_project_config_keeps_the_mode_of_the_file_it_replaces() {
    use std::os::unix::fs::PermissionsExt;
    for expected_mode in [0o600, 0o640, 0o644] {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().to_str().unwrap();
        let store = LocalProjectConfigStore;
        let original = fixture.path().join(PROJECT_CONFIG_FILE_NAME);
        std::fs::write(&original, "{}").unwrap();
        std::fs::set_permissions(&original, std::fs::Permissions::from_mode(expected_mode))
            .unwrap();
        let revision = store.read(root).unwrap().revision;
        assert!(matches!(
            store
                .write(root, &json!({"future":true}), revision)
                .unwrap(),
            ProjectConfigWrite::Written { .. }
        ));
        let path = fixture.path().join(PROJECT_CONFIG_FILE_NAME);
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, expected_mode);
        assert_eq!(
            store.read(root).unwrap().config,
            Some(json!({"future":true}))
        );
    }
}

#[cfg(unix)]
#[test]
fn a_new_project_config_is_readable_by_the_shared_checkout() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().to_str().unwrap();
    assert!(matches!(
        LocalProjectConfigStore
            .write(root, &json!({}), None)
            .unwrap(),
        ProjectConfigWrite::Written { .. }
    ));
    let mode = std::fs::metadata(fixture.path().join(PROJECT_CONFIG_FILE_NAME))
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(mode, 0o644);
}

#[test]
fn a_document_beyond_the_read_limit_is_refused_instead_of_persisted() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().to_str().unwrap();
    let store = LocalProjectConfigStore;
    let oversized = json!({"note":"x".repeat(usize::try_from(MAX_CONFIG_BYTES).unwrap() + 1)});
    assert_eq!(
        store.write(root, &oversized, None),
        Err(ProjectConfigStoreError::Write)
    );
    // The persisted project configuration stays within the limit the read path enforces.
    assert_eq!(store.read(root).unwrap().config, None);
}
