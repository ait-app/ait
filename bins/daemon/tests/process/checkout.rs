use std::path::Path;
use std::process::Command;

use filesystem::git::rpc::METHODS as CHECKOUT_METHODS;
use serde_json::{Value, json};

use super::transport::{Socket, connect, method_names, receive, request};
use super::{ready, start, terminate};

#[tokio::test]
async fn large_diff_file_keeps_connection_and_subscription_usable() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repository");
    create_clean_repository(&repository);
    std::fs::write(repository.join("tracked.txt"), "a\n".repeat(150_000)).unwrap();
    let raw = Command::new("git")
        .args(["diff", "HEAD"])
        .current_dir(&repository)
        .output()
        .unwrap();
    assert!(raw.status.success());
    assert!(raw.stdout.len() < 4 * 1024 * 1024);

    let log = root.path().join("server.log");
    let mut process = start(&root.path().join("state"), &log);
    let address = ready(&mut process, &log).await;
    let mut client = connect(&address, &method_names(CHECKOUT_METHODS)).await;
    let diff = request(
        &mut client,
        "checkout.diff.get.request",
        json!({"cwd":repository,"compare":{"mode":"uncommitted"}}),
    )
    .await;
    assert_eq!(diff["result"]["files"][0]["status"], "too_large");
    assert_eq!(diff["result"]["files"][0]["hunks"], json!([]));
    assert_eq!(diff["result"]["files"][0]["additions"], 150_000);

    run(&repository, &["add", "tracked.txt"]);
    run(&repository, &["commit", "--quiet", "-m", "large diff"]);
    let sha = Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(&repository)
        .output()
        .unwrap();
    assert!(sha.status.success());
    let sha = String::from_utf8(sha.stdout).unwrap();
    let commit = request(
        &mut client,
        "checkout.commits.file_diff.request",
        json!({"cwd":repository,"sha":sha.trim(),"path":"tracked.txt"}),
    )
    .await;
    assert_eq!(commit["result"]["file"]["status"], "too_large");
    assert_eq!(commit["result"]["file"]["hunks"], json!([]));
    std::fs::write(repository.join("tracked.txt"), "small\n").unwrap();
    let initial = request(
        &mut client,
        "checkout.diff.subscribe.request",
        json!({"subscriptionId":"large-live","cwd":repository,"compare":{"mode":"uncommitted"}}),
    )
    .await;
    assert_eq!(initial["result"]["files"][0]["status"], "too_large");

    run(&repository, &["reset", "--quiet", "HEAD~1"]);
    let recovered = receive(&mut client).await;
    assert_eq!(recovered["method"], "checkout.diff.update");
    assert_eq!(recovered["params"]["subscriptionId"], "large-live");
    assert!(
        recovered["params"]["files"][0]["hunks"][0]["lines"]
            .as_array()
            .unwrap()
            .iter()
            .any(|line| line["type"] == "add" && line["content"] == "small")
    );
    let status = request(
        &mut client,
        "checkout.status.get.request",
        json!({"cwd":repository}),
    )
    .await;
    assert_eq!(status["result"]["isGit"], true);
    drop(client);
    terminate(&mut process).await;
}

