use super::*;

#[test]
fn results_keep_item_order_across_workers() {
    let items = (0..1_000_u64).collect::<Vec<_>>();
    let squares = map(&items, |item| item * item);
    assert_eq!(
        squares,
        items.iter().map(|item| item * item).collect::<Vec<_>>()
    );
}

#[test]
fn empty_and_single_inputs_run_inline() {
    assert!(map(&[] as &[u8], |item| *item).is_empty());
    let caller = std::thread::current().id();
    assert_eq!(map(&[7], |_| std::thread::current().id()), [caller]);
}

#[test]
#[should_panic(expected = "worker failure")]
fn worker_panics_reach_the_caller() {
    let items = (0..64).collect::<Vec<_>>();
    map(&items, |item| assert!(*item != 63, "worker failure"));
}
