use crate::activity::ReportState;
use crate::protocol::ListRequest;
use crate::tests::support::{fixture, request};

#[test]
fn records_follow_creation_and_rename_and_shutdown_releases_surviving_processes() {
    let (mut service, _, calls) = fixture();
    calls.lock().unwrap().released = Some(0);
    let terminal = service.create(&request()).unwrap();
    let token = calls.lock().unwrap().launches[0].env["PASEO_ACTIVITY_TOKEN"].clone();
    service.rename(&terminal.id, "build").unwrap();
    let records = calls.lock().unwrap().remembered.0.clone();
    assert_eq!(records.len(), 2);
    let record: serde_json::Value = serde_json::from_str(&records[1]).unwrap();
    assert_eq!(record["id"], terminal.id.as_str());
    assert_eq!(record["workspaceId"], "w");
    assert_eq!(record["title"], "build");
    assert_eq!(record["activityToken"], token.as_str());
    let first: serde_json::Value = serde_json::from_str(&records[0]).unwrap();
    assert!(first["title"].is_null());

    service.shutdown().unwrap();

    let calls = calls.lock().unwrap();
    assert_eq!((calls.released, calls.killed), (Some(1), 0));
}

#[test]
fn shutdown_kills_daemon_owned_processes_and_skips_closed_ones() {
    let (mut service, _, calls) = fixture();
    let closed = service.create(&request()).unwrap();
    service.create(&request()).unwrap();
    service.kill(&closed.id).unwrap();

    service.shutdown().unwrap();

    let calls = calls.lock().unwrap();
    assert_eq!((calls.released, calls.killed), (None, 2));
}

#[test]
fn adoption_restores_identity_title_and_activity_secret_and_skips_unreadable_records() {
    let (mut earlier, _, earlier_calls) = fixture();
    let mut creation = request();
    creation.created_by = Some(model::share::VisitorGrant {
        share_id: uuid::Uuid::new_v4(),
        user_id: uuid::Uuid::new_v4(),
    });
    let terminal = earlier.create(&creation).unwrap();
    earlier.rename(&terminal.id, "build").unwrap();
    let token = earlier_calls.lock().unwrap().launches[0].env["PASEO_ACTIVITY_TOKEN"].clone();
    let record = earlier_calls.lock().unwrap().remembered.0[1].clone();
    let (mut service, _, calls) = fixture();
    calls.lock().unwrap().adoptable.0 = vec![record.clone(), "not a record".to_owned(), record];

    assert_eq!(service.adopt(), 1);

    let listed = service.list(&ListRequest::default()).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, terminal.id);
    assert_eq!(listed[0].created_by, creation.created_by);
    assert_eq!(listed[0].name, terminal.name);
    assert_eq!(listed[0].title.as_deref(), Some("build"));
    assert!(
        service
            .report_activity(&terminal.id, &token, ReportState::Running)
            .unwrap()
    );
    assert_eq!(service.adopt(), 0);
}
