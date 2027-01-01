use super::{Shape, project};
use serde_json::json;

#[test]
fn gh_authors_and_nullable_auto_merge_fields_are_preserved() {
    let item = project(json!({
        "author":null,
        "autoMergeRequest":{
            "authorEmail":null, "commitBody":null, "commitHeadline":null,
            "enabledBy":{"id":"uid","login":"alice","name":null},
            "mergeMethod":"SQUASH"
        }
    }));
    assert_eq!(item["author"], json!({"is_bot":true,"login":"app/"}));
    assert_eq!(
        item["autoMergeRequest"],
        json!({
            "authorEmail":null, "commitBody":null, "commitHeadline":null,
            "enabledBy":{"id":"uid","login":"alice","name":"","is_bot":false},
            "mergeMethod":"SQUASH"
        })
    );
    let bot = project(json!({"author":{"__typename":"Bot","login":"robot"}}));
    assert_eq!(bot["author"], json!({"is_bot":true,"login":"app/robot"}));
}

#[test]
fn requested_teams_include_the_organization_and_ignore_deleted_reviews() {
    let item = project(json!({
        "reviewRequests":{"nodes":[
            {"requestedReviewer":{
                "__typename":"Team","organization":{"login":"org"},"slug":"core"
            }},
            {"requestedReviewer":{"__typename":"User","login":"ada"}},
            {"requestedReviewer":null}
        ]},
        "latestReviews":{"nodes":[null,{"author":null,"state":"APPROVED"}]}
    }));
    assert_eq!(
        item["reviewRequests"][0]["requestedReviewer"]["slug"],
        "org/core"
    );
    assert_eq!(
        item["reviewRequests"][1]["requestedReviewer"]["login"],
        "ada"
    );
    assert_eq!(item["latestReviews"].as_array().unwrap().len(), 1);
}

#[test]
fn searches_are_scoped_even_when_the_query_names_a_second_repository() {
    let shape = Shape::Search(5, "org/local".into());
    let local = json!({"number":1,"repository":{"nameWithOwner":"Org/Local"}});
    assert!(shape.includes(&local));
    assert!(!shape.includes(&json!({"number":1,"repository":{"nameWithOwner":"org/other"}})));
    assert!(!shape.includes(&json!({"number":1})));
    assert_eq!(project(local), json!({"number":1}));
}

#[test]
fn branch_lookup_prefers_open_pulls_from_the_checked_out_repository() {
    let mut data = json!({"defaultBranchRef":{"name":"main"},"page":{"nodes":[
        {"number":4,"headRefName":"fix","state":"OPEN",
         "headRepository":{"nameWithOwner":"other/proj"}},
        {"number":3,"headRefName":"fix","state":"CLOSED",
         "headRepository":{"nameWithOwner":"me/proj"}},
        {"number":2,"headRefName":"fix","state":"OPEN",
         "headRepository":{"nameWithOwner":"me/proj"}},
        {"number":1,"headRefName":"fix","state":"OPEN",
         "headRepository":{"nameWithOwner":"me/proj"}}
    ]}});
    let item = super::branch_item(&mut data, "me/proj", true).unwrap();
    assert_eq!(item, json!({"number":2,"headRefName":"fix","state":"OPEN"}));
    let mut main = json!({"defaultBranchRef":{"name":"main"},"page":{"nodes":[
        {"headRefName":"main","state":"MERGED",
         "headRepository":{"nameWithOwner":"me/proj"}}
    ]}});
    assert!(super::branch_item(&mut main.clone(), "me/proj", true).is_err());
    assert!(super::branch_item(&mut main, "me/proj", false).is_ok());
}

#[test]
fn list_keeps_check_identity_and_outcome_while_details_also_request_links_and_timing() {
    let list = super::selection("number,statusCheckRollup", true);
    let detail = super::selection("number,statusCheckRollup", false);
    for field in [
        "context state",
        "name checkSuite",
        "workflow{name}",
        "status conclusion",
    ] {
        assert!(list.contains(field));
        assert!(detail.contains(field));
    }
    for field in ["targetUrl", "detailsUrl", "startedAt", "completedAt"] {
        assert!(!list.contains(field));
        assert!(detail.contains(field));
    }
}
