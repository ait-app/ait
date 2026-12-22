use model::methods::Method;

use super::Operation;
use crate::service::METHODS;

fn parse(name: &str) -> Option<Operation> {
    Operation::parse(&Method::from(name).rest())
}

#[test]
fn every_declared_method_decodes_to_a_distinct_operation() {
    let operations: Vec<_> = METHODS
        .iter()
        .map(|spec| parse(spec.name).expect(spec.name))
        .collect();

    for (index, operation) in operations.iter().enumerate() {
        assert!(!operations[..index].contains(operation), "{operation:?}");
    }
    assert_eq!(parse("schedule.run_once.request"), Some(Operation::RunOnce));
    assert_eq!(
        parse("schedule.run_once.start.request"),
        Some(Operation::StartRun)
    );
}

#[test]
fn extra_missing_or_unknown_segments_do_not_decode() {
    for name in [
        "schedule.request",
        "schedule.create.extra.request",
        "schedule.start.request",
        "schedule.list.all",
    ] {
        assert_eq!(parse(name), None, "{name}");
    }
}
