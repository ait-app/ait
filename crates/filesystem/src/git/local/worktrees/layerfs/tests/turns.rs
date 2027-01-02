//! Checkpoints of turns, and going back to them.

use std::collections::BTreeMap;

use domain::workspace::worktrees::{CreatedManagedWorktree, ManagedWorktreeFork};
use model::workspace::git::{TurnBaseline, TurnChangeObserver, TurnChanges, TurnCheckpoint};

use super::*;
use crate::git::local::turn_changes::GitTurnChanges;

const COMMIT: &str = "0123456789abcdef";

fn observer(adapter: &LocalManagedWorktrees) -> GitTurnChanges {
    GitTurnChanges::default().with_worktrees(adapter.clone())
}

fn begin(observer: &GitTurnChanges, cwd: &Path) -> Box<dyn TurnBaseline> {
    observer
        .begin(cwd.to_str().expect("UTF-8 path"))
        .expect("observed directory")
}

fn checkpoint(changes: &TurnChanges) -> String {
    let saved = changes.checkpoint.as_ref().expect("checkpoint");
    assert_eq!(saved.backend, "layerfs");
    saved.commit.clone()
}

fn fork_input(source: &CreatedManagedWorktree, commit: &str) -> ManagedWorktreeFork {
    ManagedWorktreeFork {
        cwd: source.workspace_cwd.clone(),
        commit: commit.to_owned(),
        branch_name: "forked".to_owned(),
        slug: "forked".to_owned(),
    }
}

fn remove(adapter: &LocalManagedWorktrees, path: &str) {
    adapter
        .remove(&adapter.owned(path).expect("owned worktree"))
        .expect("remove worktree");
}

fn commit_all(checkout: &Path, message: &str) {
    run_git(checkout, &["add", "--all"]);
    run_git(
        checkout,
        &[
            "-c",
            "user.name=Ait Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--quiet",
            "--message",
            message,
        ],
    );
}

#[test]
fn checkpoints_are_refused_outside_layerfs_and_for_text_that_is_no_commit() {
    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let adapter =
        LocalManagedWorktrees::new(temp.path().join("worktrees"), Arc::new(NoChangeRequests));
    let created = adapter
        .create(&branch_off_input(&repo, "plain"))
        .expect("create Git worktree");
    let owned = adapter.owned(&created.worktree_path).expect("owned");

    assert!(
        adapter
            .turn_worktree(Path::new(&created.worktree_path))
            .is_none(),
        "a host without LayerFS worktrees must not look for them"
    );
    for commit in ["", "--help", "HEAD~1", &"a".repeat(129)] {
        assert_eq!(
            adapter.rewind(&owned, commit),
            Err(WorktreeError::Invalid("Invalid checkpoint".to_owned())),
            "{commit}"
        );
        assert_eq!(
            adapter.fork(&fork_input(&created, commit)),
            Err(WorktreeError::Invalid("Invalid checkpoint".to_owned())),
            "{commit}"
        );
    }
    let unsupported = "This workspace does not support turn file checkpoints".to_owned();
    assert_eq!(
        adapter.rewind(&owned, COMMIT),
        Err(WorktreeError::Invalid(unsupported.clone()))
    );
    assert_eq!(
        adapter.fork(&fork_input(&created, COMMIT)),
        Err(WorktreeError::Invalid(unsupported))
    );
    let mut outside = fork_input(&created, COMMIT);
    outside.cwd = repo.to_str().expect("UTF-8 path").to_owned();
    assert_eq!(adapter.fork(&outside), Err(WorktreeError::NotAllowed));
}

