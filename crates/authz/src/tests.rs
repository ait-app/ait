use super::*;

fn guest(permission: Permission) -> Visitor {
    serde_json::from_value(json!({
        "user_id":Uuid::nil(), "share_id":Uuid::max(), "resource_kind":"workspace",
        "resource_key":"w", "permission":permission, "group_id":Uuid::nil()
    }))
    .expect("visitor")
}

#[test]
fn share_bits_and_immutable_floor() {
    let policies = Policies::compile(vec![]).expect("base");
    for (permission, read, write) in [
        (Permission::Read, true, false),
        (Permission::Write, false, true),
        (Permission::ReadWrite, true, true),
        (Permission::Operate, true, true),
    ] {
        let allows = |spec| policies.allows(&guest(permission), spec, Time::default());
        assert_eq!(
            allows(MethodSpec::request("agent.get.request").read()),
            read
        );
        assert_eq!(
            allows(MethodSpec::request("agent.create.request").write()),
            write
        );
        assert!(!allows(MethodSpec::request("future.method")));
        assert!(allows(MethodSpec::request("server.info").connect()));
    }
}

#[test]
fn deny_wins_in_either_order_and_grants_stay_scoped() {
    let rule = Rule {
        subject: Subject::Group(Uuid::nil()),
        operation: Operation::Write,
        share_id: Some(Uuid::max()),
        when: When::Always,
        allow: true,
    };
    let deny = Rule {
        subject: Subject::User(Uuid::nil()),
        operation: Operation::Terminal,
        share_id: None,
        when: When::Night,
        allow: false,
    };
    let terminal = MethodSpec::event("terminal.input").write();
    for rules in [vec![rule.clone(), deny.clone()], vec![deny, rule.clone()]] {
        let policies = Policies::compile(rules).expect("valid");
        let mut visitor = guest(Permission::Read);
        assert!(policies.allows(&visitor, terminal, Time::default()));
        assert!(!policies.allows(
            &visitor,
            terminal,
            Time {
                night: true,
                weekend: false
            }
        ));
        visitor.group_id = None;
        assert!(!policies.allows(&visitor, terminal, Time::default()));
        visitor.group_id = Some(Uuid::nil());
        visitor.share_id = Uuid::nil();
        assert!(!policies.allows(&visitor, terminal, Time::default()));
    }
    assert!(Policies::compile(vec![rule; 65]).is_err());
}

#[test]
fn unverified_devices_cannot_match_allows_or_evade_denials() {
    let mut visitor = guest(Permission::Read);
    let device = Uuid::max();
    let mut rule = Rule {
        subject: Subject::Device(device),
        operation: Operation::Write,
        share_id: None,
        when: When::Always,
        allow: true,
    };
    let permit = Policies::compile(vec![rule.clone()]).unwrap();
    rule.subject = Subject::Kind(ClientKind::Web);
    rule.allow = false;
    let forbid = Policies::compile(vec![rule]).unwrap();
    let write = MethodSpec::request("agent.create.request").write();
    let now = Time::default();
    assert!(!permit.allows(&visitor, write, now));
    visitor.client = Some(Box::new(model::share::VerifiedClient {
        node_id: device,
        kind: ClientKind::Desktop,
        name: "web".into(),
    }));
    assert!(permit.allows(&visitor, write, now));
    visitor.permission = Permission::ReadWrite;
    assert!(forbid.allows(&visitor, write, now));
    visitor.client.as_mut().unwrap().kind = ClientKind::Web;
    assert!(!forbid.allows(&visitor, write, now));
    visitor.client = None;
    assert!(!forbid.allows(&visitor, write, now));
}
