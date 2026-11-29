use serde_json::json;

use super::*;

#[test]
fn coalesces_reports_per_directory_and_keeps_the_newest_pull_request() {
    let changes = CheckoutChanges::default();
    changes.local("/a");
    changes.pull_request("/b", json!({"forge": "github"}));
    changes.pull_request("/b", json!({"forge": "gitlab"}));
    changes.local("/b");
    assert_eq!(
        changes.drain(),
        BTreeMap::from([
            ("/a".to_owned(), None),
            ("/b".to_owned(), Some(json!({"forge": "gitlab"}))),
        ])
    );
    assert!(changes.drain().is_empty());
}

#[tokio::test]
async fn waits_for_a_report_and_takes_it_once() {
    let changes = CheckoutChanges::default();
    let reporter = changes.clone();
    let waiting = tokio::spawn(async move { changes.take().await });
    tokio::task::yield_now().await;
    assert!(!waiting.is_finished());
    reporter.local("/a");
    assert_eq!(
        waiting.await.unwrap(),
        BTreeMap::from([("/a".to_owned(), None)])
    );
    tokio::select! {
        biased;
        taken = reporter.take() => panic!("nothing is pending: {taken:?}"),
        () = std::future::ready(()) => {}
    }
}
