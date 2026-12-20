use serde_json::Value;

use super::*;

const METHODS: &[&str] = &[
    "workspace.create.request",
    "workspace.archive.request",
    "workspace.worktree.list.request",
    "workspace.worktree.archive.request",
    "project.add.request",
    "project.list.request",
];

const OBSERVER_METHODS: &[&str] = &["server.info", "session.events.set_subscription.request"];

async fn call(client: &mut Socket, method: &str, params: Value) -> Value {
    let mut reply = request(client, method, params).await;
    while reply["type"] == "event" {
        reply = receive(client).await;
    }
    reply
}

/// Create a repository named `name` whose untracked `ait.json` leaves a marker for each phase.
fn member_repository(root: &Path, name: &str) -> PathBuf {
    let repository = root.join(name);
    create_repository(&repository);
    let teardown = root.join(format!("{name}-teardown.txt"));
    let config = json!({"worktree":{
        "setup":["printf '%s' \"$AIT_BRANCH_NAME\" > setup.txt"],
        "teardown":format!("printf '%s' \"$AIT_BRANCH_NAME\" > '{}'", teardown.display()),
    }});
    std::fs::write(repository.join("ait.json"), config.to_string()).unwrap();
    repository
}

async fn add_project(client: &mut Socket, directory: &Path) -> Value {
    let added = call(client, "project.add.request", json!({"cwd":directory})).await;
    let project_id = added["result"]["project"]["projectId"].clone();
    assert!(project_id.is_string(), "{added}");
    project_id
}

/// Wait until the setup of `workspace_id` reports `completed` to the subscribed observer.
async fn setup_completed(observer: &mut Socket, workspace_id: &Value) -> Value {
    loop {
        let event = receive(observer).await;
        assert_eq!(event["method"], "workspace.setup.progress", "{event}");
        assert_eq!(event["params"]["workspaceId"], *workspace_id, "{event}");
        assert_ne!(event["params"]["status"], "failed", "{event}");
        if event["params"]["status"] == "completed" {
            return event;
        }
    }
}

#[tokio::test]
async fn binary_creates_and_archives_a_super_workspace_over_two_projects() {
    let root = tempfile::tempdir().unwrap();
    let alpha = member_repository(root.path(), "alpha");
    let beta = member_repository(root.path(), "beta");
    let state = root.path().join("server");
    let log = root.path().join("server.log");
    let mut process = start(&state, &log);
    let address = ready(&mut process, &log).await;
    let mut client = connect(&address, METHODS).await;
    let mut observer = connect(&address, OBSERVER_METHODS).await;
    let info = request(&mut observer, "server.info", Value::Null).await;
    assert!(
        info["result"]["features"]
            .as_array()
            .unwrap()
            .contains(&json!("workspace-super-v1")),
        "{info}"
    );
    let subscription = request(
        &mut observer,
        "session.events.set_subscription.request",
        json!({"events":["workspace.setup.progress"]}),
    )
    .await;
    assert_eq!(subscription["type"], "response", "{subscription}");
    let alpha_id = add_project(&mut client, &alpha).await;
    let beta_id = add_project(&mut client, &beta).await;

    let created = call(
        &mut client,
        "workspace.create.request",
        json!({"source":{
            "kind":"super_workspace",
            "projectIds":[alpha_id, beta_id],
            "worktreeSlug":"brave-otter"
        }}),
    )
    .await;
    assert_eq!(created["type"], "response", "{created}");
    assert!(created["result"]["error"].is_null(), "{created}");
    assert_eq!(created["result"]["creation"]["phase"], "completed");
    let workspace = &created["result"]["workspace"];
    assert_eq!(workspace["workspaceKind"], "directory", "{workspace}");
    assert_eq!(workspace["name"], "brave-otter", "{workspace}");
    let directory = PathBuf::from(workspace["workspaceDirectory"].as_str().unwrap());
    assert!(directory.ends_with("worktrees/brave-otter"), "{workspace}");
    assert_members(
        workspace,
        &directory,
        &[("alpha", &alpha_id), ("beta", &beta_id)],
    );
    assert_super_project_lists(&mut client, &workspace["projectId"]).await;

    let completed = setup_completed(&mut observer, &workspace["id"]).await;
    let commands = completed["params"]["detail"]["commands"]
        .as_array()
        .unwrap();
    assert_eq!(commands.len(), 2, "{completed}");
    for (command, name) in commands.iter().zip(["alpha", "beta"]) {
        assert_eq!(command["status"], "completed", "{completed}");
        assert_eq!(
            Path::new(command["cwd"].as_str().unwrap()),
            directory.join(name)
        );
        assert_eq!(
            std::fs::read_to_string(directory.join(name).join("setup.txt")).unwrap(),
            "brave-otter"
        );
    }

    assert_member_is_not_archived_alone(&mut client, &directory.join("alpha")).await;
    commit_work(&directory.join("alpha"));
    let archived = call(
        &mut client,
        "workspace.archive.request",
        json!({"workspaceId":workspace["id"]}),
    )
    .await;
    assert!(archived["result"]["archivedAt"].is_string(), "{archived}");
    assert!(!directory.exists());
    for (name, repository) in [("alpha", &alpha), ("beta", &beta)] {
        assert_eq!(
            std::fs::read_to_string(root.path().join(format!("{name}-teardown.txt"))).unwrap(),
            "brave-otter"
        );
        assert_eq!(registered_worktrees(repository), 1, "{name}");
    }
    // The archive kept the branch and the commit on it.
    run(&alpha, &["cat-file", "-e", "brave-otter:old-work.txt"]);
    assert_reused_name_starts_fresh(&mut client, &[alpha_id, beta_id]).await;
    terminate(&mut process).await;
}

