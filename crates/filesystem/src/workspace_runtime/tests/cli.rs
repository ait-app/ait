use std::os::unix::fs::PermissionsExt;

use domain::workspace::protocol::workspace::{CheckStatus, ChecksStatus};

use super::*;

struct Fixture {
    root: tempfile::TempDir,
    repo: PathBuf,
    source: WorkspaceRuntime,
    forge: LocalForge,
    changes: CheckoutChanges,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let repo = repository(root.path());
        git(
            &repo,
            &[
                "remote",
                "add",
                "origin",
                "https://github.com/acme/repo.git",
            ],
        );
        let executable = root.path().join("gh");
        fs::write(
            &executable,
            format!(
                r#"#!/bin/sh
if [ "$1 $2 $3 $4 $5" = "event listen --follow --resource https://github.com/acme/repo/pull/136" ]; then
  echo '{{"type":"com.github.pull_request.state.changed.v1"}}'
  exec cat "$0.fifo"
fi
if [ "$1 $2" = "pr view" ]; then
  printf 'read\n' >> '{root}/calls'
  response=$(cat '{root}/status.json')
  while [ -f '{root}/block' ]; do sleep 0.01; done
  if [ -f '{root}/fail' ]; then printf 'network unavailable\n' >&2; exit 1; fi
  if [ -f '{root}/absent' ]; then printf 'no pull requests found for branch\n' >&2; exit 1; fi
  printf '%s' "$response"
  exit 0
fi
exit 0
"#,
                root = root.path().display()
            ),
        )
        .unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
        let changes = CheckoutChanges::default();
        let forge = LocalForge::with_executable(executable);
        let source = WorkspaceRuntime::new(
            Box::new(LocalCheckout::new(root.path().join("managed"))),
            Box::new(forge.clone()),
        )
        .with_checkout_changes(changes.clone());
        let fixture = Self {
            root,
            repo,
            source,
            forge,
            changes,
        };
        fixture.status(136, "OPEN", "IN_PROGRESS", None);
        fixture
    }

    fn status(&self, number: u64, state: &str, check_status: &str, conclusion: Option<&str>) {
        fs::write(self.root.path().join("status.json"), serde_json::to_vec(&json!({
            "number":number,"url":format!("https://github.com/acme/repo/pull/{number}"),
            "title":"Workspace status","state":state,"isDraft":false,"headRefOid":"abc123",
            "baseRefName":"main","headRefName":"feature","mergeable":"MERGEABLE",
            "mergedAt":(state == "MERGED").then_some("2026-10-02T00:00:00Z"),
            "reviewDecision":"APPROVED","statusCheckRollup":[{
                "__typename":"CheckRun","name":"test","status":check_status,"conclusion":conclusion
            }]
        })).unwrap()).unwrap();
    }

    /// Serve pull request 136 with one check that has been running since `started_at`.
    fn running_since(&self, started_at: &str) {
        fs::write(
            self.root.path().join("status.json"),
            serde_json::to_vec(&json!({
                "number":136,"url":"https://github.com/acme/repo/pull/136",
                "title":"Workspace status","state":"OPEN","isDraft":false,
                "baseRefName":"main","headRefName":"feature","mergeable":"MERGEABLE",
                "mergedAt":null,"reviewDecision":"APPROVED","statusCheckRollup":[{
                    "__typename":"CheckRun","name":"test","status":"IN_PROGRESS",
                    "conclusion":null,"startedAt":started_at
                }]
            }))
            .unwrap(),
        )
        .unwrap();
    }

    fn read(
        &self,
        predicate: impl Fn(&WorkspaceForgeSnapshot) -> bool,
    ) -> WorkspaceRuntimeSnapshot {
        wait_for(&self.source, &self.repo, |snapshot| {
            snapshot.forge.as_ref().is_some_and(&predicate)
        })
    }

    /// The pull request numbers reported since the last call, by directory as the reader
    /// spelled it.
    fn reported(&self) -> BTreeMap<String, Option<u64>> {
        reported(&self.source, &self.changes)
            .into_iter()
            .map(|(cwd, payload)| {
                let number = payload.and_then(|payload| {
                    assert_eq!(payload["cwd"], cwd.as_str());
                    payload["status"]["number"].as_u64()
                });
                (cwd, number)
            })
            .collect()
    }

    fn calls(&self) -> usize {
        fs::read_to_string(self.root.path().join("calls"))
            .unwrap_or_default()
            .lines()
            .count()
    }

    /// The Host Forge service as the daemon composes it: observations from the runtime,
    /// operations from the same fake CLI.
    fn forge_service(&self) -> Forge {
        self.source.forge_service(Box::new(self.forge.clone()))
    }

    fn panel(&self, prefer_cached: bool) -> serde_json::Value {
        crate::forge::rpc::execute(
            &self.forge_service(),
            &model::methods::Method::from("checkout.pr.status.request"),
            json!({"cwd":self.repo, "preferCached":prefer_cached}),
        )
        .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.root.path().join("block"));
    }
}

