//! Independent Actions metadata and log reads. Only completed jobs may be reused.
use super::{
    CHECK_ANNOTATION_LIMIT, CHECK_JOB_LIMIT, CheckDetails, ForgeContext, ForgeRuntimeError,
    LocalForge, malformed, parse_annotations, parse_json, review, strings,
};
use crate::forge::ports::CheckAnnotation;
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

type Result<T> = std::result::Result<T, ForgeRuntimeError>;
type Snapshot = Arc<OnceLock<Result<Arc<Value>>>>;
#[derive(Debug)]
struct Entry {
    key: String,
    since: Instant,
    snapshot: Snapshot,
}

/// Bounded in-memory coalescing for the jobs endpoint. A retry has new job IDs.
#[derive(Clone, Debug, Default)]
pub(super) struct RunCache(Arc<Mutex<VecDeque<Entry>>>);
impl RunCache {
    fn slot(&self, key: String, reusable: impl FnOnce(&Value) -> bool) -> Snapshot {
        let Ok(mut entries) = self.0.lock() else {
            return Snapshot::default();
        };
        entries.retain(|entry| entry.since.elapsed() < Duration::from_secs(60));
        if let Some(i) = entries.iter().position(|entry| entry.key == key) {
            let snapshot = &entries[i].snapshot;
            if snapshot
                .get()
                .is_none_or(|data| data.as_ref().is_ok_and(|jobs| reusable(jobs)))
            {
                return snapshot.clone();
            }
            entries.remove(i);
        }
        if entries.len() >= 12 {
            entries.pop_front();
        }
        let snapshot = Snapshot::default();
        entries.push_back(Entry {
            key,
            since: Instant::now(),
            snapshot: snapshot.clone(),
        });
        snapshot
    }
}

fn has_more_jobs(page: &Value) -> bool {
    page["jobs"].as_array().is_some_and(|jobs| {
        jobs.len() >= CHECK_JOB_LIMIT
            || page["total_count"]
                .as_u64()
                .is_some_and(|n| n > jobs.len() as u64)
    })
}

pub(super) struct Overview {
    pub(super) check: Value,
    pub(super) annotations: Vec<CheckAnnotation>,
    pub(super) jobs: Arc<Value>,
    pub(super) workflow_run_id: Option<u64>,
}

pub(super) struct Actions<'a> {
    pub(super) forge: &'a LocalForge,
    pub(super) cwd: &'a Path,
    pub(super) context: &'a ForgeContext,
    pub(super) repo: &'a str,
    pub(super) scope: Option<&'a str>,
}

impl Actions<'_> {
    fn fetch(&self, path: &str) -> Result<Value> {
        let endpoint = format!("{}/{path}", self.repo);
        let req = super::read::Request::Rest(&endpoint, "application/vnd.github+json");
        parse_json(&self.forge.fetch_gh(
            self.cwd,
            self.context,
            req,
            &strings(&["api", &endpoint]),
        )?)
    }

    fn cached(&self, path: &str, reusable: impl FnOnce(&Value) -> bool) -> Result<Arc<Value>> {
        let fetch = || self.fetch(path).map(Arc::new);
        let Some(scope) = self.scope else {
            return fetch();
        };
        self.forge
            .jobs
            .slot(format!("{scope}/{}/{path}", self.repo), reusable)
            .get_or_init(fetch)
            .clone()
    }

    fn jobs(&self, run: u64, job: u64) -> Result<Arc<Value>> {
        let path = format!("actions/runs/{run}/jobs?per_page={CHECK_JOB_LIMIT}");
        let mut page = self.cached(&path, |page| {
            review::selected_job(page, job)
                .map_or_else(|| has_more_jobs(page), |v| v["conclusion"].is_string())
        })?;
        if !has_more_jobs(&page) || review::selected_job(&page, job).is_some() {
            return Ok(page);
        }

        // A matrix can span many pages. Share one targeted lookup between the
        // overview and log requests and verify membership even on cache hits.
        let completed = |row: &Value| row["status"] == "completed" && row["conclusion"].is_string();
        let selected = self.cached(&format!("actions/jobs/{job}"), completed)?;
        if selected["id"] != job || selected["run_id"] != run || !completed(&selected) {
            return Err(malformed("No completed job in this workflow run"));
        }
        Arc::make_mut(&mut page)["jobs"]
            .as_array_mut()
            .ok_or_else(|| malformed("Workflow jobs response is missing jobs"))?
            .push(selected.as_ref().clone());
        Ok(page)
    }

    /// Obtain annotations and the run alongside the check. Legacy requests may omit the run ID.
    pub(super) fn overview(&self, job: u64, run: Option<u64>) -> Result<Overview> {
        std::thread::scope(|scope| {
            let annotations = scope.spawn(|| {
                parse_annotations(&self.fetch(&format!(
                    "check-runs/{job}/annotations?per_page={CHECK_ANNOTATION_LIMIT}"
                ))?)
            });
            let jobs = run.map(|id| scope.spawn(move || self.jobs(id, job)));
            let check = self.fetch(&format!("check-runs/{job}"))?;
            let run = run.or_else(|| {
                check
                    .pointer("/check_suite/workflow_run/id")
                    .and_then(Value::as_u64)
            });
            let data = match (jobs, run) {
                (Some(handle), _) => handle.join().map_err(|_| malformed("Jobs read failed"))??,
                (_, Some(id)) => self.jobs(id, job)?,
                (_, None) => Arc::new(json!({"jobs":[]})),
            };
            let annotations = annotations
                .join()
                .map_err(|_| malformed("Annotation read failed"))??;
            Ok(Overview {
                check,
                annotations,
                jobs: data,
                workflow_run_id: run,
            })
        })
    }

    /// Do not publish a speculative log until the selected run confirms the completed job.
    pub(super) fn log(&self, job: u64, run: u64) -> Result<CheckDetails> {
        let (jobs, log) = std::thread::scope(|scope| {
            let tail = scope
                .spawn(|| review::download_log(self.forge, self.cwd, self.context, self.repo, job));
            let jobs = self.jobs(run, job)?;
            Ok::<_, ForgeRuntimeError>((
                jobs,
                tail.join().map_err(|_| malformed("Log read failed"))?,
            ))
        })?;
        let selected = review::selected_job(&jobs, job)
            .filter(|v| v["conclusion"].is_string())
            .ok_or_else(|| malformed("No completed job in this workflow run"))?;
        let (log_tail, log_truncated) = log.unzip();
        Ok(CheckDetails {
            check_run_id: job,
            workflow_run_id: Some(run),
            name: super::string(selected, "name")?,
            status: Some("completed".into()),
            conclusion: super::optional_string(selected, "conclusion"),
            log_tail,
            log_truncated,
            steps: Vec::new(),
            annotations: Vec::new(),
            failed_jobs: Vec::new(),
            details_url: None,
            url: None,
            output: None,
            truncated: false,
            pipeline: None,
        })
    }
}