/// Archiving kept each member's branch, so the same name moves on to a new directory whose
/// members all start on one new branch.
async fn assert_reused_name_starts_fresh(client: &mut Socket, project_ids: &[Value]) {
    let created = call(
        client,
        "workspace.create.request",
        json!({"source":{
            "kind":"super_workspace",
            "projectIds":project_ids,
            "worktreeSlug":"brave-otter"
        }}),
    )
    .await;
    let workspace = &created["result"]["workspace"];
    assert_eq!(workspace["name"], "brave-otter-1", "{created}");
    let directory = PathBuf::from(workspace["workspaceDirectory"].as_str().unwrap());
    assert!(directory.ends_with("worktrees/brave-otter-1"), "{created}");
    for member in workspace["superWorkspace"]["members"].as_array().unwrap() {
        assert_eq!(member["branch"], "brave-otter-1", "{created}");
        let checkout = PathBuf::from(member["worktreeRoot"].as_str().unwrap());
        assert_eq!(branch(&checkout), "brave-otter-1");
        assert!(checkout.starts_with(&directory), "{created}");
        // The commit made in the first workspace is on its branch, not under the new one.
        assert!(!checkout.join("old-work.txt").exists(), "{created}");
    }
}

/// Commit one file on the member branch checked out at `checkout`.
fn commit_work(checkout: &Path) {
    std::fs::write(checkout.join("old-work.txt"), "old\n").unwrap();
    run(checkout, &["add", "old-work.txt"]);
    run(
        checkout,
        &[
            "-c",
            "user.name=Server Test",
            "-c",
            "user.email=server@example.invalid",
            "commit",
            "--quiet",
            "-m",
            "old work",
        ],
    );
}

/// The descriptor names each member, and each member is a checkout on the shared branch.
fn assert_members(workspace: &Value, directory: &Path, expected: &[(&str, &Value)]) {
    let members = workspace["superWorkspace"]["members"].as_array().unwrap();
    assert_eq!(members.len(), expected.len(), "{workspace}");
    for (member, (name, project_id)) in members.iter().zip(expected) {
        assert_eq!(member["name"], *name, "{workspace}");
        assert_eq!(member["projectId"], **project_id, "{workspace}");
        assert_eq!(member["branch"], "brave-otter", "{workspace}");
        let checkout = directory.join(name);
        assert_eq!(
            Path::new(member["worktreeRoot"].as_str().unwrap()),
            checkout
        );
        assert_eq!(branch(&checkout), "brave-otter");
        assert_eq!(
            std::fs::read_to_string(checkout.join("README.md")).unwrap(),
            "baseline\n"
        );
    }
}

/// The workspace belongs to the one Project carrying the magic key, not to a member's Project.
async fn assert_super_project_lists(client: &mut Socket, project_id: &Value) {
    let listed = call(client, "project.list.request", json!({})).await;
    let projects = listed["result"]["projects"].as_array().unwrap();
    let keyed: Vec<&Value> = projects
        .iter()
        .filter(|project| project["projectKey"] == "ait-super-workspace")
        .collect();
    assert_eq!(keyed.len(), 1, "{listed}");
    assert_eq!(keyed[0]["projectId"], *project_id, "{listed}");
    assert_eq!(projects.len(), 3, "{listed}");
}

async fn assert_member_is_not_archived_alone(client: &mut Socket, member: &Path) {
    let rejected = call(
        client,
        "workspace.worktree.archive.request",
        json!({"worktreePath":member,"scope":"worktree"}),
    )
    .await;
    assert_eq!(rejected["result"]["success"], false, "{rejected}");
    assert!(member.join("README.md").exists());
}

/// Count the checkouts Git still records for `repository`, its own included.
fn registered_worktrees(repository: &Path) -> usize {
    let output = Command::new("git")
        .args(["worktree", "list", "--porcelain"])
        .current_dir(repository)
        .output()
        .unwrap();
    assert!(output.status.success());
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .filter(|line| line.starts_with("worktree "))
        .count()
}

#[tokio::test]
async fn binary_refuses_a_super_workspace_it_cannot_build() {
    let root = tempfile::tempdir().unwrap();
    let alpha = member_repository(root.path(), "alpha");
    let plain = root.path().join("plain");
    std::fs::create_dir(&plain).unwrap();
    let state = root.path().join("server");
    let log = root.path().join("server.log");
    let mut process = start(&state, &log);
    let address = ready(&mut process, &log).await;
    let mut client = connect(&address, METHODS).await;
    let alpha_id = add_project(&mut client, &alpha).await;
    let plain_id = add_project(&mut client, &plain).await;

    for (project_ids, code) in [
        (json!([alpha_id, "missing"]), "unknown_project"),
        (json!([alpha_id, plain_id]), "not_git_repository"),
        (json!([alpha_id, alpha_id]), "invalid_request"),
    ] {
        let failed = call(
            &mut client,
            "workspace.create.request",
            json!({"source":{
                "kind":"super_workspace",
                "projectIds":project_ids,
                "worktreeSlug":"brave-otter"
            }}),
        )
        .await;
        assert_eq!(failed["result"]["errorCode"], code, "{failed}");
        assert!(failed["result"]["workspace"].is_null(), "{failed}");
        assert_eq!(failed["result"]["creation"]["phase"], "failed", "{failed}");
    }
    assert!(!state.join("worktrees/brave-otter").exists());
    assert_eq!(registered_worktrees(&alpha), 1);
    let listed = call(&mut client, "project.list.request", json!({})).await;
    assert_eq!(
        listed["result"]["projects"].as_array().unwrap().len(),
        2,
        "{listed}"
    );
    terminate(&mut process).await;
}
