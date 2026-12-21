#[cfg(unix)]
use std::os::unix::fs::symlink;

#[cfg(unix)]
use crate::Api;

#[cfg(unix)]
#[tokio::test]
async fn offline_services_and_schedules_start_under_symlinked_root() {
    let root = tempfile::tempdir().unwrap();
    let actual = root.path().canonicalize().unwrap().join("actual");
    std::fs::create_dir(&actual).unwrap();
    let linked = root.path().join("linked");
    symlink(&actual, &linked).unwrap();

    let api = Api::new(
        "127.0.0.1:7316".parse().unwrap(),
        super::SERVER_ID.to_owned(),
        "instance".to_owned(),
        "offline-testing-symlink-token-32-characters".into(),
        super::services(&linked.join("offline")),
    )
    .unwrap();
    api.begin_shutdown();
    api.wait_closed().await;

    let schedules = super::schedules(&linked.join("nested/schedules"));
    schedules.shutdown().await.unwrap();
}

#[cfg(unix)]
#[test]
#[should_panic(expected = "Storage")]
fn schedules_still_rejects_symlinked_state_file() {
    let root = tempfile::tempdir().unwrap();
    let base = root.path().canonicalize().unwrap();
    let data = base.join("data");
    let outside = base.join("outside.json");
    std::fs::create_dir(&data).unwrap();
    std::fs::write(&outside, r#"{"version":2,"schedules":[]}"#).unwrap();
    symlink(&outside, data.join("schedules.json")).unwrap();

    let _ = super::schedules(&data);
}
