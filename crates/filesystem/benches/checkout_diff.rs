//! Server-side cost of loading a checkout diff through the public filesystem dispatcher.
//!
//! Each scenario builds a temporary Git repository and requests `checkout.diff.get` the way a
//! connection does. `cold` uses a fresh adapter per request (the first time a Workspace opens its
//! Changes), `warm` reuses one adapter (every later request and every subscription poll).
//!
//! Run with `cargo bench -p filesystem --bench checkout_diff`; compare runs with Criterion's
//! `--save-baseline <name>` and `--baseline <name>`.

use std::fmt::Write as _;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use criterion::{BatchSize, BenchmarkId, Criterion, criterion_group, criterion_main};
use filesystem::connection::Connection;
use filesystem::dispatch::{State, dispatch};
use filesystem::files::local::LocalFiles;
use filesystem::files::service::files::Files;
use filesystem::forge::local::forge::LocalForge;
use filesystem::forge::service::Forge;
use filesystem::git::local::checkout::LocalCheckout;
use filesystem::git::service::checkout::Checkout;
use model::methods::Method;
use model::outbound::{Frame, Outbound};
use model::share::Actor;
use model::{Context, Lifecycle, Limits, Payload, Runtime, ServerInfo, VERSION};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::runtime::Runtime as Tokio;

// Cargo passes the complete package dependency set to this benchmark.
use base64 as _;
use bytes as _;
use chrono as _;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use git_layerfs as _;
use http as _;
use http_body_util as _;
#[cfg(unix)]
use libc as _;
use memchr as _;
#[cfg(target_os = "macos")]
use notify as _;
use octocrab as _;
use persistence as _;
use secrecy as _;
use serde as _;
use sha2 as _;
use thiserror as _;
use tokio_util as _;
use tower as _;
use tracing as _;
use two_face as _;
use uuid as _;

/// One repository shape and the comparison requested against it.
struct Scenario {
    name: &'static str,
    mode: &'static str,
    build: fn(&Path),
}

const SCENARIOS: &[Scenario] = &[
    Scenario {
        name: "highlighted",
        mode: "uncommitted",
        build: highlighted,
    },
    Scenario {
        name: "many_files",
        mode: "uncommitted",
        build: many_files,
    },
    Scenario {
        name: "large_file",
        mode: "uncommitted",
        build: large_file,
    },
    Scenario {
        name: "untracked",
        mode: "uncommitted",
        build: untracked,
    },
    Scenario {
        name: "branch",
        mode: "base",
        build: branch,
    },
];

fn source_line(file: usize, line: usize, revision: &str) -> String {
    match line % 6 {
        0 => format!("/// Documented item {line} of module {file} ({revision})."),
        1 => format!("pub fn item_{line}(value: u64) -> Result<u64, String> {{"),
        2 => format!("    let text = \"{revision} line {line}\".to_owned();"),
        3 => format!("    if value > {line} {{ return Err(text); }}"),
        4 => format!("    Ok(value.saturating_mul({file}) + {line}) // {revision}"),
        _ => "}".to_owned(),
    }
}

fn write_source(root: &Path, path: &str, file: usize, lines: usize, changed_every: usize) {
    let mut content = String::new();
    for line in 0..lines {
        let revision = if changed_every != 0 && line % changed_every == 0 {
            "changed"
        } else {
            "original"
        };
        writeln!(content, "{}", source_line(file, line, revision)).expect("String write");
    }
    let path = root.join(path);
    std::fs::create_dir_all(path.parent().expect("Fixture paths have a parent"))
        .expect("Create fixture directory");
    std::fs::write(path, content).expect("Write fixture file");
}

fn git(root: &Path, arguments: &[&str]) {
    let status = Command::new("git")
        .args([
            "-c",
            "user.name=Bench",
            "-c",
            "user.email=bench@example.invalid",
        ])
        .args([
            "-c",
            "commit.gpgsign=false",
            "-c",
            "init.defaultBranch=main",
        ])
        .args(arguments)
        .current_dir(root)
        .status()
        .expect("Run git");
    assert!(status.success(), "git {arguments:?} failed");
}

fn commit_all(root: &Path, message: &str) {
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", message]);
}

fn modules(root: &Path, files: usize, lines: usize, changed_every: usize) {
    for file in 0..files {
        let path = format!("src/module_{:02}/file_{file:04}.rs", file % 16);
        write_source(root, &path, file, lines, changed_every);
    }
}

/// 10 modified Rust files with 8 changed lines each: small enough to keep syntax tokens.
fn highlighted(root: &Path) {
    modules(root, 10, 400, 0);
    commit_all(root, "base");
    modules(root, 10, 400, 50);
}

/// 150 modified Rust files with 20 changed lines each: more than one response can carry.
fn many_files(root: &Path) {
    modules(root, 150, 400, 0);
    commit_all(root, "base");
    modules(root, 150, 400, 20);
}

/// One 30,000-line Rust file with a changed line every 100 lines.
fn large_file(root: &Path) {
    write_source(root, "src/large.rs", 0, 30_000, 0);
    commit_all(root, "base");
    write_source(root, "src/large.rs", 0, 30_000, 100);
}

