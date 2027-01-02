use super::*;
use std::os::unix::fs::PermissionsExt;
use tokio::time::advance;

#[tokio::test(start_paused = true)]
async fn duplicate_and_adjacent_events_fold_and_each_reattach_catches_up() {
    let mut batch = Batch::default();
    let clients = Clients::default();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut changes = clients.changes.subscribe();
    clients.viewers.lock().unwrap().insert(
        "c".into(),
        (
            Instant::now() + HOLD,
            Box::new(move |bits| tx.send(bits).unwrap()),
        ),
    );
    let event = r#"{"id":"1","type":"com.github.pull_request.comment.created.v1"}"#;
    batch.event(event);
    batch.event(event);
    let due = batch.deliver.unwrap();
    advance(Duration::from_secs(1)).await; // virtual time
    assert_eq!(due, Instant::now());
    batch.emit(&clients);
    assert_eq!(rx.try_recv(), Ok(2));
    assert!(!changes.has_changed().unwrap());
    batch.event(event);
    batch.event("{}");
    assert!(batch.deliver.is_none());
    for _ in 0..2 {
        batch.status("Listening for events");
        batch.event(r#"{"type":"com.github.pull_request.head.changed.v1"}"#);
        batch.emit(&clients);
        assert_eq!(rx.try_recv(), Ok(3));
        assert!(changes.has_changed().unwrap());
        changes.borrow_and_update();
    }
}

fn listener(dir: &Path, on_start: &str) -> std::path::PathBuf {
    let gh = dir.join("gh");
    std::fs::write(
        &gh,
        format!(
            r#"#!/bin/sh
{on_start}
exec cat "$0.fifo"
"#
        ),
    )
    .unwrap();
    std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(
        std::process::Command::new("mkfifo")
            .arg(gh.with_extension("fifo"))
            .status()
            .unwrap()
            .success()
    );
    gh
}

#[tokio::test(start_paused = true)]
async fn viewers_share_a_lease_and_expiration_and_shutdown_stop_the_child() {
    let dir = tempfile::tempdir().unwrap();
    let gh = listener(
        dir.path(),
        r#"echo $$ > "$0.pid"
echo 'Listening for events' >&2"#,
    );
    for shutdown in [false, true] {
        let streams = Streams::default();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let url = "https://github.com/acme/app/pull/1";
        let mut follow = streams.follow(&gh, url, 1).unwrap();
        for key in ["1", "2"] {
            let tx = tx.clone();
            assert!(streams.watch(
                &gh,
                url,
                key,
                Box::new(move |b| {
                    let _ = tx.send(b);
                })
            ));
        }
        assert_eq!(streams.active.lock().unwrap().len(), 1);
        while rx.try_recv().is_err() {
            tokio::task::yield_now().await;
            advance(Duration::from_millis(10)).await; // virtual time
            assert!(lease(&streams.active.lock().unwrap()[url].clients).is_some());
        }
        assert_eq!(rx.try_recv(), Ok(3));
        follow.changed().await.unwrap();
        let pid = std::fs::read_to_string(gh.with_extension("pid")).unwrap();
        if !shutdown {
            advance(HOLD).await; // virtual time
            tokio::task::yield_now().await;
            assert!(streams.active.lock().unwrap().contains_key(url));
            drop(follow);
            advance(HOLD).await; // virtual time
            tokio::task::yield_now().await;
            assert!(streams.active.lock().unwrap().is_empty());
        }
        drop(streams);
        for _ in 0..2000 {
            if !std::process::Command::new("kill")
                .args(["-0", pid.trim()])
                .stderr(Stdio::null())
                .status()
                .unwrap()
                .success()
            {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert!(
            !std::process::Command::new("kill")
                .args(["-0", pid.trim()])
                .stderr(Stdio::null())
                .status()
                .unwrap()
                .success()
        );
    }
}

#[tokio::test]
async fn background_leases_only_use_verified_github_pulls() {
    let gh = Path::new("unused-gh");
    let streams = Streams::default();
    for url in [
        "https://github.example/acme/repo/pull/1",
        "https://github.com/acme/repo/pull/2",
        "https://github.com/acme/repo/issues/1",
        "https://github.com/acme/../pull/1",
        "https://github.com/acme/repo/extra/pull/1",
    ] {
        assert!(streams.follow(gh, url, 1).is_none());
    }
    assert!(streams.active.lock().unwrap().is_empty());
}

#[tokio::test]
async fn six_pulls_attach_without_evicting_or_duplicating_listeners() {
    let dir = tempfile::tempdir().unwrap();
    let gh = listener(
        dir.path(),
        r#"echo "$5" >> "$0.calls"
echo 'Listening for events.' >&2"#,
    );
    let streams = Streams::default();
    let url = |n| format!("https://github.com/acme/repo/pull/{n}");
    let mut followers: Vec<_> = (1..=6)
        .map(|n| streams.follow(&gh, &url(n), n).unwrap())
        .collect();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    for n in 1..=6 {
        let tx = tx.clone();
        assert!(streams.watch(
            &gh,
            &url(n),
            "page",
            Box::new(move |_| {
                let _ = tx.send(n);
            })
        ));
    }
    tokio::time::timeout(Duration::from_secs(10), async {
        for follower in &mut followers {
            follower.changed().await.unwrap();
        }
        let mut seen = std::collections::BTreeSet::new();
        while seen.len() < 6 {
            seen.insert(rx.recv().await.unwrap());
        }
    })
    .await
    .unwrap();
    let calls = std::fs::read_to_string(gh.with_extension("calls")).unwrap();
    let mut pulls: Vec<_> = calls.lines().collect();
    pulls.sort_unstable();
    assert_eq!(pulls, (1..=6).map(url).collect::<Vec<_>>());
    assert_eq!(streams.active.lock().unwrap().len(), 6);
    assert!(followers[0].same_channel(&streams.follow(&gh, &url(1), 1).unwrap()));
    assert_eq!(
        streams.starts.handshakes.available_permits(),
        MAX_HANDSHAKES
    );
}

#[tokio::test(start_paused = true)]
async fn a_stalled_attach_returns_its_permit() {
    let dir = tempfile::tempdir().unwrap();
    let gh = listener(dir.path(), "");
    let clients = Clients::default();
    let _follow = clients.changes.subscribe();
    let starts = ListenerStarts::default();
    let mut batch = Batch::default();
    let start = Instant::now();
    let url = "https://github.com/acme/repo/pull/1";
    session(&gh, url, &clients, &starts, &mut batch).await; // virtual time
    assert!(start.elapsed() >= ATTACH_TIMEOUT);
    assert!(!batch.connected);
    assert_eq!(starts.handshakes.available_permits(), MAX_HANDSHAKES);
}

#[tokio::test(start_paused = true)]
async fn subscription_quota_pauses_only_new_listeners_and_recovers() {
    let gh = Path::new("unused-gh");
    let streams = Streams::default();
    let active = "https://github.com/acme/app/pull/1";
    let new = "https://github.com/acme/app/pull/2";
    let first = streams.follow(gh, active, 1).unwrap();
    assert!(
        !streams
            .starts
            .rejected("invalid subscription request: resource_url")
    );
    assert!(
        streams
            .starts
            .rejected("request rejected, or the subscription limit may have been reached")
    );
    assert!(!streams.unsupported());
    assert!(first.same_channel(&streams.follow(gh, active, 1).unwrap()));
    assert!(streams.watch(gh, active, "one", Box::new(|_| {})));
    assert!(!streams.watch(gh, new, "two", Box::new(|_| {})));
    assert!(streams.follow(gh, new, 2).is_none());
    advance(RETRY_DELAY).await; // virtual time
    assert!(streams.follow(gh, new, 2).is_some());
    assert!(
        streams
            .starts
            .rejected("HTTP 422: Subscription limit exceeded")
    );
    assert!(!streams.starts.available());
}

#[tokio::test(start_paused = true)]
async fn lost_connection_restarts_during_the_same_lease() {
    let dir = tempfile::tempdir().unwrap();
    let gh = dir.path().join("gh");
    std::fs::write(
        &gh,
        r#"#!/bin/sh
if [ ! -e "$0.once" ]; then
    touch "$0.once"
    exit 1
fi
echo 'Connected' >&2
"#,
    )
    .unwrap();
    std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o700)).unwrap();
    let streams = Streams::default();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    assert!(streams.watch(
        &gh,
        "https://github.com/a/b/pull/3",
        "one",
        Box::new(move |b| {
            let _ = tx.send(b);
        })
    ));
    let start = Instant::now();
    while rx.try_recv() != Ok(3) {
        tokio::task::yield_now().await;
        advance(Duration::from_millis(1)).await; // virtual time
        assert!(start.elapsed() < HOLD);
    }
    assert!(start.elapsed() >= Duration::from_secs(2));
}

#[tokio::test(start_paused = true)]
async fn old_cli_stops_reconnecting() {
    let dir = tempfile::tempdir().unwrap();
    let gh = dir.path().join("gh");
    std::fs::write(
        &gh,
        r#"#!/bin/sh
echo 'unknown command "event" for "gh"' >&2
exit 1
"#,
    )
    .unwrap();
    std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o700)).unwrap();
    let streams = Streams::default();
    assert!(streams.watch(
        &gh,
        "https://github.com/a/b/pull/3",
        "one",
        Box::new(|_| {})
    ));
    let start = Instant::now();
    while !streams.unsupported() {
        tokio::task::yield_now().await;
        advance(Duration::from_millis(1)).await; // virtual time
        assert!(start.elapsed() < HOLD);
    }
    assert!(
        streams
            .follow(&gh, "https://github.com/a/b/pull/3", 3)
            .is_none()
    );
}

#[tokio::test(start_paused = true)]
async fn rapid_preview_failures_back_off_until_a_real_connection() {
    let mut retry = Backoff::default();
    let mut batch = Batch::default();
    for seconds in [2, 4, 8, 12, 180, 180] {
        let started = Instant::now();
        batch.status("Cannot listen for events: preview not enabled");
        batch.status("Disconnected");
        advance(Duration::from_millis(30)).await; // virtual time
        assert_eq!(
            retry.next(batch.connected, started.elapsed()),
            Duration::from_secs(seconds)
        );
    }
    let started = Instant::now();
    batch.status("Listening for events.");
    advance(Duration::from_secs(1)).await; // virtual time
    assert_eq!(
        retry.next(batch.connected, started.elapsed()),
        Duration::from_secs(2)
    );
    assert_eq!(retry.next(false, Duration::ZERO), Duration::from_secs(2));
}
