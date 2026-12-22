use super::{Action, GuestTarget, InboundKind, MethodSpec};

#[test]
fn whole_host_scope_preserves_the_declared_action() {
    let method = MethodSpec::request("example");
    for (spec, action) in [
        (method.read(GuestTarget::HostOperator), Action::Read),
        (method.write(GuestTarget::HostOperator), Action::Write),
        (method.admin(GuestTarget::HostOperator), Action::Admin),
    ] {
        assert_eq!(spec.action, action);
        assert_eq!(spec.target, GuestTarget::HostOperator);
    }
}

#[test]
fn declarations_preserve_names_and_explicit_message_directions() {
    for (method, name, kind) in [
        (
            MethodSpec::request("connection.ping"),
            "connection.ping",
            InboundKind::Request,
        ),
        (
            MethodSpec::event("terminal.input"),
            "terminal.input",
            InboundKind::Event,
        ),
        (
            MethodSpec::response("browser.automation.execute.response"),
            "browser.automation.execute.response",
            InboundKind::Response,
        ),
    ] {
        assert_eq!(method.action, Action::Admin);
        assert_eq!(method.target, GuestTarget::Owner);
        assert_eq!(method.name, name);
        assert_eq!(method.kind, kind);
    }
}

#[test]
fn method_strips_request_suffix_and_consumes_one_segment_at_a_time() {
    let method = super::Method::from("checkout.diff.get.request");
    assert_eq!(method.split(), ("checkout", "diff.get"));
    let method = method.rest();
    assert_eq!(method.path(), "diff.get");
    let method = method.rest().rest();
    assert_eq!(method.split(), ("", ""));
    assert_eq!(method, "checkout.diff.get.request");
}

#[test]
fn method_without_request_suffix_keeps_every_segment() {
    let method = super::Method::from("server.info");
    assert_eq!(method.split(), ("server", "info"));
    assert_eq!(
        super::Method::from("diagnostics.request").split(),
        ("diagnostics", "")
    );
}

#[test]
fn split_yields_empty_remainder_for_last_segment() {
    assert_eq!(super::split("stash.save"), ("stash", "save"));
    assert_eq!(super::split("refresh"), ("refresh", ""));
}

#[test]
fn routable_strips_only_the_request_suffix() {
    assert_eq!(super::routable("agent.get.request"), "agent.get");
    assert_eq!(
        super::routable("internal.provider.availability"),
        "internal.provider.availability"
    );
    assert_eq!(super::routable("request"), "request");
}
