//! Observable GitHub payload contracts from Paseo services/github-service.test.ts.
use domain::workspace::protocol::workspace::{
    CheckStatus, ChecksStatus, Mergeable, ReviewDecision,
};
use serde_json::json;

use super::*;
use crate::forge::local::forge::parse::check_duration;
use crate::forge::ports::TimelineReviewState;

#[test]
fn incomplete_and_missing_forge_objects_remain_absent_instead_of_fabricated() {
    let context = ForgeContext {
        kind: ForgeKind::Github,
        host: "github.com".into(),
        project_path: "acme/app".into(),
    };
    for value in [
        json!({}),
        json!({"url":"https://github.com/acme/app/pull/1"}),
    ] {
        assert!(parse_status(&value, "main", &context).is_none());
    }
    for value in [
        json!({}),
        json!({"data":{"repository":{"pullRequest":null}}}),
    ] {
        let result = parse_timeline(&value.to_string(), 42).unwrap();
        assert_eq!(result.pr_number, 42);
        assert!(result.items.is_empty());
        assert!(result.error.is_some());
    }
}

#[test]
fn checks_ignore_incomplete_nodes_and_keep_pending_cancelled_and_skipped_states() {
    for (conclusion, expected) in [
        ("CANCELLED", CheckStatus::Cancelled),
        ("SKIPPED", CheckStatus::Skipped),
        ("NEUTRAL", CheckStatus::Skipped),
        ("FUTURE_STATE", CheckStatus::Pending),
    ] {
        let result = status(json!({"reviewDecision":"FUTURE_STATE","statusCheckRollup":[
            {"__typename":"CheckRun"}, {"__typename":"StatusContext"}, {"__typename":"Unknown"},
            {"__typename":"CheckRun","name":"build","status":"COMPLETED","conclusion":conclusion},
            {"__typename":"StatusContext","context":"legacy","state":"PENDING"}
        ]}));
        assert_eq!(result.checks.len(), 2);
        assert_eq!(result.checks[0].status, expected);
        assert_eq!(result.checks[1].status, CheckStatus::Pending);
        assert!(result.review_decision.is_none());
    }
    assert!(
        check_duration(
            &json!({"startedAt":"2026-01-02T00:00:00Z","completedAt":"2026-01-01T00:00:00Z"})
        )
        .is_none()
    );
    assert!(check_duration(&json!({"startedAt":"2020-01-01T00:00:00Z"})).is_some());
}

fn status(fields: Value) -> PullRequestStatus {
    let mut value = json!({"number":42,"url":"https://github.example/parent/project/pull/42",
        "title":"Change","state":"OPEN"});
    let Value::Object(fields) = fields else {
        panic!("status fields must be an object")
    };
    value.as_object_mut().unwrap().extend(fields);
    parse_status(
        &value,
        "local-head",
        &ForgeContext {
            kind: ForgeKind::Github,
            host: "github.example".into(),
            project_path: "fork/project".into(),
        },
    )
    .unwrap()
}

fn timeline(pr: Value) -> PullRequestTimeline {
    let mut response = json!({"data":{"repository":{}}});
    response["data"]["repository"]["pullRequest"] = pr;
    parse_timeline(&response.to_string(), 42).unwrap()
}

#[test]
fn enterprise_status_uses_pull_url_identity_and_preserves_checkout_head_fallback() {
    let result = status(json!({"isDraft":true}));
    assert_eq!(result.repo_owner.as_deref(), Some("parent"));
    assert_eq!(result.repo_name.as_deref(), Some("project"));
    assert_eq!(result.project_path.as_deref(), Some("fork/project"));
    assert_eq!(result.head_ref_name, "local-head");
    assert!(result.is_draft);
    assert_eq!(result.number, Some(42));
}

#[test]
fn status_preserves_pull_request_source_commit_after_merge() {
    let result = status(json!({"headRefOid":"abc123", "mergedAt":"2026-10-05T00:00:00Z"}));
    assert_eq!(result.head_sha.as_deref(), Some("abc123"));
    assert!(result.is_merged);
    assert_eq!(result.state, "merged");
    assert!(status(json!({})).head_sha.is_none());
}

#[test]
fn check_rollup_failure_dominates_pending_and_supports_graphql_context_nodes() {
    let cases = [
        ("FAILURE", ChecksStatus::Failure),
        ("IN_PROGRESS", ChecksStatus::Pending),
        ("SUCCESS", ChecksStatus::Success),
    ];
    for (state, expected) in cases {
        let result = status(json!({"statusCheckRollup":{"contexts":{"nodes":[
            {"__typename":"StatusContext","context":"legacy","state":"SUCCESS"},
            {"__typename":"CheckRun","name":"tests","status":if state == "IN_PROGRESS" {"IN_PROGRESS"} else {"COMPLETED"},"conclusion":state}
        ]}}}));
        assert_eq!(result.checks_status, expected);
        assert_eq!(result.checks.len(), 2);
    }
    let mixed = status(json!({"statusCheckRollup":[
        {"__typename":"StatusContext","context":"legacy","state":"ERROR"},
        {"__typename":"CheckRun","name":"tests","status":"IN_PROGRESS"}
    ]}));
    assert_eq!(mixed.checks_status, ChecksStatus::Failure);
    assert_eq!(status(json!({})).checks_status, ChecksStatus::None);
}