#[test]
fn panel_and_directory_share_full_results_and_distinguish_failure_from_absence() {
    let fixture = Fixture::new();
    let cwd = fixture.repo.to_str().unwrap();
    fixture.read(|forge| forge.pull_request.is_some());
    assert_eq!(fixture.panel(true)["status"]["headSha"], "abc123");
    assert_eq!(fixture.calls(), 1, "the directory warmed the panel");

    fixture.status(136, "MERGED", "COMPLETED", Some("SUCCESS"));
    let fresh = fixture.panel(false);
    assert_eq!(fresh["status"]["isMerged"], true);
    assert!(
        fixture
            .source
            .snapshot(cwd)
            .forge
            .unwrap()
            .pull_request
            .unwrap()
            .is_merged
    );
    assert_eq!(fixture.panel(true), fresh);
    assert_eq!(fixture.calls(), 2);
    assert_eq!(fixture.reported()[cwd], Some(136));

    fs::write(fixture.root.path().join("fail"), "").unwrap();
    assert!(fixture.panel(false)["error"].is_object());
    assert!(
        fixture
            .source
            .snapshot(cwd)
            .forge
            .unwrap()
            .pull_request
            .unwrap()
            .is_merged
    );
    assert!(fixture.reported().is_empty());
    fs::remove_file(fixture.root.path().join("fail")).unwrap();
    fs::write(fixture.root.path().join("absent"), "").unwrap();
    let absent = fixture.panel(true);
    assert!(
        absent["status"].is_null() && absent["error"].is_null(),
        "{absent}"
    );
    assert!(
        fixture
            .source
            .snapshot(cwd)
            .forge
            .unwrap()
            .pull_request
            .is_none()
    );
    assert_eq!(fixture.reported()[cwd], None);
    assert_eq!(fixture.panel(true), absent);
    assert_eq!(fixture.calls(), 4);
}

#[test]
fn unchanged_panel_refresh_keeps_the_poll_deadline_and_cached_reads_expire() {
    let fixture = Fixture::new();
    let cwd = fixture.repo.canonicalize().unwrap();
    fixture.read(|forge| forge.pull_request.is_some());
    let cache = &fixture.source.inner.cache;
    let deadline = cache.lock().unwrap()[&cwd].forge_read.completed_at;
    assert_eq!(fixture.panel(false)["status"]["number"], 136);
    {
        let mut cache = cache.lock().unwrap();
        let entry = cache.get_mut(&cwd).unwrap();
        assert_eq!(entry.forge_read.completed_at, deadline);
        assert_eq!(entry.forge_read.unchanged, 0);
        entry.pull_request.as_mut().unwrap().0 =
            Instant::now().checked_sub(FORGE_REFRESH.base).unwrap();
    }
    fixture.status(140, "OPEN", "IN_PROGRESS", None);
    assert_eq!(fixture.panel(true)["status"]["number"], 140);
    assert_eq!(fixture.calls(), 3);
}

#[test]
fn panel_joins_a_poll_but_a_refresh_displaces_earlier_reads() {
    let fixture = Fixture::new();
    let cwd = fixture.repo.canonicalize().unwrap();
    let source = &fixture.source;
    assert_eq!(fixture.panel(true)["status"]["number"], 136);
    fixture.read(|forge| forge.pull_request.is_some());
    assert_eq!(fixture.calls(), 1, "the panel warmed the directory");
    let poll = || {
        source
            .inner
            .cache
            .lock()
            .unwrap()
            .get_mut(&cwd)
            .unwrap()
            .start_forge()
    };
    let queued = poll();
    fixture.status(137, "OPEN", "IN_PROGRESS", None);
    assert_eq!(fixture.panel(true)["status"]["number"], 137);
    assert!(queued.run(&source.inner, &cwd).is_some());
    assert_eq!(fixture.calls(), 2, "the poll and panel read the Forge once");

    let old = poll();
    fixture.status(138, "OPEN", "IN_PROGRESS", None);
    assert_eq!(fixture.panel(false)["status"]["number"], 138);
    fixture.status(137, "OPEN", "IN_PROGRESS", None);
    assert!(old.run(&source.inner, &cwd).is_none());
    assert_eq!(fixture.panel(true)["status"]["number"], 138);
    assert_eq!(
        fixture.reported()[fixture.repo.to_str().unwrap()],
        Some(138)
    );
}

