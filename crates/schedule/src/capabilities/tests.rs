use super::*;

#[test]
fn declarations_have_expected_kinds() {
    let specs: Vec<_> = implemented_methods().collect();
    assert_eq!(specs.len(), 10);
    assert!(
        specs
            .iter()
            .all(|spec| spec.kind == model::methods::InboundKind::Request)
    );
}
