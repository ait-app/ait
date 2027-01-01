use super::{Input, Withdrawal};
use serde_json::{Value, json};

fn insert(start: u64, ids: &[&str]) -> Value {
    let items: Vec<_> = ids
        .iter()
        .map(|id| json!({"id":format!("item-{id}"),"source":{"kind":"user","rpcId":id}}))
        .collect();
    json!({"target":"next-turn","start":start,"inserted":items})
}

fn remove(start: u64, count: u64) -> Value {
    json!({"target":"next-turn","start":start,"removedCount":count,"inserted":[]})
}

#[test]
fn a_waiting_prompt_keeps_its_place_while_other_input_moves_around_it() {
    let mut input = Input::new("own");
    assert!(!input.spliced(&insert(0, &["other"])).unwrap());
    assert!(!input.spliced(&insert(1, &["own"])).unwrap());
    assert!(!input.spliced(&insert(0, &["first"])).unwrap());
    let mut step = remove(0, 3);
    step["target"] = json!("next-step");
    assert!(!input.spliced(&step).unwrap());

    input.turn_started();
    assert!(!input.spliced(&remove(0, 2)).unwrap());
    assert!(input.is_foreign_turn());

    input.turn_started();
    assert!(input.spliced(&remove(0, 1)).unwrap());
    assert!(!input.is_foreign_turn());
}

#[test]
fn a_turn_before_the_prompt_is_queued_is_foreign_only_with_inbox_evidence() {
    let mut input = Input::new("own");
    input.turn_started();
    assert!(!input.is_foreign_turn());
    input.spliced(&remove(0, 1)).unwrap();
    assert!(input.is_foreign_turn());
    input.admitted(&json!({"source":{"kind":"user","rpcId":"own"}}));
    assert!(!input.is_foreign_turn());
}

#[test]
fn only_a_waiting_prompt_can_be_withdrawn() {
    let mut input = Input::new("own");
    assert_eq!(input.withdraw(Withdrawal::Failed), None);
    input.spliced(&insert(0, &["own"])).unwrap();
    assert_eq!(input.withdraw(Withdrawal::Failed), Some("item-own"));
    assert_eq!(input.withdrawal(), Withdrawal::Failed);
    assert!(input.spliced(&remove(0, 1)).unwrap());
    assert_eq!(input.withdraw(Withdrawal::Cancelled), None);
}

#[test]
fn a_prompt_returned_by_an_aborted_turn_still_belongs_to_that_turn() {
    let mut input = Input::new("own");
    input.spliced(&insert(0, &["own"])).unwrap();
    input.turn_started();
    assert!(input.spliced(&remove(0, 1)).unwrap());
    assert!(!input.spliced(&insert(0, &["own"])).unwrap());
    assert!(!input.is_foreign_turn());
}

#[test]
fn malformed_splices_fail() {
    for data in [
        json!({"start":0,"inserted":[]}),
        json!({"target":"next-turn","inserted":[]}),
        json!({"target":"next-turn","start":0}),
        json!({"target":"next-turn","start":0,"removedCount":-1,"inserted":[]}),
    ] {
        assert!(Input::new("own").spliced(&data).is_err());
    }
}