#[test]
fn panel_checks_live_git_identity_and_revalidates_writes() {
    use crate::forge::ports::PullRequestAction;

    let fixture = Fixture::new();
    let cwd = fixture.repo.to_str().unwrap();
    let service = fixture.forge_service();
    let url = "https://github.com/acme/repo/pull/136";
    assert_eq!(fixture.panel(true)["status"]["number"], 136);
    fixture.status(137, "OPEN", "IN_PROGRESS", None);
    assert!(
        service
            .update_current_pull_request(cwd, Some(url), PullRequestAction::Close)
            .is_err()
    );
    assert_eq!(fixture.calls(), 2, "the write checked the live target");

    git(&fixture.repo, &["checkout", "-b", "other"]);
    assert_eq!(fixture.panel(true)["status"]["number"], 137);
    service
        .update_current_pull_request(
            cwd,
            Some("https://github.com/acme/repo/pull/137"),
            PullRequestAction::Close,
        )
        .unwrap();
    fixture.status(137, "CLOSED", "COMPLETED", Some("SUCCESS"));
    assert_eq!(fixture.panel(true)["status"]["state"], "closed");
    assert_eq!(
        fixture.calls(),
        5,
        "a successful write invalidated the observation"
    );
}

#[test]
fn workspace_runtime_forge_cache_updates_ci_and_merge_and_retains_success_on_network_failure() {
    let fixture = Fixture::new();
    let initial = fixture.read(|forge| forge.pull_request.is_some());
    assert_eq!(
        initial.forge.unwrap().pull_request.unwrap().checks_status,
        ChecksStatus::Pending
    );
    for _ in 0..20 {
        fixture.source.snapshot(fixture.repo.to_str().unwrap());
    }
    assert_eq!(fixture.calls(), 1);

    fixture.status(136, "MERGED", "COMPLETED", Some("SUCCESS"));
    expire(&fixture.source, &fixture.repo, true);
    let merged = fixture.read(|forge| forge.pull_request.as_ref().is_some_and(|pr| pr.is_merged));
    let pr = merged.forge.unwrap().pull_request.unwrap();
    assert_eq!(pr.checks_status, ChecksStatus::Success);
    assert_eq!(pr.checks[0].status, CheckStatus::Success);

    fs::write(fixture.root.path().join("fail"), "").unwrap();
    expire(&fixture.source, &fixture.repo, true);
    let failed = fixture.read(|forge| forge.error.is_some());
    assert_eq!(
        failed.forge.unwrap().pull_request.unwrap().number,
        Some(136)
    );
    assert!(failed.git.is_some());
}

