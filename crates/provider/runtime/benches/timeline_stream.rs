//! Storage cost of streaming one reply into a file-backed Timeline, the work a session lane does
//! for every native text delta.
//!
//! `stream` appends the user input, the deltas and the completed reply. `first_page` reads the
//! latest page after the deltas arrived unread, as a client opening a running Agent does.
//!
//! Run with `cargo bench -p provider --features test-support --bench timeline_stream`; compare
//! runs with Criterion's `--save-baseline <name>` and `--baseline <name>` (any name but `new`).

use std::time::Duration;

use criterion::{BatchSize, BenchmarkId, Criterion, Throughput, criterion_group, criterion_main};
use provider::storage::timeline::Timeline;
use provider::testing::{append_timeline, fetch_timeline, progress_timeline};
use provider_core::protocol::timeline::NativeItem;
use serde_json::{Value, json};
use tempfile::TempDir;

// Cargo passes the complete package dependency set to this benchmark.
use async_trait as _;
use base64 as _;
use chrono as _;
use domain as _;
use futures_util as _;
use model as _;
use persistence as _;
use provider_codex as _;
use pulldown_cmark as _;
use regex as _;
use rusqlite as _;
use secrecy as _;
use serde as _;
use sha2 as _;
use thiserror as _;
use tokio as _;
use tokio_util as _;
use tracing as _;
use tracing_subscriber as _;
use uuid as _;

const AGENT: &str = "agent";
const PROVIDER: &str = "codex";
const DELTA: &str = "streamed words here ";
const DELTAS: [usize; 2] = [300, 3000];

fn item(key: &str, kind: &str, text: &str) -> NativeItem {
    NativeItem {
        key: format!("native:turn:{key}"),
        turn_id: Some("turn".to_owned()),
        timestamp: "2026-12-25T00:00:00Z".to_owned(),
        item: json!({"type":kind,"text":text}),
    }
}

/// A new file-backed Timeline holding one user message; the directory outlives the database.
fn started() -> (Timeline, TempDir) {
    let directory = tempfile::tempdir().expect("temporary directory");
    let timeline = Timeline::open(&directory.path().join("timeline.sqlite3")).expect("timeline");
    append_timeline(
        &timeline,
        AGENT,
        PROVIDER,
        &[item("user", "user_message", "question")],
    )
    .expect("user message");
    (timeline, directory)
}

fn stream(timeline: &Timeline, deltas: usize) {
    let delta = item("reply", "assistant_message", DELTA);
    for index in 0..deltas {
        progress_timeline(timeline, AGENT, PROVIDER, &index.to_string(), &delta).expect("delta");
    }
}

fn first_page(timeline: &Timeline) -> Value {
    let request = json!({"agentId":AGENT,"direction":"tail","limit":50});
    fetch_timeline(timeline, AGENT, request, &Value::Null, None).expect("page")
}

fn bench_stream(criterion: &mut Criterion) {
    let mut group = criterion.benchmark_group("timeline_stream");
    group
        .sample_size(10)
        .measurement_time(Duration::from_secs(5));
    for deltas in DELTAS {
        group.throughput(Throughput::Elements(deltas as u64));
        let reply = item("reply", "assistant_message", &DELTA.repeat(deltas));
        group.bench_with_input(
            BenchmarkId::new("stream", deltas),
            &deltas,
            |bencher, &deltas| {
                bencher.iter_batched(
                    started,
                    |(timeline, directory)| {
                        stream(&timeline, deltas);
                        append_timeline(&timeline, AGENT, PROVIDER, std::slice::from_ref(&reply))
                            .expect("completed reply");
                        (timeline, directory)
                    },
                    BatchSize::PerIteration,
                );
            },
        );
        group.bench_with_input(
            BenchmarkId::new("first_page", deltas),
            &deltas,
            |bencher, &deltas| {
                bencher.iter_batched(
                    || {
                        let started = started();
                        stream(&started.0, deltas);
                        started
                    },
                    |(timeline, directory)| (first_page(&timeline), timeline, directory),
                    BatchSize::PerIteration,
                );
            },
        );
    }
    group.finish();
}

criterion_group!(benches, bench_stream);
criterion_main!(benches);