#[test]
fn status_check_metadata_includes_workflow_ids_and_formatted_duration() {
    let result = status(
        json!({"statusCheckRollup":[{"__typename":"CheckRun","name":"tests",
        "status":"COMPLETED","conclusion":"SUCCESS","databaseId":9,"workflowName":"CI",
        "checkSuite":{"workflowRun":{"databaseId":44}},"detailsUrl":"https://example/check",
        "startedAt":"2026-01-01T00:00:00Z","completedAt":"2026-01-01T01:02:03Z"}]}),
    );
    let check = &result.checks[0];
    assert_eq!(check.workflow.as_deref(), Some("CI"));
    assert_eq!(check.duration.as_deref(), Some("1h 2m 3s"));
    assert_eq!(check.check_run_id, Some(9));
    assert_eq!(check.workflow_run_id, Some(44));
    assert_eq!(check.url.as_deref(), Some("https://example/check"));
}

#[test]
fn unexpected_mergeability_stays_unknown_while_review_decisions_are_normalized() {
    for value in [Value::Null, json!("unexpected"), json!(42)] {
        let result = status(json!({"mergeable":value,"reviewDecision":"REVIEW_REQUIRED"}));
        assert_eq!(result.mergeable, Mergeable::Unknown);
        assert_eq!(result.review_decision, Some(ReviewDecision::Pending));
    }
    let merged = status(json!({"state":"CLOSED","mergedAt":"2026-01-01T00:00:00Z"}));
    assert!(merged.is_merged);
    assert_eq!(merged.state, "merged");
}

#[test]
fn inline_comments_are_deduplicated_without_losing_review_and_location_identity() {
    let comment = json!({"id":"comment","body":"inline","createdAt":"2026-01-01T00:00:00Z",
        "pullRequestReview":{"id":"review"},"author":{"login":"author"}});
    let result = timeline(
        json!({"comments":{"nodes":[comment]},"reviewThreads":{"nodes":[
            {"id":"thread","path":"src/lib.rs","line":24,"startLine":20,"isResolved":true,
            "isOutdated":false,"comments":{"nodes":[comment]}}
        ]}}),
    );
    assert_eq!(result.items.len(), 1);
    let PullRequestTimelineItem::Comment {
        review_id,
        location: Some(location),
        ..
    } = &result.items[0]
    else {
        panic!("inline comment missing")
    };
    assert_eq!(review_id.as_deref(), Some("review"));
    assert_eq!(location.thread_id.as_deref(), Some("thread"));
    assert_eq!(location.path, "src/lib.rs");
    assert_eq!((location.start_line, location.line), (Some(20), Some(24)));
    assert_eq!(location.is_resolved, Some(true));
}

#[test]
fn timeline_sorts_reviews_and_comments_chronologically_with_stable_id_ties() {
    let result = timeline(
        json!({"reviews":{"nodes":[{"id":"z","state":"APPROVED","submittedAt":"2026-01-02T00:00:00Z"}]},
        "comments":{"nodes":[{"id":"b","createdAt":"2026-01-01T00:00:00Z","author":null},
        {"id":"a","createdAt":"2026-01-01T00:00:00Z"}]}}),
    );
    assert_eq!(
        result
            .items
            .iter()
            .map(|item| timeline_key(item).1)
            .collect::<Vec<_>>(),
        ["a", "b", "z"]
    );
    let PullRequestTimelineItem::Comment { author, .. } = &result.items[0] else {
        panic!("comment missing")
    };
    assert_eq!(author, "unknown");
}

#[test]
fn every_timeline_connection_including_nested_thread_comments_can_mark_truncation() {
    for field in ["reviews", "comments", "reviewThreads"] {
        let mut pr = json!({});
        pr[field] = json!({"nodes":[],"pageInfo":{"hasNextPage":true}});
        assert!(timeline(pr).truncated, "{field}");
    }
    assert!(timeline(json!({"reviewThreads":{"nodes":[{"comments":{"nodes":[],"pageInfo":{"hasNextPage":true}}}]}})).truncated);
    assert!(!timeline(json!({})).truncated);
}

#[test]
fn unsupported_empty_reviews_are_omitted_but_meaningful_review_bodies_are_retained() {
    let result = timeline(json!({"reviews":{"nodes":[
        {"id":"empty","state":"PENDING","body":"  "},
        {"id":"body","state":"DISMISSED","body":"Explanation"},
        {"id":"approved","state":"APPROVED","body":""}
    ]}}));
    assert_eq!(result.items.len(), 2);
    let PullRequestTimelineItem::Review { review_state, .. } = &result.items[1] else {
        panic!("review missing")
    };
    assert_eq!(*review_state, TimelineReviewState::Commented);
}

#[test]
fn failed_jobs_include_actionable_conclusions_and_cap_the_result_at_five() {
    let jobs: Vec<_> = ["success", "failure", "timed_out", "action_required", "cancelled", "failure", "failure"]
        .iter().enumerate().map(|(index,conclusion)|json!({"id":index+1,"name":format!("job-{index}"),"conclusion":conclusion})).collect();
    let (failed, truncated) = parse_failed_jobs(&json!({"jobs":jobs}), 2).unwrap();
    assert_eq!(
        failed.iter().map(|job| job.job_id).collect::<Vec<_>>(),
        [2, 3, 4, 5, 6]
    );
    assert!(truncated);
    assert!(failed.iter().all(|job| job.log_tail.is_none()));
    let (failed, truncated) = parse_failed_jobs(&json!({"jobs":jobs}), 7).unwrap();
    assert!(truncated);
    assert_eq!(failed.len(), 5);
    assert_eq!(failed.last().unwrap().job_id, 7);
}

#[test]
fn full_workflow_page_marks_truncation_even_when_all_jobs_succeeded() {
    let jobs = vec![json!({"id":1,"name":"ok","conclusion":"success"}); 100];
    let (failed, truncated) = parse_failed_jobs(&json!({"jobs":jobs}), 2).unwrap();
    assert!(failed.is_empty());
    assert!(truncated);
    assert!(!parse_failed_jobs(&json!({"jobs":[]}), 2).unwrap().1);
}
