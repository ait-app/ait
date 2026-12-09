use super::super::resolver::ForgeKind;
use super::pipeline::numeric_id;
use super::timeline::{entry, review_state};
use super::*;
use crate::forge::ports::{PullRequestTimelineItem, TimelineReviewState};
use domain::workspace::protocol::workspace::{CheckStatus, ChecksStatus, Mergeable};
use serde_json::json;

fn context() -> ForgeContext {
    ForgeContext {
        kind: ForgeKind::Cnb,
        host: "cnb.cool".to_owned(),
        project_path: "group/team/project".to_owned(),
    }
}

fn pull() -> Value {
    json!({
        "number": "42",
        "state": "open",
        "title": "Change",
        "mergeable_state": "mergeable",
        "blocked_on": "unblocked",
        "is_wip": false,
        "is_merged": false,
        "is_force_merged": false,
        "ban": false,
        "base": {"ref": "refs/heads/main", "sha": "base", "repo": repository()},
        "head": {"ref": "refs/heads/feature", "sha": "abc123", "repo": repository()}
    })
}

fn repository() -> Value {
    json!({
        "id": "1",
        "path": "group/team/project",
        "web_url": "https://cnb.cool/group/team/project"
    })
}

fn statuses() -> Value {
    json!({
        "state": "success",
        "sha": "abc123",
        "statuses": [{
            "state": "success",
            "context": "cnb/pull_request/pipeline-1(verify)",
            "description": "success [7m 25s]",
            "target_url": "https://cnb.cool/group/team/project/-/build/logs/cnb-mnk-1#001"
        }]
    })
}

#[test]
fn status_projects_cnb_facts_and_its_merge_capability_inputs() {
    let result = status::parse(&pull(), &statuses(), &context()).unwrap();
    assert_eq!(result.forge, "cnb");
    assert_eq!(result.number, Some(42));
    assert_eq!(result.url, "https://cnb.cool/group/team/project/-/pulls/42");
    assert_eq!(result.base_ref_name, "main");
    assert_eq!(result.head_ref_name, "feature");
    assert_eq!(result.head_sha.as_deref(), Some("abc123"));
    assert_eq!(result.mergeable, Mergeable::Mergeable);
    assert_eq!(result.checks_status, ChecksStatus::Success);
    assert_eq!(result.checks[0].status, CheckStatus::Success);
    assert_eq!(result.repo_owner.as_deref(), Some("group/team"));
    assert_eq!(result.repo_name.as_deref(), Some("project"));
    let facts = result.forge_specific.unwrap();
    assert_eq!(facts["forge"], "cnb");
    assert_eq!(facts["mergeableState"], "mergeable");
    assert_eq!(facts["blockedOn"], "unblocked");
    assert_eq!(facts["checksState"], "success");
    assert_eq!(facts["buildSn"], "cnb-mnk-1");
}

#[test]
fn conflicting_draft_and_merged_requests_keep_their_own_facts() {
    let mut value = pull();
    value["mergeable_state"] = json!("conflict");
    value["is_wip"] = json!(true);
    let result = status::parse(&value, &json!({}), &context()).unwrap();
    assert_eq!(result.mergeable, Mergeable::Conflicting);
    assert!(result.is_draft);
    assert_eq!(result.checks_status, ChecksStatus::None);
    assert!(result.checks.is_empty());
    let mut merged = pull();
    merged["state"] = json!("merged");
    merged["is_merged"] = json!(true);
    merged["mergeable_state"] = json!("merged");
    let result = status::parse(&merged, &statuses(), &context()).unwrap();
    assert!(result.is_merged);
    assert_eq!(result.mergeable, Mergeable::Unknown);
}

#[test]
fn statuses_become_checks_and_a_build_serial() {
    let checks = pipeline::checks(&statuses());
    assert_eq!(checks.len(), 1);
    assert_eq!(checks[0].name, "cnb/pull_request/pipeline-1(verify)");
    assert_eq!(checks[0].status, CheckStatus::Success);
    assert!(checks[0].check_run_id.is_none());
    assert_eq!(
        pipeline::build(&statuses()).map(|(serial, _)| serial),
        Some("cnb-mnk-1".to_owned())
    );
    for (state, expected) in [
        ("failure", ChecksStatus::Failure),
        ("error", ChecksStatus::Failure),
        ("pending", ChecksStatus::Pending),
        ("canceled", ChecksStatus::None),
    ] {
        let mut value = statuses();
        value["state"] = json!(state);
        assert_eq!(pipeline::checks_status(&value), expected, "{state}");
    }
}