#[test]
fn an_unmounted_worktree_keeps_git_turn_changes_without_a_checkpoint() {
    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let absent = temp.path().join("absent");
    let mock = write_mock_layerfs(temp.path(), &temp.path().join("log"), &absent, &absent);
    let adapter = layerfs_adapter(temp.path()).with_layerfs_program(mock);
    let created = adapter
        .create(&branch_off_input(&repo, "unmounted"))
        .expect("create worktree");
    let checkout = PathBuf::from(&created.worktree_path);
    let observer = observer(&adapter);

    // The mock mounts nothing, so LayerFS cannot save these files.
    let turn = begin(&observer, &checkout);
    std::fs::write(checkout.join("new.txt"), "line\n").expect("write file");
    let changes = turn.finish().expect("Git changes");

    assert_eq!(changes.checkpoint, None);
    assert_eq!(changes.files.len(), 1);
    assert_eq!(changes.files[0].path, "new.txt");
}

#[test]
fn checkpoint_changes_are_limited_to_the_agent_directory() {
    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let absent = temp.path().join("absent");
    let mock = write_mock_layerfs(temp.path(), &temp.path().join("log"), &absent, &absent);
    let adapter = layerfs_adapter(temp.path()).with_layerfs_program(mock);
    let created = adapter
        .create(&branch_off_input(&repo, "subdirectory"))
        .expect("create worktree");
    let added = |path: &str| json!({"path": path, "change": "added", "type": "file", "hunks": []});
    std::fs::write(
        temp.path().join("commit-diff.json"),
        json!({"items": [added("/src/new.rs"), added("/other.txt"), added("/src/a.rs"), added("/srcs")]})
            .to_string(),
    )
    .expect("write diff");
    let root = PathBuf::from(&created.worktree_path);
    let worktree = adapter
        .turn_worktree(&root.join("src"))
        .expect("LayerFS worktree");
    assert_eq!(worktree.root(), root);
    let state = |commit: &str| TurnCheckpoint {
        backend: "layerfs",
        commit: commit.to_owned(),
    };

    let mut changes = worktree
        .diff((&state("a1"), &state("b2")), 1024)
        .expect("diff");
    worktree.relative_to_agent(&mut changes);

    let paths: Vec<_> = changes.iter().map(|change| &*change.path).collect();
    assert_eq!(paths, ["a.rs", "new.rs"]);
}