#[tokio::test]
async fn large_diff_snapshot_limits_stay_inline_and_recover() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repository");
    create_clean_repository(&repository);
    std::fs::write(repository.join("first.txt"), "a\n".repeat(20_000)).unwrap();
    std::fs::write(repository.join("second.txt"), "b\n".repeat(20_001)).unwrap();
    let log = root.path().join("server.log");
    let mut process = start(&root.path().join("state"), &log);
    let address = ready(&mut process, &log).await;
    let mut client = connect(&address, &method_names(CHECKOUT_METHODS)).await;
    let initial = request(
        &mut client,
        "checkout.diff.subscribe.request",
        json!({"subscriptionId":"large-live","cwd":repository,"compare":{"mode":"uncommitted"}}),
    )
    .await;
    // Together the files exceed the response budget: the larger one collapses to its counts.
    assert!(initial["result"].get("diffTooLarge").is_none());
    assert!(initial["result"]["error"].is_null());
    assert_eq!(initial["result"]["files"][0]["path"], "first.txt");
    assert!(initial["result"]["files"][0].get("status").is_none());
    assert_eq!(initial["result"]["files"][1]["path"], "second.txt");
    assert_eq!(initial["result"]["files"][1]["status"], "too_large");
    assert_eq!(initial["result"]["files"][1]["additions"], 20_001);

    std::fs::remove_file(repository.join("second.txt")).unwrap();
    std::fs::write(repository.join("first.txt"), "small\n").unwrap();
    // Each poll publishes the checkout as it found it, so a poll between the two edits, or
    // during a long write, delivers an intermediate snapshot first.
    let recovered = update_until(&mut client, |params| {
        params["files"]
            .as_array()
            .is_some_and(|files| files.len() == 1)
            && params["files"][0]["hunks"][0]["lines"]
                .as_array()
                .is_some_and(|lines| {
                    lines
                        .iter()
                        .any(|line| line["type"] == "add" && line["content"] == "small")
                })
    })
    .await;
    assert!(recovered.get("diffTooLarge").is_none());

    std::fs::write(repository.join("first.txt"), "a\n".repeat(1_500_000)).unwrap();
    let oversized = update_until(&mut client, |params| params.get("diffTooLarge").is_some()).await;
    assert_eq!(oversized["diffTooLarge"], true);
    assert_eq!(oversized["files"], json!([]));
    let status = request(
        &mut client,
        "checkout.status.get.request",
        json!({"cwd":repository}),
    )
    .await;
    assert_eq!(status["result"]["isGit"], true);
    drop(client);
    terminate(&mut process).await;
}

#[tokio::test]
async fn binary_serves_checkout_reads_and_connection_owned_diff_updates() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repository");
    create_repository(&repository);
    let state = root.path().join("server");
    let log = root.path().join("server.log");
    let mut process = start(&state, &log);
    let address = ready(&mut process, &log).await;
    let mut client = connect(&address, &method_names(CHECKOUT_METHODS)).await;

    let status = request(
        &mut client,
        "checkout.status.get.request",
        json!({"cwd":repository}),
    )
    .await;
    assert_eq!(status["result"]["isGit"], true, "{status}");
    assert_eq!(status["result"]["currentBranch"], "feature");
    assert_eq!(status["result"]["baseRef"], "main");
    assert_eq!(status["result"]["isDirty"], true);

    let diff = request(
        &mut client,
        "checkout.diff.get.request",
        json!({"cwd":repository,"compare":{"mode":"uncommitted"}}),
    )
    .await;
    assert_eq!(
        diff["result"]["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|file| file["path"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["new.txt", "tracked.txt"]
    );

    let commits = request(
        &mut client,
        "checkout.commits.list.request",
        json!({"cwd":repository}),
    )
    .await;
    assert_eq!(commits["result"]["baseRef"], "main", "{commits}");
    assert_eq!(commits["result"]["commits"][0]["subject"], "feature");
    assert_eq!(commits["result"]["commits"][0]["isOnBase"], false);
    let sha = commits["result"]["commits"][0]["sha"]
        .as_str()
        .unwrap()
        .to_owned();
    let file_diff = request(
        &mut client,
        "checkout.commits.file_diff.request",
        json!({"cwd":repository,"sha":sha,"path":"tracked.txt"}),
    )
    .await;
    assert_eq!(file_diff["result"]["file"]["path"], "tracked.txt");
    assert_eq!(file_diff["result"]["file"]["additions"], 1);
    assert_eq!(file_diff["result"]["file"]["deletions"], 1);

    let subscription = request(
        &mut client,
        "checkout.diff.subscribe.request",
        json!({
            "subscriptionId":"diff-live",
            "cwd":repository,
            "compare":{"mode":"uncommitted"}
        }),
    )
    .await;
    assert_eq!(subscription["result"]["subscriptionId"], "diff-live");
    let replacement = request(
        &mut client,
        "checkout.diff.subscribe.request",
        json!({
            "subscriptionId":"diff-live",
            "cwd":repository,
            "compare":{"mode":"uncommitted"}
        }),
    )
    .await;
    assert_eq!(replacement["result"]["subscriptionId"], "diff-live");
    std::fs::write(repository.join("new.txt"), "new\nchanged\n").unwrap();
    let update = receive(&mut client).await;
    assert_eq!(update["type"], "event", "{update}");
    assert_eq!(update["method"], "checkout.diff.update");
    assert_eq!(update["params"]["subscriptionId"], "diff-live");
    assert_eq!(update["params"]["files"][0]["additions"], 2);

    let unsubscribed = request(
        &mut client,
        "checkout.diff.unsubscribe.request",
        json!({"subscriptionId":"diff-live"}),
    )
    .await;
    assert_eq!(unsubscribed["result"]["subscriptionId"], "diff-live");
    let refreshed = request(
        &mut client,
        "checkout.refresh.request",
        json!({"cwd":repository}),
    )
    .await;
    assert_eq!(refreshed["result"]["success"], true);

    terminate(&mut process).await;
}

