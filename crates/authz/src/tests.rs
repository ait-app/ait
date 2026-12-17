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
        (Permission::Write, false, false),
        (Permission::ReadWrite, true, true),
        (Permission::Operate, true, true),
    ] {
        let allows =
            |spec| policies.allows(&guest(permission), spec, Time::default(), Resource::Method);
        assert_eq!(
            allows(MethodSpec::request("agent.get.request").read(GuestTarget::Agent)),
            read
        );
        assert_eq!(
            allows(MethodSpec::request("agent.create.request").write(GuestTarget::AgentCreate)),
            write
        );
        assert!(!allows(MethodSpec::request("future.method")));
        assert!(allows(
            MethodSpec::request("server.info").connect(GuestTarget::Handshake)
        ));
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
    let terminal = MethodSpec::event("terminal.input").write(GuestTarget::TerminalDrive);
    for rules in [vec![rule.clone(), deny.clone()], vec![deny, rule.clone()]] {
        let policies = Policies::compile(rules).expect("valid");
        let mut visitor = guest(Permission::Read);
        assert!(policies.allows(&visitor, terminal, Time::default(), Resource::Method));
        assert!(!policies.allows(
            &visitor,
            terminal,
            Time {
                night: true,
                weekend: false
            },
            Resource::Method
        ));
        visitor.group_id = None;
        assert!(!policies.allows(&visitor, terminal, Time::default(), Resource::Method));
        visitor.group_id = Some(Uuid::nil());
        visitor.share_id = Uuid::nil();
        assert!(!policies.allows(&visitor, terminal, Time::default(), Resource::Method));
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
    let write = MethodSpec::request("agent.create.request").write(GuestTarget::AgentCreate);
    let now = Time::default();
    assert!(!permit.allows(&visitor, write, now, Resource::Method));
    visitor.client = Some(Box::new(model::share::VerifiedClient {
        node_id: device,
        kind: ClientKind::Desktop,
        name: "web".into(),
    }));
    assert!(permit.allows(&visitor, write, now, Resource::Method));
    visitor.permission = Permission::ReadWrite;
    assert!(forbid.allows(&visitor, write, now, Resource::Method));
    visitor.client.as_mut().unwrap().kind = ClientKind::Web;
    assert!(!forbid.allows(&visitor, write, now, Resource::Method));
    visitor.client = None;
    assert!(!forbid.allows(&visitor, write, now, Resource::Method));
}

#[test]
fn explicit_grants_cannot_override_creator_or_management_boundaries() {
    let policies = Policies::compile(vec![Rule {
        subject: Subject::Everyone,
        operation: Operation::Write,
        share_id: None,
        when: When::Always,
        allow: true,
    }])
    .unwrap();
    let mut visitor = guest(Permission::Read);
    let now = Time::default();
    for target in [
        GuestTarget::Send,
        GuestTarget::Approve,
        GuestTarget::AgentDrive,
        GuestTarget::ParentAgentDrive,
        GuestTarget::AgentUpdate,
        GuestTarget::ItemsClose,
        GuestTarget::TerminalDrive,
    ] {
        let spec = MethodSpec::request("test").write(target);
        assert!(policies.allows(&visitor, spec, now, Resource::CreatedByVisitor(true)));
        assert!(!policies.allows(&visitor, spec, now, Resource::CreatedByVisitor(false)));
    }
    visitor.resource_kind = model::share::ResourceKind::Node;
    assert!(!policies.manages_host(&visitor));
    visitor.permission = Permission::Operate;
    assert!(policies.manages_host(&visitor));
    assert!(!policies.allows(&visitor, MethodSpec::request("new"), now, Resource::Method));
}

#[test]
fn operation_rules_match_declared_targets_independently_of_wire_names() {
    let visitor = guest(Permission::ReadWrite);
    let now = Time::default();
    for (operation, target) in [
        (Operation::Terminal, GuestTarget::ItemsClose),
        (Operation::Terminal, GuestTarget::TerminalDrive),
        (Operation::Files, GuestTarget::File),
        (Operation::Files, GuestTarget::Edit),
        (Operation::Approve, GuestTarget::Approve),
        (Operation::Download, GuestTarget::Download),
        (Operation::Download, GuestTarget::AgentDownload),
    ] {
        let policies = Policies::compile(vec![Rule {
            subject: Subject::Everyone,
            operation,
            share_id: None,
            when: When::Always,
            allow: false,
        }])
        .unwrap();
        let method = MethodSpec::request("renamed");
        let spec = if operation == Operation::Download {
            method.read(target)
        } else {
            method.write(target)
        };
        assert!(!policies.allows(&visitor, spec, now, Resource::Method));
        assert!(policies.allows(
            &visitor,
            method.read(GuestTarget::Open),
            now,
            Resource::Method
        ));
    }
}
