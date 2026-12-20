use super::*;
use crate::skills::protocol::{Selection, Snapshot};

#[derive(Debug)]
struct FailingStore;
impl SkillStore for FailingStore {
    fn recover(&mut self) -> Result<(), ErrorCode> {
        Ok(())
    }
    fn automatic(&self) -> Result<bool, ErrorCode> {
        Ok(true)
    }
    fn selection(&self) -> Result<Option<Selection>, ErrorCode> {
        Ok(None)
    }
    fn import(&mut self, _: &Selection) -> Result<(), ErrorCode> {
        Err(ErrorCode::RegistryIo)
    }
    fn scan(&self, selection: &Selection) -> Result<Snapshot, ErrorCode> {
        Ok(Snapshot {
            state: "not-installed".into(),
            ops: vec![Operation {
                kind: Kind::Add,
                name: "alpha".into(),
            }],
            available: vec!["alpha".into()],
            installed: vec![],
            selection: selection.clone(),
        })
    }
    fn apply(&mut self, _: &Selection, _: &[Operation], _: ApplyMode) -> Result<(), ErrorCode> {
        Err(ErrorCode::RegistryIo)
    }
}

#[test]
fn requests_are_strict_and_io_failures_propagate() {
    let mut service = Skills::new(Box::new(FailingStore));
    assert_eq!(service.distribute(), Err(ErrorCode::RegistryIo));
    for method in [
        "agent.skills.get_status.request",
        "agent.skills.reconcile.request",
        "agent.skills.uninstall.request",
    ] {
        for params in [Value::Null, json!({"unexpected":true})] {
            assert_eq!(
                service.execute(&Method::from(method), params),
                Err(ErrorCode::InvalidMessage)
            );
        }
    }
    for params in [
        json!({"selection":{"mode":"all","skills":[]}}),
        json!({"selection":{"mode":"custom"}}),
        json!({"selection":{"mode":"all"},"unknown":1}),
        json!({"selection":{"mode":"all"},"confirmedRemovals":7}),
    ] {
        assert_eq!(
            service.execute(&Method::from("agent.skills.save_selection.request"), params),
            Err(ErrorCode::InvalidMessage)
        );
    }
    assert_eq!(
        service.execute(&Method::from("unknown"), json!({})),
        Err(ErrorCode::MethodNotFound)
    );
    assert_eq!(
        service.execute(
            &Method::from("agent.skills.import_legacy_selection.request"),
            json!({"selection":{"mode":"all"}})
        ),
        Err(ErrorCode::RegistryIo)
    );
    assert_eq!(
        service.execute(
            &Method::from("agent.skills.save_selection.request"),
            json!({"selection":{"mode":"all"}})
        ),
        Err(ErrorCode::RegistryIo)
    );
    assert_eq!(
        service.execute(&Method::from("agent.skills.reconcile.request"), json!({})),
        Err(ErrorCode::RegistryIo)
    );
}