#[tokio::test]
async fn binary_serves_checkout_branch_and_mutation_methods() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repository");
    create_clean_repository(&repository);
    let remote = root.path().join("remote.git");
    run(
        root.path(),
        &["init", "--bare", "-b", "main", remote.to_str().unwrap()],
    );
    run(
        &repository,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    run(&repository, &["push", "-u", "origin", "main"]);
    run(&repository, &["checkout", "-b", "feature"]);

    let state = root.path().join("server");
    let log = root.path().join("server.log");
    let mut process = start(&state, &log);
    let address = ready(&mut process, &log).await;
    let mut client = connect(&address, &method_names(CHECKOUT_METHODS)).await;

    assert_branch_methods(&mut client, &repository).await;
    assert_mutation_methods(&mut client, &repository).await;

    terminate(&mut process).await;
}

async fn assert_branch_methods(client: &mut Socket, repository: &Path) {
    let validation = request(
        client,
        "checkout.branch.validate.request",
        json!({"cwd":repository,"branchName":"main"}),
    )
    .await;
    assert_eq!(validation["result"]["exists"], true, "{validation}");
    let suggestions = request(
        client,
        "checkout.branch.suggestions.request",
        json!({"cwd":repository,"query":"ma","limit":10}),
    )
    .await;
    assert_eq!(suggestions["result"]["branches"], json!(["main"]));
    let switched = request(
        client,
        "checkout.branch.switch.request",
        json!({"cwd":repository,"branch":"main"}),
    )
    .await;
    assert_eq!(switched["result"]["source"], "local", "{switched}");
    let switched = request(
        client,
        "checkout.branch.switch.request",
        json!({"cwd":repository,"branch":"feature"}),
    )
    .await;
    assert_eq!(switched["result"]["success"], true, "{switched}");
    let renamed = request(
        client,
        "checkout.rename_branch.request",
        json!({"cwd":repository,"branch":"renamed"}),
    )
    .await;
    assert_eq!(renamed["result"]["currentBranch"], "renamed", "{renamed}");
}

