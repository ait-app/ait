use serde::de::DeserializeOwned;
use serde_json::Value;

use super::*;

const CANONICAL_NULL_FIELDS: &[&str] = &[
    "projectCustomName",
    "projectCustomIconRevision",
    "workspaceName",
    "currentBranch",
    "remoteUrl",
    "isDirty",
    "aheadBehind",
    "aheadOfOrigin",
    "behindOfOrigin",
    "reviewDecision",
    "pullRequest",
    "error",
    "refreshedAt",
    "title",
    "pinnedAt",
    "diffStat",
    "gitRuntime",
    "githubRuntime",
];

const RETIRED_PROXY_FIELDS: &[&str] = &["proxyUrl", "localProxyUrl", "publicProxyUrl"];

fn omit_retired_proxy_fields(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            fields.retain(|name, _| !RETIRED_PROXY_FIELDS.contains(&name.as_str()));
            for value in fields.values_mut() {
                omit_retired_proxy_fields(value);
            }
        }
        Value::Array(values) => {
            for value in values {
                omit_retired_proxy_fields(value);
            }
        }
        _ => {}
    }
}

fn parse<T: DeserializeOwned + Serialize>(input: &Value) -> serde_json::Result<Value> {
    serde_json::from_value::<T>(input.clone()).and_then(serde_json::to_value)
}

fn omit_added_nulls(output: &mut Value, source_output: &Value) {
    match (output, source_output) {
        (Value::Object(output), Value::Object(source_output)) => {
            output.retain(|field, value| {
                if !source_output.contains_key(field) && value.is_null() {
                    assert!(CANONICAL_NULL_FIELDS.contains(&field.as_str()), "{field}");
                    false
                } else {
                    true
                }
            });
            for (field, value) in output {
                if let Some(source_value) = source_output.get(field) {
                    omit_added_nulls(value, source_value);
                }
            }
        }
        (Value::Array(output), Value::Array(source_output)) => {
            for (value, source_value) in output.iter_mut().zip(source_output) {
                omit_added_nulls(value, source_value);
            }
        }
        _ => {}
    }
}

/// The upstream fixture embeds an old checkout in placement and workspace examples.
/// Supply explicit roots for those examples so they still exercise their other fields.
fn current_fixture(case: &Value) -> Value {
    let mut input = case["input"].clone();
    for path in ["/checkout", "/project/checkout"] {
        if let Some(Value::Object(checkout)) = input.pointer_mut(path) {
            checkout
                .entry("worktreeRoot")
                .or_insert_with(|| Value::from("/repo/sub"));
            checkout.entry("mainRepoRoot").or_insert(Value::Null);
        }
    }
    if case["schema"] == "WorkspaceDescriptorPayload"
        && case["name"] != "missing_workspaceDirectory"
        && input.get("workspaceDirectory").is_none()
    {
        input["workspaceDirectory"] = input["projectRootPath"].clone();
    }
    input
}

/// Identify the cases where 0.4 deliberately rejects a formerly valid payload.
fn retired_shape(schema: &str, input: &Value) -> bool {
    match schema {
        "ProjectCheckoutLitePayload" => {
            input.get("worktreeRoot").is_none() || input.get("mainRepoRoot").is_none()
        }
        "WorkspaceDescriptorPayload" => {
            input.get("workspaceDirectory").is_none()
                || input["projectKind"] == "directory"
                || input["workspaceKind"] == "checkout"
        }
        _ => false,
    }
}

