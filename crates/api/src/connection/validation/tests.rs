use std::collections::BTreeSet;

use super::*;

#[test]
fn only_daemon_lifecycle_methods_are_exempt_from_whole_host_read_write_rules() {
    let admin: BTreeSet<_> = implemented_methods()
        .filter(|spec| {
            spec.target == GuestTarget::HostOperator && spec.action == model::methods::Action::Admin
        })
        .map(|spec| spec.name)
        .collect();
    assert_eq!(
        admin,
        BTreeSet::from([
            "daemon.update.request",
            "server.restart.request",
            "server.shutdown.request"
        ])
    );
}

#[test]
fn catalog_and_implemented_methods_keep_their_envelope_metadata() {
    let specs: Vec<_> = implemented_methods().collect();
    let names: BTreeSet<_> = specs.iter().map(|spec| spec.name).collect();
    assert_eq!(specs.len(), names.len());
    assert!(names.contains("workspace.get.request"));
    for method in [
        "agent.side_question.ask.request",
        "agent.side_question.cancel.request",
        "agent.side_question.history.request",
        "agent.side_question.transfer.request",
        "provider.presets.describe.request",
        "provider.presets.list.request",
        "provider.presets.save.request",
        "provider.presets.delete.request",
    ] {
        assert!(names.contains(method), "{method}");
        assert_eq!(lookup(method).unwrap().spec.kind, InboundKind::Request);
    }
    for spec in specs {
        let metadata = lookup(spec.name).expect("declared method must exist");
        assert_eq!(metadata.spec, spec, "{}", spec.name);
        assert_eq!(metadata.capability, spec.name);
    }
    assert!(lookup("connection.single.v1").is_none());
    for unknown in [
        "project.list.unknown",
        "schedule/list",
        "register_push_token",
    ] {
        assert!(lookup(unknown).is_none());
    }
}

#[test]
fn request_validation_preserves_error_precedence_and_status_unsubscribe_alias() {
    let implemented = ["connection.ping".to_owned()];
    let negotiated = [
        "connection.ping".to_owned(),
        "server.status.subscribe".to_owned(),
    ];
    assert_eq!(
        request("connection.ping", &implemented, &negotiated),
        Ok(())
    );
    assert_eq!(
        request("server.status.unsubscribe", &implemented, &negotiated),
        Ok(())
    );
    assert_eq!(
        request("server.status.unsubscribe", &implemented, &[]),
        Err(ErrorCode::UnsupportedCapability)
    );
    assert_eq!(request("unknown", &[], &[]), Err(ErrorCode::MethodNotFound));
    assert_eq!(
        request("terminal.input", &[], &[]),
        Err(ErrorCode::InvalidMessage)
    );
    assert_eq!(
        request("schedule.list.request", &[], &[]),
        Err(ErrorCode::UnsupportedCapability)
    );
    assert_eq!(
        request(
            "schedule.list.request",
            &[],
            &["schedule.list.request".to_owned()]
        ),
        Err(ErrorCode::NotImplemented)
    );
}

#[test]
fn placeholders_keep_direction_and_negotiation_checks() {
    let negotiated = ["terminal.input".to_owned()];
    assert_eq!(
        placeholder("terminal.input", InboundKind::Event, &negotiated),
        ErrorCode::NotImplemented
    );
    assert_eq!(
        placeholder("terminal.input", InboundKind::Response, &negotiated),
        ErrorCode::InvalidMessage
    );
    assert_eq!(
        placeholder("push.register", InboundKind::Event, &negotiated),
        ErrorCode::UnsupportedCapability
    );
    assert_eq!(
        placeholder("register_push_token", InboundKind::Event, &negotiated),
        ErrorCode::MethodNotFound
    );
}