#[test]
fn search_filters_merge_requests_by_keyword_and_builds_web_urls() {
    let item = json!({
        "number": "7",
        "state": "open",
        "title": "Fix the parser",
        "body": "details",
        "updated_at": "2026-12-09T03:57:11Z",
        "labels": [{"name": "bug"}, "ready"],
        "author": {"username": "dev"},
        "base": {"ref": "refs/heads/main"},
        "head": {"ref": "refs/heads/fix"}
    });
    assert!(matches_query(&item, "parser"));
    assert!(matches_query(&item, "DETAILS"));
    assert!(matches_query(&item, "#7"));
    assert!(!matches_query(&item, "missing"));
    let projected = search_item(&item, ForgeSearchKind::ChangeRequest, &context()).unwrap();
    assert_eq!(projected.number, 7);
    assert_eq!(projected.forge.as_deref(), Some("cnb"));
    assert_eq!(
        projected.url,
        "https://cnb.cool/group/team/project/-/pulls/7"
    );
    assert_eq!(projected.labels, ["bug", "ready"]);
    assert_eq!(projected.author.as_deref(), Some("dev"));
    assert_eq!(projected.base_ref_name.as_deref(), Some("main"));
    assert_eq!(projected.head_ref_name.as_deref(), Some("fix"));
    assert!(projected.diff_stat.is_none());
    let issue = json!({"number": 3, "state": "open", "title": "Bug"});
    let projected = search_item(&issue, ForgeSearchKind::Issue, &context()).unwrap();
    assert_eq!(
        projected.url,
        "https://cnb.cool/group/team/project/-/issues/3"
    );
}

#[test]
fn a_merge_request_is_accepted_only_from_the_context_host() {
    assert!(on_host(&context(), &pull()).is_ok());
    let mut elsewhere = pull();
    elsewhere["base"]["repo"]["web_url"] = json!("https://cnb.company.test/group/team/project");
    let error = on_host(&context(), &elsewhere).unwrap_err();
    assert_eq!(error.kind, ForgeFailureKind::Unauthenticated);
    assert!(
        error.message.contains("cnb login --host cnb.cool"),
        "{error}"
    );
    assert!(on_host(&context(), &json!({"number": "42"})).is_err());
    for (url, host) in [
        ("https://api.cnb.cool", Some("cnb.cool")),
        (
            "https://CNB.Company.Test/group/project",
            Some("cnb.company.test"),
        ),
        (" http://api.forge.test:8080/v1 ", Some("forge.test:8080")),
        ("cnb.cool", None),
        ("https:///path", None),
    ] {
        assert_eq!(host_of(url).as_deref(), host, "{url}");
    }
}

#[test]
fn a_failed_request_is_classified_by_its_envelope_status() {
    let unauthorized = envelope(
        &json!({"status": 401, "data": {"errcode": 16, "errmsg": "not logged in"}}).to_string(),
    )
    .unwrap_err();
    assert_eq!(unauthorized.kind, ForgeFailureKind::Unauthenticated);
    assert_eq!(unauthorized.forge.as_deref(), Some("cnb"));
    let missing =
        envelope(&json!({"status": 404, "data": {"errmsg": "Resource not found."}}).to_string())
            .unwrap_err();
    assert!(missing.is_not_found());
    let forbidden = envelope(&json!({"status": 403, "data": {}}).to_string()).unwrap_err();
    assert_eq!(forbidden.kind, ForgeFailureKind::Forbidden);
    assert!(envelope("not json").is_err());
    let page =
        envelope(&json!({"status": 200, "data": [1], "total": 4, "totalPages": 2}).to_string())
            .unwrap();
    assert_eq!(page.total, Some(4));
    assert_eq!(page.pages, Some(2));
}

#[test]
fn timeline_entries_keep_review_state_and_inline_locations() {
    let review = json!({"id": "9", "state": "approved", "body": "", "author": {"username": "dev"}});
    assert!(matches!(
        review_state(&review),
        Some(TimelineReviewState::Approved)
    ));
    let requested = json!({"id": "9", "state": "changes_requested"});
    assert!(matches!(
        review_state(&requested),
        Some(TimelineReviewState::ChangesRequested)
    ));
    assert!(review_state(&json!({"state": "pending"})).is_none());
    assert!(review_state(&json!({"state": "dismissed"})).is_none());
    let commented = json!({"state": "unknown", "body": "looks fine"});
    assert!(matches!(
        review_state(&commented),
        Some(TimelineReviewState::Commented)
    ));
    let inline = json!({
        "id": "11",
        "body": "inline",
        "author": {"username": "dev"},
        "created_at": "2026-12-09T03:57:11Z",
        "path": "src/lib.rs",
        "start_line": 3,
        "end_line": 5
    });
    let item = entry(
        &inline,
        "https://cnb.cool/group/team/project/-/pulls/42",
        Some("9".to_owned()),
        Some(&review),
    );
    let PullRequestTimelineItem::Comment {
        location: Some(location),
        review_id,
        ..
    } = item
    else {
        panic!("expected an inline comment");
    };
    assert_eq!(location.path, "src/lib.rs");
    assert_eq!(location.line, Some(5));
    assert_eq!(location.start_line, Some(3));
    assert_eq!(location.thread_id.as_deref(), Some("9"));
    assert_eq!(review_id.as_deref(), Some("9"));
}

#[test]
fn numeric_ids_are_stable_and_fit_a_json_number() {
    let first = numeric_id("cnb-mnk-1k9cf5538");
    assert_eq!(first, numeric_id("cnb-mnk-1k9cf5538"));
    assert_ne!(first, numeric_id("cnb-mnk-1k9cf5539"));
    assert!(u32::try_from(first).is_ok());
}

#[cfg(unix)]
mod commands;
