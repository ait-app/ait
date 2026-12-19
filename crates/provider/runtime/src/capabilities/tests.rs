use std::collections::BTreeMap;

use model::methods::InboundKind;

use super::*;

#[test]
fn declarations_are_complete_and_unique() {
    let declared: Vec<_> = implemented_methods().collect();
    let declarations: BTreeMap<_, _> = declared.iter().map(|spec| (spec.name, spec.kind)).collect();
    assert_eq!(
        declared.len(),
        declarations.len(),
        "duplicate method declaration"
    );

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
        assert_eq!(
            declarations.get(method),
            Some(&InboundKind::Request),
            "{method} declaration"
        );
    }
}
