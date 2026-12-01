//! `agent_list` levels around the caller Agent: its Workspace, its project and the whole Host.

use super::*;

/// Return the ids `agent_list` with `arguments` lists for `caller`.
async fn listed(scoped: &Scoped, caller: Option<&str>, arguments: Value) -> BTreeSet<String> {
    let response = scoped.call(TOKEN, caller, "agent_list", arguments).await;
    structured(&response)["agents"]
        .as_array()
        .unwrap_or_else(|| panic!("{response}"))
        .iter()
        .map(|agent| agent["id"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn agent_list_defaults_to_the_caller_workspace_and_widens_by_level() {
    let scoped = Scoped::start().await;
    let caller = scoped.agent(json!({})).await;
    let sibling = scoped.agent(json!({})).await;
    let created = scoped
        .call(
            TOKEN,
            None,
            "workspace_create",
            json!({"isolation":"worktree","path":scoped.cwd}),
        )
        .await;
    let worktree = &structured(&created)["workspace"];
    let same_project = scoped
        .agent_in(
            worktree["id"].as_str().unwrap(),
            std::path::Path::new(worktree["workspaceDirectory"].as_str().unwrap()),
            json!({}),
            None,
        )
        .await;
    let other_project = scoped
        .agent_in(&scoped.other, &scoped.other_cwd, json!({}), None)
        .await;
    let ids = |agents: &[&String]| agents.iter().map(|id| (*id).clone()).collect();
    let workspace: BTreeSet<String> = ids(&[&caller, &sibling]);
    let project: BTreeSet<String> = ids(&[&caller, &sibling, &same_project]);
    let host: BTreeSet<String> = ids(&[&caller, &sibling, &same_project, &other_project]);

    assert_eq!(listed(&scoped, Some(&caller), json!({})).await, workspace);
    assert_eq!(
        listed(&scoped, Some(&caller), json!({"level":"workspace"})).await,
        workspace
    );
    assert_eq!(
        listed(&scoped, Some(&caller), json!({"level":"project"})).await,
        project
    );
    assert_eq!(
        listed(&scoped, Some(&caller), json!({"level":"host"})).await,
        host
    );
    assert_eq!(listed(&scoped, None, json!({})).await, host);
    for level in ["workspace", "project"] {
        let response = scoped
            .call(TOKEN, None, "agent_list", json!({"level":level}))
            .await;
        assert_eq!(response["result"]["isError"], true, "{response}");
        assert_eq!(
            response["result"]["content"][0]["text"],
            model::ErrorCode::InvalidMessage.message()
        );
    }
    scoped.stop().await;
}