async fn assert_mutation_methods(client: &mut Socket, repository: &Path) {
    std::fs::write(repository.join("committed.txt"), "committed\n").unwrap();
    let committed = request(
        client,
        "checkout.commit.request",
        json!({"cwd":repository,"message":"server mutation"}),
    )
    .await;
    assert_eq!(committed["result"]["success"], true, "{committed}");
    std::fs::write(repository.join("stash.txt"), "stash\n").unwrap();
    let saved = request(
        client,
        "checkout.stash.save.request",
        json!({"cwd":repository,"branch":"renamed"}),
    )
    .await;
    assert_eq!(saved["result"]["success"], true, "{saved}");
    let stashes = request(
        client,
        "checkout.stash.list.request",
        json!({"cwd":repository}),
    )
    .await;
    assert_eq!(stashes["result"]["entries"][0]["branch"], "renamed");
    let popped = request(
        client,
        "checkout.stash.pop.request",
        json!({"cwd":repository,"stashIndex":0}),
    )
    .await;
    assert_eq!(popped["result"]["success"], true, "{popped}");
    let discarded = request(
        client,
        "checkout.discard_changes.request",
        json!({"cwd":repository,"paths":["stash.txt"]}),
    )
    .await;
    assert_eq!(discarded["result"]["success"], true, "{discarded}");
    assert!(!repository.join("stash.txt").exists());
    let from_base = request(
        client,
        "checkout.merge_from_base.request",
        json!({"cwd":repository,"baseRef":"main"}),
    )
    .await;
    assert_eq!(from_base["result"]["success"], true, "{from_base}");
    let to_base = request(
        client,
        "checkout.merge.request",
        json!({"cwd":repository,"baseRef":"main","strategy":"merge"}),
    )
    .await;
    assert_eq!(to_base["result"]["success"], true, "{to_base}");
    let pushed = request(client, "checkout.push.request", json!({"cwd":repository})).await;
    assert_eq!(pushed["result"]["success"], true, "{pushed}");
    let pulled = request(client, "checkout.pull.request", json!({"cwd":repository})).await;
    assert_eq!(pulled["result"]["success"], true, "{pulled}");
}

fn create_repository(repository: &Path) {
    std::fs::create_dir_all(repository).unwrap();
    run(repository, &["init", "--quiet", "--initial-branch=main"]);
    run(repository, &["config", "user.name", "Server Test"]);
    run(
        repository,
        &["config", "user.email", "server@example.invalid"],
    );
    std::fs::write(repository.join("tracked.txt"), "base\n").unwrap();
    run(repository, &["add", "tracked.txt"]);
    run(repository, &["commit", "--quiet", "-m", "base"]);
    run(repository, &["checkout", "--quiet", "-b", "feature"]);
    std::fs::write(repository.join("tracked.txt"), "feature\n").unwrap();
    run(repository, &["add", "tracked.txt"]);
    run(repository, &["commit", "--quiet", "-m", "feature"]);
    std::fs::write(repository.join("tracked.txt"), "feature\nworking\n").unwrap();
    std::fs::write(repository.join("new.txt"), "new\n").unwrap();
}

/// Parameters of the first `checkout.diff.update` that satisfies `done`, skipping snapshots
/// of intermediate checkout states. Each wait is bounded by [`receive`].
async fn update_until(client: &mut Socket, done: impl Fn(&Value) -> bool) -> Value {
    loop {
        let message = receive(client).await;
        assert_eq!(message["method"], "checkout.diff.update", "{message}");
        if done(&message["params"]) {
            return message["params"].clone();
        }
    }
}

fn create_clean_repository(repository: &Path) {
    std::fs::create_dir_all(repository).unwrap();
    run(repository, &["init", "--quiet", "--initial-branch=main"]);
    run(repository, &["config", "user.name", "Server Test"]);
    run(
        repository,
        &["config", "user.email", "server@example.invalid"],
    );
    std::fs::write(repository.join("tracked.txt"), "base\n").unwrap();
    run(repository, &["add", "tracked.txt"]);
    run(repository, &["commit", "--quiet", "-m", "base"]);
}

fn run(repository: &Path, arguments: &[&str]) {
    let output = Command::new("git")
        .args(arguments)
        .current_dir(repository)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {:?}: {}",
        arguments,
        String::from_utf8_lossy(&output.stderr)
    );
}
