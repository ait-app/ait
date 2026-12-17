use super::*;

fn guest(permission: ShareRole) -> Visitor {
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
        (ShareRole::Viewer, true, false),
        (ShareRole::Submitter, false, false),
        (ShareRole::Collaborator, true, true),
        (ShareRole::Operate, true, true),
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
        let mut visitor = guest(ShareRole::Viewer);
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
    let mut visitor = guest(ShareRole::Viewer);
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
    visitor.permission = ShareRole::Collaborator;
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
    let mut visitor = guest(ShareRole::Viewer);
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
    visitor.permission = ShareRole::Operate;
    assert!(policies.manages_host(&visitor));
    assert!(!policies.allows(&visitor, MethodSpec::request("new"), now, Resource::Method));
}

#[test]
fn operation_rules_match_declared_targets_independently_of_wire_names() {
    let visitor = guest(ShareRole::Collaborator);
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

#[test]
fn custom_capabilities_are_independent_and_never_widened_by_global_permits() {
    use model::share::{AccessLevel, AgentVisibility, GitAccess};

    let rule = |operation, allow| Rule {
        subject: Subject::Everyone,
        share_id: None,
        when: When::Always,
        operation,
        allow,
    };
    let policies = Policies::compile(vec![
        rule(Operation::Read, true),
        rule(Operation::Write, true),
        rule(Operation::Approve, true),
        rule(Operation::Terminal, true),
    ])
    .expect("global permits");
    let access = CustomAccess {
        files: AccessLevel::View,
        download: false,
        agents: AgentVisibility::Own,
        control: model::share::AgentControl::Own,
        create: false,
        approve: false,
        terminal: AccessLevel::View,
        git: GitAccess::Local,
    };
    let allows = |access, spec, own| {
        policies.allows(
            &guest(ShareRole::Custom(access)),
            spec,
            Time::default(),
            Resource::CreatedByVisitor(own),
        )
    };
    let method = MethodSpec::request("example");
    for target in [
        GuestTarget::Agent,
        GuestTarget::Timeline,
        GuestTarget::ParentAgent,
    ] {
        assert!(allows(access, method.read(target), true));
        assert!(!allows(access, method.read(target), false));
    }
    for target in [GuestTarget::File, GuestTarget::Terminal, GuestTarget::Git] {
        assert!(allows(access, method.read(target), true));
    }
    for target in [GuestTarget::Download, GuestTarget::AgentDownload] {
        assert!(!allows(access, method.read(target), true));
    }
    assert!(allows(access, method.write(GuestTarget::Git), true));
    assert!(allows(access, method.write(GuestTarget::Send), true));
    assert!(!allows(access, method.write(GuestTarget::Send), false));
    for target in [
        GuestTarget::AgentCreate,
        GuestTarget::Approve,
        GuestTarget::GitPush,
        GuestTarget::Edit,
        GuestTarget::TerminalDrive,
        GuestTarget::TerminalCreate,
        GuestTarget::Workspace,
        GuestTarget::Owner,
        GuestTarget::Inbox,
    ] {
        assert!(!allows(access, method.write(target), true), "{target:?}");
    }

    let full = CustomAccess {
        files: AccessLevel::Edit,
        download: true,
        agents: AgentVisibility::All,
        control: model::share::AgentControl::Own,
        create: true,
        approve: true,
        terminal: AccessLevel::Edit,
        git: GitAccess::Push,
    };
    for target in [
        GuestTarget::AgentCreate,
        GuestTarget::Approve,
        GuestTarget::GitPush,
        GuestTarget::Edit,
        GuestTarget::TerminalDrive,
        GuestTarget::TerminalCreate,
    ] {
        assert!(allows(full, method.write(target), true), "{target:?}");
    }
    assert!(!allows(full, method.write(GuestTarget::Approve), false));
    assert!(allows(full, method.read(GuestTarget::AgentDownload), false));
    let deny = Policies::compile(vec![rule(Operation::Download, false)]).expect("restriction");
    assert!(!deny.allows(
        &guest(ShareRole::Custom(full)),
        method.read(GuestTarget::Download),
        Time::default(),
        Resource::Method
    ));
}

#[test]
fn collaborator_needs_separate_authorization_for_approvals_and_push() {
    let policies = Policies::default();
    let guest = guest(ShareRole::Collaborator);
    for target in [
        GuestTarget::Approve,
        GuestTarget::GitPush,
        GuestTarget::GitRemote,
    ] {
        assert!(!policies.allows(
            &guest,
            MethodSpec::request("example").write(target),
            Time::default(),
            Resource::CreatedByVisitor(true)
        ));
    }
}
