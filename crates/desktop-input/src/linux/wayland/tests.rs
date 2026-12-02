use super::{Bounds, SourceType, matches_capture};

#[test]
fn requires_the_captured_monitor_even_when_outputs_have_identical_sizes() {
    let bounds = Bounds {
        x: -1200,
        y: 0,
        width: 1200,
        height: 900,
    };
    let origin = Some((-1200, 0));
    let size = Some((1200, 900));
    assert!(matches_capture(
        bounds,
        Some(SourceType::Monitor),
        origin,
        size
    ));
    assert!(matches_capture(bounds, None, origin, size));
    assert!(!matches_capture(
        bounds,
        Some(SourceType::Window),
        origin,
        size
    ));
    assert!(!matches_capture(
        bounds,
        Some(SourceType::Virtual),
        origin,
        size
    ));
    assert!(!matches_capture(bounds, None, Some((0, 0)), size));
    assert!(!matches_capture(bounds, None, origin, None));
    assert!(!matches_capture(bounds, None, None, size));
}