/// 200 new untracked Rust files of 100 lines.
fn untracked(root: &Path) {
    write_source(root, "README.rs", 0, 10, 0);
    commit_all(root, "base");
    for file in 0..200 {
        write_source(root, &format!("new/file_{file:04}.rs"), file, 100, 0);
    }
}

/// A committed feature branch changing 150 files, compared against `main`.
fn branch(root: &Path) {
    modules(root, 150, 400, 0);
    commit_all(root, "base");
    git(root, &["checkout", "--quiet", "-b", "feature"]);
    modules(root, 150, 400, 20);
    commit_all(root, "feature");
}

fn repository(scenario: &Scenario) -> TempDir {
    let directory = tempfile::tempdir().expect("Create fixture repository");
    let root = std::fs::canonicalize(directory.path()).expect("Canonical fixture path");
    git(&root, &["init", "--quiet"]);
    (scenario.build)(&root);
    directory
}

/// A summary source that never generates; the benchmark only reads diffs.
#[derive(Debug)]
struct Unavailable;

#[async_trait::async_trait]
impl model::summary::SummarySource for Unavailable {
    async fn generate(
        &self,
        _: domain::summary::SummaryRequest,
    ) -> Result<Value, domain::summary::SummaryError> {
        Err(domain::summary::SummaryError::Unavailable)
    }

    fn shutdown(&self) {}
}

fn state(worktrees: &Path) -> State {
    let checkout = Checkout::new(Box::new(LocalCheckout::new(worktrees.to_path_buf())));
    let files = Files::new(Box::new(LocalFiles::new(
        worktrees.to_path_buf(),
        &worktrees.join(".data"),
    )));
    State {
        summary_source: Arc::new(Unavailable),
        runtime: Arc::new(Runtime::new(ServerInfo {
            server_id: "bench".to_owned(),
            version: None,
            instance_id: "bench".to_owned(),
            listen: "127.0.0.1:0".to_owned(),
            lifecycle: Lifecycle::Ready,
            protocol: VERSION,
            capabilities: Vec::new(),
            implemented_capabilities: Vec::new(),
            features: Vec::new(),
            limits: Limits::default(),
        })),
        checkout: Arc::new(Mutex::new(checkout)),
        forge: Arc::new(Mutex::new(Forge::new(Box::new(LocalForge::new())))),
        files: Arc::new(Mutex::new(files)),
    }
}

/// Request one diff and return the encoded response, as the connection would write it.
async fn load(state: &State, params: &Value) -> String {
    let (outbound, mut frames) = Outbound::new();
    let context = Context {
        actor: Actor::Owner,
        request: Payload {
            id: "bench".to_owned(),
            params: params.clone(),
        },
        runtime: state.runtime.clone(),
        outbound,
        available_subscriptions: 1,
    };
    let method = Method::new("checkout.diff.get.request".to_owned());
    dispatch(method, context, state, &mut Connection::default())
        .await
        .expect("Queue the diff response");
    match frames.recv().await.expect("Diff response").message {
        Frame::Text(text) => text,
        Frame::Binary(_) => panic!("Diff responses are JSON"),
    }
}

fn describe(name: &str, response: &str) {
    let value: Value = serde_json::from_str(response).expect("Response JSON");
    let result = &value["result"];
    assert!(result["error"].is_null(), "{name}: {}", result["error"]);
    let files = result["files"].as_array().map_or(&[][..], Vec::as_slice);
    let collapsed = files
        .iter()
        .filter(|file| file["status"] == "too_large")
        .count();
    let highlighted = response.contains("\"tokens\":[");
    eprintln!(
        "{name}: {} files ({collapsed} too_large), {} response bytes, diffTooLarge={}, \
         highlighted={highlighted}",
        files.len(),
        response.len(),
        result["diffTooLarge"].as_bool().unwrap_or(false),
    );
}

fn checkout_diff(criterion: &mut Criterion) {
    let tokio = Tokio::new().expect("Tokio runtime");
    let worktrees = tempfile::tempdir().expect("Managed worktree root");
    let mut group = criterion.benchmark_group("checkout_diff");
    group
        .sample_size(10)
        .warm_up_time(Duration::from_secs(1))
        .measurement_time(Duration::from_secs(10));
    for scenario in SCENARIOS {
        let repository = repository(scenario);
        let params = json!({
            "cwd": repository.path().to_str().expect("UTF-8 fixture path"),
            "compare": { "mode": scenario.mode, "baseRef": "main" },
        });
        let warm = state(worktrees.path());
        describe(scenario.name, &tokio.block_on(load(&warm, &params)));
        group.bench_function(BenchmarkId::new("cold", scenario.name), |bencher| {
            bencher.iter_batched(
                || state(worktrees.path()),
                |cold| tokio.block_on(load(&cold, &params)),
                BatchSize::PerIteration,
            );
        });
        group.bench_function(BenchmarkId::new("warm", scenario.name), |bencher| {
            bencher.iter(|| tokio.block_on(load(&warm, &params)));
        });
    }
    group.finish();
}

criterion_group!(benches, checkout_diff);
criterion_main!(benches);
