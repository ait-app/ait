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
