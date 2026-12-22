use std::collections::BTreeMap;

use serde_json::Value;

use super::*;

const METHODS: &[&str] = &[
    "project.add.request",
    "workspace.create.request",
    "workspace.archive.request",
    "workspace.storage.get.request",
    "workspace.storage.scan.request",
];

async fn call(client: &mut Socket, method: &str, params: Value) -> Value {
    let mut reply = request(client, method, params).await;
    while reply["type"] == "event" {
        reply = receive(client).await;
    }
    assert_eq!(reply["type"], "response", "{reply}");
    reply["result"].take()
}

/// Create a Workspace from `source`, returning its identity and directory.
async fn create(client: &mut Socket, source: Value) -> (String, PathBuf) {
    let created = call(client, "workspace.create.request", json!({"source":source})).await;
    let workspace = &created["workspace"];
    (
        workspace["id"].as_str().expect("a Workspace").to_owned(),
        PathBuf::from(workspace["workspaceDirectory"].as_str().unwrap()),
    )
}

/// Run a scan to its end and return its entries by Workspace.
async fn scan(client: &mut Socket) -> BTreeMap<String, Value> {
    let mut scan = call(client, "workspace.storage.scan.request", json!({})).await;
    assert!(scan["startedAt"].is_string(), "{scan}");
    while scan["state"] == "scanning" {
        scan = call(client, "workspace.storage.get.request", json!({})).await;
    }
    assert_eq!(scan["state"], "complete");
    assert!(scan["completedAt"].is_string(), "{scan}");
    let entries = scan["entries"].as_array().unwrap();
    entries
        .iter()
        .map(|entry| {
            (
                entry["workspaceId"].as_str().unwrap().to_owned(),
                entry.clone(),
            )
        })
        .collect()
}

async fn archive(client: &mut Socket, id: &str) {
    let archived = call(
        client,
        "workspace.archive.request",
        json!({"workspaceId":id}),
    )
    .await;
    assert!(archived["archivedAt"].is_string(), "{archived}");
}

#[tokio::test]
async fn binary_measures_workspaces_and_tells_which_directories_archiving_deletes() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repository");
    create_repository(&repository);
    let log = root.path().join("server.log");
    let mut process = start(&root.path().join("server"), &log);
    let address = ready(&mut process, &log).await;
    let mut client = connect(&address, METHODS).await;
    let idle = call(&mut client, "workspace.storage.get.request", json!({})).await;
    assert_eq!(
        idle,
        json!({"state":"idle","startedAt":null,"completedAt":null,"entries":[]})
    );
    let added = call(
        &mut client,
        "project.add.request",
        json!({"cwd":repository}),
    )
    .await;
    let project = &added["project"]["projectId"];
    let local = create(
        &mut client,
        json!({"kind":"directory","path":repository,"projectId":project}),
    )
    .await;
    let worktree = create(
        &mut client,
        json!({"kind":"worktree","cwd":repository,"projectId":project,"worktreeSlug":"topic"}),
    )
    .await;
    let combined = create(
        &mut client,
        json!({"kind":"super_workspace","projectIds":[project],"worktreeSlug":"brave-otter"}),
    )
    .await;

    // Opened through a link, so its directory is not spelled like the super workspace's.
    let link = root.path().join("link");
    std::os::unix::fs::symlink(&combined.1, &link).unwrap();
    let inside = create(
        &mut client,
        json!({"kind":"directory","path":link.join("repository")}),
    )
    .await;

    let entries = scan(&mut client).await;
    assert_eq!(entries.len(), 4, "{entries:?}");
    for ((id, directory), deleted) in [(&local, false), (&worktree, true), (&combined, true)] {
        let entry = &entries[id];
        // The path of a repository is its resolved root, whatever the Workspace was opened as.
        assert_eq!(
            Path::new(entry["path"].as_str().unwrap()),
            directory.canonicalize().unwrap()
        );
        assert_eq!(entry["status"], "measured", "{entry}");
        assert!(entry["bytes"].as_u64().unwrap() > 0, "{entry}");
        assert_eq!(entry["truncated"], false, "{entry}");
        let reclaim_path = if deleted {
            &entry["path"]
        } else {
            &Value::Null
        };
        assert_eq!(&entry["reclaimPath"], reclaim_path, "{entry}");
    }
    let super_directory = &entries[&combined.0]["path"];
    assert_eq!(&entries[&inside.0]["reclaimPath"], super_directory);
    assert_ne!(&entries[&inside.0]["path"], super_directory);

    for (id, _) in [&local, &worktree, &combined] {
        archive(&mut client, id).await;
    }
    assert!(repository.exists());
    assert!(!worktree.1.exists());
    // The Workspace inside keeps the directory, and names it although its owner is archived.
    assert!(combined.1.exists());
    let entries = scan(&mut client).await;
    assert_eq!(entries.len(), 1, "{entries:?}");
    assert_eq!(&entries[&inside.0]["reclaimPath"], super_directory);
    archive(&mut client, &inside.0).await;
    assert!(!combined.1.exists());
    terminate(&mut process).await;
}