#[test]
#[ignore = "requires official layerfs 2.0.1+ binary via AIT_LAYERFS_PROGRAM (or PATH)"]
fn official_layerfs_turns_can_be_compared_rewound_and_forked() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().canonicalize().expect("canonical tempdir");
    let repo = init_repository(&root);
    std::fs::write(repo.join(".gitignore"), "target/\n").expect("ignore build output");
    std::fs::write(repo.join(".gitattributes"), "*.crypt filter=crypt\n").expect("attributes");
    commit_all(&repo, "ignore");
    let adapter = layerfs_adapter(&root);
    let created = adapter
        .create(&branch_off_input(&repo, "turns"))
        .expect("create worktree");
    let checkout = PathBuf::from(&created.worktree_path);
    let read = |path: &Path| std::fs::read_to_string(path).expect("read file");
    let observer = observer(&adapter);

    let turn = begin(&observer, &checkout);
    std::fs::write(checkout.join("README.md"), "first turn\n").expect("edit");
    std::fs::create_dir(checkout.join("target")).expect("target");
    std::fs::write(checkout.join("target/out"), "build\n").expect("build output");
    let first = turn.finish().expect("first turn");
    let first_commit = checkpoint(&first);
    assert_eq!(first.files.len(), 1, "{:?}", first.files);
    assert_eq!(first.files[0].path, "README.md");
    assert_eq!((first.files[0].additions, first.files[0].deletions), (1, 1));
    let patch = first.files[0].patch.as_deref().expect("patch");
    assert!(patch.contains("+first turn"), "{patch}");

    // Agents run in a subdirectory too, and commit.
    run_git(&repo, &["config", "filter.crypt.clean", "cat"]);
    let turn = begin(&observer, &checkout.join("src"));
    std::fs::write(checkout.join("src/lib.rs"), "second turn\n").expect("edit");
    std::fs::write(checkout.join("src/plain.crypt"), "decrypted\n").expect("write filtered file");
    std::fs::write(checkout.join("README.md"), "second turn\n").expect("edit");
    commit_all(&checkout, "second turn");
    let second = turn.finish().expect("second turn");
    let second_commit = checkpoint(&second);
    let patches: BTreeMap<_, _> = second
        .files
        .iter()
        .map(|file| (&*file.path, file.patch.is_some()))
        .collect();
    assert_eq!(
        patches,
        BTreeMap::from([("lib.rs", true), ("plain.crypt", false)])
    );

    // Overlapping turns prove nothing about each other's files.
    let left = begin(&observer, &checkout);
    let right = begin(&observer, &checkout.join("src"));
    assert_eq!(left.finish(), None);
    assert_eq!(right.finish(), None);
    let unchanged = begin(&observer, &checkout).finish().expect("empty turn");
    assert_eq!(unchanged.files, []);
    assert_eq!(checkpoint(&unchanged), second_commit);

    let owned = adapter.owned(&created.worktree_path).expect("owned");
    let head = run_git(&checkout, &["rev-parse", "HEAD"]);
    std::fs::write(checkout.join("late.txt"), "unsaved\n").expect("write after the turn");

    let user = std::fs::File::open(checkout.join("README.md")).expect("hold a file open");
    let refused = adapter.rewind(&owned, &first_commit).expect_err("busy");
    assert_eq!(
        refused,
        WorktreeError::Io(
            "A program is still using the folder of this workspace. Close its terminals and stop \
             its scripts, then try again"
                .to_owned()
        )
    );
    assert_eq!(read(&checkout.join("late.txt")), "unsaved\n");
    drop(user);

    adapter.rewind(&owned, &first_commit).expect("rewind");
    assert_eq!(read(&checkout.join("README.md")), "first turn\n");
    assert_eq!(
        read(&checkout.join("src/lib.rs")),
        "pub fn answer() -> u32 { 42 }\n"
    );
    assert!(!checkout.join("late.txt").exists());
    assert_eq!(read(&checkout.join("target/out")), "build\n");
    assert_eq!(run_git(&checkout, &["rev-parse", "HEAD"]), head);

    let forked = adapter
        .fork(&fork_input(&created, &second_commit))
        .expect("fork a state newer than the current files");
    let copy = PathBuf::from(&forked.worktree_path);
    assert_eq!(forked.branch_name, "forked");
    assert_eq!(forked.base_branch, created.base_branch);
    assert_eq!(forked.repo_root, created.repo_root);
    assert_eq!(read(&copy.join("README.md")), "second turn\n");
    assert_eq!(read(&checkout.join("README.md")), "first turn\n");
    assert_eq!(run_git(&copy, &["status", "--porcelain"]), "");
    std::fs::write(copy.join("README.md"), "fork only\n").expect("edit fork");
    assert_eq!(read(&checkout.join("README.md")), "first turn\n");

    let unknown = "0".repeat(first_commit.len());
    assert!(adapter.rewind(&owned, &unknown).is_err());
    assert!(adapter.fork(&fork_input(&created, &unknown)).is_err());
    assert!(
        !adapter.has_local_branch(&created.repo_root, "forked-1"),
        "a failed fork must take back its branch"
    );
    let mut input = fork_input(&created, &first_commit);
    std::fs::create_dir(checkout.join("later")).expect("directory without a checkpoint");
    input.cwd = checkout.join("later").to_str().expect("UTF-8").to_owned();
    assert!(adapter.fork(&input).is_err());
    assert!(!adapter.has_local_branch(&created.repo_root, "forked-1"));
    assert!(!root.join("worktrees").join("forked-1").exists());

    remove(&adapter, &forked.worktree_path);
    remove(&adapter, &created.worktree_path);
    assert!(!super::super::contains_mount(&checkout));
}