#[test]
fn retained_workspace_wire_shapes_match_pinned_paseo_zod() {
    let source = include_str!("../../../../tests/fixtures/paseo-workspace.json")
        .replace("\"isPaseoOwnedWorktree\"", "\"isManagedWorktree\"");
    let fixtures: Value = serde_json::from_str(&source).unwrap();
    for case in fixtures["cases"].as_array().unwrap() {
        // Keep the pinned upstream evidence unchanged; its retired field validation
        // cases no longer describe Ait's script protocol.
        if case["schema"] == "WorkspaceScriptPayload"
            && case["name"]
                .as_str()
                .expect("fixture case name")
                .rsplit('_')
                .next()
                .is_some_and(|field| RETIRED_PROXY_FIELDS.contains(&field))
        {
            continue;
        }
        let schema = case["schema"].as_str().unwrap();
        let input = current_fixture(case);
        let result = match schema {
            "ProjectCheckoutLitePayload" => parse::<ProjectCheckoutLitePayload>(&input),
            "ProjectPlacementPayload" => parse::<ProjectPlacementPayload>(&input),
            "WorkspaceScriptPayload" => parse::<WorkspaceScriptPayload>(&input),
            "WorkspaceDescriptorPayload" => parse::<WorkspaceDescriptorPayload>(&input),
            "WorkspaceProjectDescriptorPayload" => {
                parse::<WorkspaceProjectDescriptorPayload>(&input)
            }
            "WorkspaceGitHubRuntimePayload" => parse::<WorkspaceGitHubRuntimePayload>(&input),
            schema => panic!("unexpected fixture schema {schema}"),
        };
        assert_eq!(
            result.is_ok(),
            case["valid"].as_bool().unwrap() && !retired_shape(schema, &input),
            "{} {}: {result:?}",
            case["schema"],
            case["name"]
        );
        if let Ok(mut output) = result {
            if case["schema"] == "ProjectPlacementPayload"
                && case["name"] == "missing_workspaceName"
            {
                assert!(output["workspaceName"].is_null());
            }
            let mut expected = case["output"].clone();
            omit_retired_proxy_fields(&mut expected);
            omit_added_nulls(&mut output, &expected);
            assert_eq!(output, expected, "{} {}", case["schema"], case["name"]);
        }
    }
}

#[test]
fn script_payload_does_not_expose_retired_proxy_fields() {
    let output = parse::<WorkspaceScriptPayload>(&serde_json::json!({
        "scriptName": "web",
        "type": "service",
        "hostname": "web",
        "port": 3000,
        "lifecycle": "running",
        "health": null,
        "proxyUrl": "retired",
        "localProxyUrl": "retired",
        "publicProxyUrl": "retired"
    }))
    .expect("current script payload");

    assert_eq!(output["port"], 3000);
    for field in RETIRED_PROXY_FIELDS {
        assert!(output.get(field).is_none(), "retired field {field}");
    }
}

#[test]
fn checkout_uses_explicit_roots_and_only_the_managed_worktree_flag() {
    let mut checkout = serde_json::json!({
        "cwd":"/managed/w/web", "isGit":true, "currentBranch":"feature", "remoteUrl":null,
        "worktreeRoot":"/managed/w", "mainRepoRoot":"/repo", "isManagedWorktree":true
    });
    assert_eq!(
        parse::<ProjectCheckoutLitePayload>(&checkout).unwrap(),
        checkout
    );
    checkout
        .as_object_mut()
        .unwrap()
        .remove("isManagedWorktree");
    checkout["isPaseoOwnedWorktree"] = Value::Bool(true);
    assert!(parse::<ProjectCheckoutLitePayload>(&checkout).is_err());
}

#[test]
fn descriptors_only_accept_current_kinds_and_an_explicit_workspace_directory() {
    let mut input = serde_json::json!({
        "id":"w", "projectId":"p", "projectDisplayName":"project", "projectRootPath":"/repo",
        "workspaceDirectory":"/repo/sub", "name":"workspace", "status":"done", "activityAt":null,
        "projectKind":"non_git","workspaceKind":"directory", "gitRuntime":{"isManagedWorktree":false}
    });
    let output = parse::<WorkspaceDescriptorPayload>(&input).unwrap();
    assert_eq!(output["workspaceDirectory"], "/repo/sub");
    assert_eq!(output["gitRuntime"]["isManagedWorktree"], false);
    assert!(output["gitRuntime"].get("isPaseoOwnedWorktree").is_none());
    input["projectKind"] = Value::from("directory");
    assert!(parse::<WorkspaceDescriptorPayload>(&input).is_err());
    input["projectKind"] = Value::from("git");
    input["workspaceKind"] = Value::from("checkout");
    assert!(parse::<WorkspaceDescriptorPayload>(&input).is_err());
    input["workspaceKind"] = Value::from("local_checkout");
    assert!(parse::<WorkspaceDescriptorPayload>(&input).is_ok());
    input.as_object_mut().unwrap().remove("workspaceDirectory");
    assert!(parse::<WorkspaceDescriptorPayload>(&input).is_err());
}
