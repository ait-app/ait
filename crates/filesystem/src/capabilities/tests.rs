use std::collections::BTreeSet;

use super::*;

#[test]
fn declarations_are_complete_and_unique() {
    let declared: Vec<_> = implemented_methods().collect();
    let names: BTreeSet<_> = declared.iter().map(|spec| spec.name).collect();
    assert_eq!(declared.len(), 50);
    assert!(names.contains("checkout.pr.diff.request"));
    assert!(names.contains("checkout.pr.rerun.request"));
    assert!(names.contains("checkout.pr.update.request"));
    assert_eq!(declared.len(), names.len());
}