#[test]
fn workspace_runtime_rejects_in_flight_pr_reads_after_branch_change() {
    let fixture = Fixture::new();
    fs::write(fixture.root.path().join("block"), "").unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while fixture.calls() == 0 {
        fixture.source.snapshot(fixture.repo.to_str().unwrap());
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
    git(&fixture.repo, &["checkout", "-b", "other"]);
    expire(&fixture.source, &fixture.repo, false);
    let switched = wait_for(&fixture.source, &fixture.repo, |snapshot| {
        snapshot
            .git
            .as_ref()
            .is_some_and(|git| git.current_branch.as_deref() == Some("other"))
    });
    assert!(switched.forge.is_none());
    fixture.status(42, "OPEN", "COMPLETED", Some("FAILURE"));
    fs::remove_file(fixture.root.path().join("block")).unwrap();
    let new_pr = fixture.read(|forge| {
        assert!(
            forge
                .pull_request
                .as_ref()
                .is_none_or(|pr| pr.number != Some(136))
        );
        forge.pull_request.is_some()
    });
    assert_eq!(new_pr.forge.unwrap().pull_request.unwrap().number, Some(42));
}

#[test]
fn workspace_runtime_missing_cli_keeps_local_git_information() {
    let root = tempfile::tempdir().unwrap();
    let repo = repository(root.path());
    git(
        &repo,
        &[
            "remote",
            "add",
            "origin",
            "https://github.com/acme/repo.git",
        ],
    );
    let source = WorkspaceRuntime::new(
        Box::new(LocalCheckout::new(root.path().join("managed"))),
        Box::new(LocalForge::with_executable(root.path().join("absent-gh"))),
    );
    let result = wait_for(&source, &repo, |snapshot| snapshot.forge.is_some());
    assert!(result.git.is_some());
    assert!(!result.forge.unwrap().features_enabled);
}

#[test]
fn workspace_runtime_reports_pull_request_reads_that_differ_from_the_one_before() {
    let fixture = Fixture::new();
    let requested = fixture.repo.to_str().unwrap().to_owned();
    fixture.read(|forge| forge.pull_request.is_some());
    assert!(
        fixture.reported().is_empty(),
        "a client that starts reading fetches the pull request itself"
    );

    expire(&fixture.source, &fixture.repo, true);
    let deadline = Instant::now() + Duration::from_secs(10);
    while fixture.calls() < 2 {
        fixture.source.snapshot(&requested);
        assert!(Instant::now() < deadline, "the second read did not start");
        std::thread::yield_now();
    }
    assert!(fixture.reported().is_empty(), "an identical read is silent");

    fixture.status(137, "OPEN", "COMPLETED", Some("SUCCESS"));
    expire(&fixture.source, &fixture.repo, true);
    fixture.read(|forge| {
        forge
            .pull_request
            .as_ref()
            .is_some_and(|pr| pr.number == Some(137))
    });
    assert_eq!(fixture.reported(), BTreeMap::from([(requested, Some(137))]));

    fs::write(fixture.root.path().join("fail"), "").unwrap();
    expire(&fixture.source, &fixture.repo, true);
    fixture.read(|forge| forge.error.is_some());
    assert!(
        fixture.reported().is_empty(),
        "a failed read leaves clients with the pull request they last saw"
    );
}

fn check_duration(forge: &WorkspaceForgeSnapshot) -> Option<String> {
    forge
        .pull_request
        .as_ref()?
        .checks
        .first()?
        .duration
        .clone()
}

#[test]
fn workspace_runtime_does_not_report_the_growing_duration_of_a_running_check() {
    let fixture = Fixture::new();
    fixture.running_since("2026-10-02T00:00:00Z");
    let first = fixture.read(|forge| check_duration(forge).is_some());
    let first = check_duration(&first.forge.unwrap());
    assert!(fixture.reported().is_empty());

    // An earlier start stands in for the time that passes between two reads.
    fixture.running_since("2026-10-01T00:00:00Z");
    expire(&fixture.source, &fixture.repo, true);
    fixture.read(|forge| check_duration(forge) != first);
    assert!(
        fixture.reported().is_empty(),
        "only the running time of the check differs"
    );

    fixture.status(136, "OPEN", "COMPLETED", Some("SUCCESS"));
    expire(&fixture.source, &fixture.repo, true);
    fixture.read(|forge| {
        forge
            .pull_request
            .as_ref()
            .is_some_and(|pr| pr.checks_status == ChecksStatus::Success)
    });
    assert_eq!(
        fixture.reported(),
        BTreeMap::from([(fixture.repo.to_str().unwrap().to_owned(), Some(136))])
    );
}

#[test]
fn workspace_runtime_reports_the_first_pull_request_read_that_succeeds_after_a_failure() {
    let fixture = Fixture::new();
    fs::write(fixture.root.path().join("fail"), "").unwrap();
    fixture.read(|forge| forge.error.is_some());
    assert!(fixture.reported().is_empty());

    fs::remove_file(fixture.root.path().join("fail")).unwrap();
    expire(&fixture.source, &fixture.repo, true);
    fixture.read(|forge| forge.pull_request.is_some());
    assert_eq!(
        fixture.reported(),
        BTreeMap::from([(fixture.repo.to_str().unwrap().to_owned(), Some(136))]),
        "the client's own first read may have failed with the cache's"
    );
}

#[test]
fn workspace_runtime_reads_the_forge_again_after_a_push_without_waiting_out_its_backoff() {
    let fixture = Fixture::new();
    let requested = fixture.repo.to_str().unwrap().to_owned();
    let cwd = fixture.repo.canonicalize().unwrap();
    fixture.read(|forge| forge.pull_request.is_some());
    assert!(fixture.reported().is_empty());
    {
        // Idle long enough to have backed off, and read longer ago than the base interval.
        let mut cache = fixture.source.inner.cache.lock().unwrap();
        let forge = &mut cache.get_mut(&cwd).unwrap().forge_read;
        forge.unchanged = 16;
        forge.completed_at = Instant::now().checked_sub(FORGE_REFRESH.base);
        assert!(
            forge.completed_at.is_some(),
            "the clock is older than the base"
        );
    }
    age_git_read(&fixture.source, &fixture.repo);
    fixture.source.snapshot(&requested);
    assert!(fixture.reported().is_empty());
    assert_eq!(
        fixture.calls(),
        1,
        "an idle pull request waits out its backoff"
    );

    // The push moves the tracking ref, and the Forge now reports the checks of the new head.
    fixture.status(136, "OPEN", "COMPLETED", Some("SUCCESS"));
    git(
        &fixture.repo,
        &["update-ref", "refs/remotes/origin/feature", "HEAD"],
    );
    age_git_read(&fixture.source, &fixture.repo);
    let pushed = fixture.read(|forge| {
        forge
            .pull_request
            .as_ref()
            .is_some_and(|pr| pr.checks_status == ChecksStatus::Success)
    });
    assert_eq!(
        pushed.forge.unwrap().pull_request.unwrap().number,
        Some(136)
    );
    assert_eq!(fixture.calls(), 2);
    assert_eq!(fixture.reported(), BTreeMap::from([(requested, Some(136))]));
    let cache = fixture.source.inner.cache.lock().unwrap();
    let forge = &cache[&cwd].forge_read;
    assert!(
        !forge.dirty && forge.unchanged == 0,
        "the admitted read took the news and the backoff starts over"
    );
}

#[test]
fn follow_reuses_directory_results_and_never_dispatches_stale_data_after_errors() {
    let fixture = Fixture::new();
    let cwd = fixture.repo.to_str().unwrap();
    fixture.read(|forge| forge.pull_request.is_some());
    assert_eq!(
        fixture.source.follow_status(cwd, None).unwrap().status["number"],
        136
    );
    assert_eq!(fixture.calls(), 1);
    fs::write(fixture.root.path().join("fail"), "").unwrap();
    expire(&fixture.source, &fixture.repo, true);
    assert!(fixture.source.follow_status(cwd, None).is_none());
    assert!(fixture.source.follow_status(cwd, None).is_none());
    assert_eq!(fixture.calls(), 2);
}

#[tokio::test]
async fn follow_event_refreshes_once_before_the_next_poll_and_releases_a_merged_pull() {
    let fixture = Fixture::new();
    assert!(
        Command::new("mkfifo")
            .arg(fixture.root.path().join("gh.fifo"))
            .status()
            .unwrap()
            .success()
    );
    let cwd = fixture.repo.to_str().unwrap();
    let first = fixture.source.follow_status(cwd, None).unwrap();
    let mut changes = first.changes.unwrap();
    fixture.status(136, "MERGED", "COMPLETED", Some("SUCCESS"));
    assert_eq!(
        fixture.source.follow_status(cwd, None).unwrap().status["state"],
        "open"
    );
    assert_eq!(fixture.calls(), 1);
    tokio::time::timeout(Duration::from_secs(10), changes.changed())
        .await
        .unwrap()
        .unwrap();
    let at = *changes.borrow_and_update();
    for _ in 0..2 {
        let latest = fixture.source.follow_status(cwd, Some(at)).unwrap();
        assert_eq!(latest.status["isMerged"], true);
        assert!(latest.changes.is_none());
    }
    assert_eq!(fixture.calls(), 2);
    assert_eq!(fixture.panel(true)["status"]["isMerged"], true);
    assert_eq!(fixture.calls(), 2);
}

#[test]
fn follow_event_displaces_a_pre_event_read_and_never_uses_stale_checks_on_error() {
    let fixture = Fixture::new();
    let cwd = fixture.repo.to_str().unwrap();
    let source = &fixture.source;
    assert!(source.follow_status(cwd, None).is_some());
    let path = fixture.repo.canonicalize().unwrap();
    let old = source.with_entry(&path, cwd, Entry::start_forge).unwrap();
    let at = Instant::now();
    fs::write(fixture.root.path().join("fail"), "").unwrap();
    assert!(source.follow_status(cwd, Some(at)).is_none());
    assert!(!old.current(&source.inner.cache.lock().unwrap()[&path]));
    assert!(source.follow_status(cwd, Some(at)).is_none());
    assert_eq!(fixture.calls(), 2);
}
