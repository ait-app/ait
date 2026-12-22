use chrono::{DateTime, Utc};
use domain::ConversationId;
use domain::schedule::{Cadence, Run, RunStatus, Schedule, Status, Target};
use domain::storage::schedule::Error;
use model::storage::schedule::Store;
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::cadence;
use crate::ports::Outcome;
use crate::protocol::{Create, Operation};

pub(crate) struct Engine {
    store: Box<dyn Store>,
    records: Vec<Schedule>,
}
impl Engine {
    pub(crate) fn open(store: Box<dyn Store>, now: DateTime<Utc>) -> Result<Self, Error> {
        let mut records = store.load()?;
        if records.len() > 1024 {
            return Err(Error::Storage);
        }
        let mut ids = std::collections::BTreeSet::new();
        let mut dirty = false;
        for schedule in &mut records {
            if !ids.insert(schedule.id.clone())
                || Uuid::parse_str(&schedule.id).is_err()
                || schedule.runs.len() > 4096
            {
                return Err(Error::Storage);
            }
            validate(&schedule.prompt, &schedule.target, schedule.max_runs)?;
            for id in [&schedule.workspace_id, &schedule.bot_scope]
                .into_iter()
                .flatten()
            {
                validate_workspace_id(id)?;
            }
            if schedule.status != Status::Completed {
                cadence::upcoming(&schedule.cadence, now)?;
            }
            for run in &mut schedule.runs {
                if run.status == RunStatus::Running {
                    run.status = RunStatus::Failed;
                    run.ended_at = Some(now);
                    run.error = Some("Server restarted before the scheduled run completed".into());
                    schedule.updated_at = now;
                    dirty = true;
                }
            }
            if schedule.status != Status::Completed && complete_due(schedule, now) {
                complete(schedule, now);
                dirty = true;
            }
            if schedule.status == Status::Active
                && schedule.next_run_at.is_some_and(|at| at <= now)
                && !matches!(schedule.cadence, Cadence::Once { .. })
            {
                match advance(&schedule.cadence, schedule.next_run_at.unwrap_or(now), now)? {
                    Some(at) => schedule.next_run_at = Some(at),
                    None => complete(schedule, now),
                }
                schedule.updated_at = now;
                dirty = true;
            }
        }
        let mut result = Self { store, records };
        if dirty {
            result.store.save(&result.records)?;
        }
        Ok(result)
    }
    /// Persists the in-memory records, applying `undo` to restore them when the write fails.
    fn commit(&mut self, undo: impl FnOnce(&mut Vec<Schedule>)) -> Result<(), Error> {
        let result = self.store.save(&self.records);
        if result.is_err() {
            undo(&mut self.records);
        }
        result
    }
    /// Occurrences that ended at or after `since`, as (schedule id, run id), including those
    /// `open` settled because the server restarted while they ran.
    pub(crate) fn ended_since(&self, since: DateTime<Utc>) -> Vec<(String, String)> {
        self.records
            .iter()
            .flat_map(|schedule| {
                schedule
                    .runs
                    .iter()
                    .filter(|run| run.status != RunStatus::Running)
                    .filter(|run| run.ended_at.is_some_and(|ended| ended >= since))
                    .map(|run| (schedule.id.clone(), run.id.clone()))
            })
            .collect()
    }
    pub(crate) fn find(&self, id: &str) -> Result<&Schedule, Error> {
        self.records
            .iter()
            .find(|s| s.id == id)
            .ok_or(Error::NotFound)
    }
    pub(crate) fn inspect(&self, id: &str) -> Result<Schedule, Error> {
        self.find(id).cloned()
    }
    /// Execute one admitted schedule operation against the persisted records.
    ///
    /// # Arguments
    /// * `operation` - The decoded request; `RunOnce` and `StartRun` belong to the worker and are
    ///   rejected here.
    /// * `params` - Request parameters, with any Agent target already resolved.
    /// * `now` - Admission time.
    ///
    /// # Errors
    /// Returns validation, missing-schedule, conflict or storage failures.
    pub(crate) fn request(
        &mut self,
        operation: Operation,
        params: Value,
        now: DateTime<Utc>,
    ) -> Result<Value, Error> {
        match operation {
            Operation::Create => self.create(params, now),
            Operation::List => self.list(&params),
            Operation::Update => self.update(&params, now),
            Operation::Inspect => {
                Ok(json!({"schedule":self.find(scheduled(&params)?)?,"error":null}))
            }
            Operation::Logs => {
                Ok(json!({"runs":self.find(scheduled(&params)?)?.runs,"error":null}))
            }
            Operation::Delete => self.delete(scheduled(&params)?),
            Operation::Pause => self.set_paused(scheduled(&params)?, true, now),
            Operation::Resume => self.set_paused(scheduled(&params)?, false, now),
            Operation::RunOnce | Operation::StartRun => Err(Error::Invalid),
        }
    }
    fn list(&self, params: &Value) -> Result<Value, Error> {
        only(params, &["workspaceId"])?;
        let workspace_id = params
            .get("workspaceId")
            .map(|value| value.as_str().ok_or(Error::Invalid))
            .transpose()?;
        if let Some(id) = workspace_id {
            validate_workspace_id(id)?;
        }
        let mut records: Vec<_> = self
            .records
            .iter()
            // Settlement and its notifications precede cleanup on the next worker tick.
            .filter(|record| !completed_resume(record))
            .filter(|record| workspace_id.is_none_or(|id| record.workspace_id.as_deref() == Some(id)))
            .collect();
        records.sort_by_key(|s| std::cmp::Reverse(s.created_at));
        let schedules: Vec<_> = records.into_iter().map(summary).collect();
        Ok(json!({"schedules":schedules,"error":null}))
    }
    fn delete(&mut self, id: &str) -> Result<Value, Error> {
        if self.records.iter().any(|record| {
            record.id == id
                && record
                    .runs
                    .iter()
                    .any(|run| run.status == RunStatus::Running)
        }) {
            return Err(Error::Conflict);
        }
        if let Some(index) = self.records.iter().position(|s| s.id == id) {
            let removed = self.records.remove(index);
            self.commit(|records| records.insert(index, removed))?;
        }
        Ok(json!({"scheduleId":id,"error":null}))
    }
    fn set_paused(&mut self, id: &str, paused: bool, now: DateTime<Utc>) -> Result<Value, Error> {
        let mut record = self.inspect(id)?;
        if record.status == Status::Completed {
            return Err(Error::Conflict);
        }
        let desired = if paused {
            Status::Paused
        } else {
            Status::Active
        };
        if record.status != desired {
            record.status = desired;
            record.updated_at = now;
            record.paused_at = paused.then_some(now);
            record.next_run_at = if paused {
                None
            } else {
                Some(first_trigger(&record.cadence, record.start_at, now)?.max(now))
            };
            self.replace(record.clone())?;
        }
        Ok(json!({"schedule":summary(&record),"error":null}))
    }
    fn create(&mut self, params: Value, now: DateTime<Utc>) -> Result<Value, Error> {
        let request: Create = serde_json::from_value(params).map_err(|_| Error::Invalid)?;
        validate(&request.prompt, &request.target, request.max_runs)?;
        validate_workspace_id(&request.workspace_id)?;
        if let Some(failure) = &request.quota_failure_id {
            if !matches!(request.cadence, Cadence::Once { .. })
                || !matches!(request.target, Target::Agent { .. })
                || request.bot_scope.is_some()
                || Uuid::parse_str(failure).is_err()
            {
                return Err(Error::Invalid);
            }
            if self.records.iter().any(|schedule| {
                schedule.status != Status::Completed
                    && schedule.quota_failure_id.as_ref() == Some(failure)
            }) {
                return Err(Error::Conflict);
            }
        }
        if let Some(root) = &request.bot_scope {
            validate_workspace_id(root)?;
        }
        validate_trigger(&request.cadence, request.start_at, now)?;
        if request.start_at.is_some_and(|at| at < now) {
            return Err(Error::Invalid);
        }
        let next = first_trigger(&request.cadence, request.start_at, now)?;
        let immediate = request.run_on_create.unwrap_or(
            request.start_at.is_none() && matches!(request.cadence, Cadence::Every { .. }),
        );
        let next = if immediate { now } else { next };
        if request.expires_at.is_some_and(|at| at <= now || at <= next)
            || (request.start_at.is_some() && request.run_on_create == Some(true))
            || (matches!(request.cadence, Cadence::Once { .. })
                && request.run_on_create == Some(true))
        {
            return Err(Error::Invalid);
        }
        if self.records.len() >= 1024 {
            return Err(Error::Conflict);
        }
        let record = Schedule {
            id: Uuid::new_v4().to_string(),
            workspace_id: Some(request.workspace_id),
            quota_failure_id: request.quota_failure_id,
            bot_scope: request.bot_scope,
            bot_conversation: request.bot_conversation,
            name: normalize_name(request.name),
            prompt: request.prompt.trim().to_owned(),
            cadence: request.cadence,
            start_at: request.start_at,
            target: request.target,
            status: Status::Active,
            created_at: now,
            updated_at: now,
            next_run_at: Some(next),
            last_run_at: None,
            paused_at: None,
            expires_at: request.expires_at,
            max_runs: request.max_runs,
            runs: vec![],
        };
        let value = json!({"schedule":summary(&record),"error":null});
        self.records.push(record);
        self.commit(|records| {
            records.pop();
        })?;
        Ok(value)
    }
    fn replace(&mut self, record: Schedule) -> Result<(), Error> {
        let index = self
            .records
            .iter()
            .position(|s| s.id == record.id)
            .ok_or(Error::NotFound)?;
        let previous = std::mem::replace(&mut self.records[index], record);
        self.commit(|records| records[index] = previous)
    }
    fn update(&mut self, params: &Value, now: DateTime<Utc>) -> Result<Value, Error> {
        let record = self.preview_update(params, now)?;
        self.replace(record.clone())?;
        Ok(json!({"schedule":record,"error":null}))
    }
    pub(crate) fn preview_update(
        &self,
        params: &Value,
        now: DateTime<Utc>,
    ) -> Result<Schedule, Error> {
        only(
            params,
            &[
                "scheduleId",
                "name",
                "prompt",
                "cadence",
                "newAgentConfig",
                "maxRuns",
                "expiresAt",
                "workspaceId",
                "target",
                "startAt",
            ],
        )?;
        let mut record = self.inspect(params["scheduleId"].as_str().ok_or(Error::Invalid)?)?;
        validate_target_update(&record, params)?;
        if let Some(value) = params.get("workspaceId") {
            let id = value.as_str().ok_or(Error::Invalid)?;
            validate_workspace_id(id)?;
            if record
                .workspace_id
                .as_deref()
                .is_some_and(|current| current != id)
            {
                return Err(Error::Invalid);
            }
            record.workspace_id = Some(id.to_owned());
        }
        if let Some(value) = params.get("target") {
            if params.get("newAgentConfig").is_some() {
                return Err(Error::Invalid);
            }
            record.target = serde_json::from_value(value.clone()).map_err(|_| Error::Invalid)?;
        }
        if let Some(value) = params.get("startAt") {
            record.start_at = serde_json::from_value(value.clone()).map_err(|_| Error::Invalid)?;
            if record.start_at.is_some_and(|at| at < now) {
                return Err(Error::Invalid);
            }
        }
        if let Some(value) = params.get("name") {
            record.name =
                normalize_name(serde_json::from_value(value.clone()).map_err(|_| Error::Invalid)?);
        }
        if let Some(value) = params.get("prompt") {
            value
                .as_str()
                .ok_or(Error::Invalid)?
                .trim()
                .clone_into(&mut record.prompt);
        }
        if let Some(value) = params.get("cadence") {
            let mut next: Cadence =
                serde_json::from_value(value.clone()).map_err(|_| Error::Invalid)?;
            if let (Cadence::Cron { timezone: old, .. }, Cadence::Cron { timezone: next, .. }) =
                (&record.cadence, &mut next)
                && next.is_none()
            {
                next.clone_from(old);
            }
            validate_trigger(&next, record.start_at, now)?;
            let at = first_trigger(&next, record.start_at, now)?;
            record.cadence = next;
            record.next_run_at = (record.status == Status::Active).then_some(at);
        }
        if params.get("startAt").is_some() && params.get("cadence").is_none() {
            validate_trigger(&record.cadence, record.start_at, now)?;
            record.next_run_at = (record.status == Status::Active).then_some(first_trigger(
                &record.cadence,
                record.start_at,
                now,
            )?);
        }
        if let Some(value) = params.get("newAgentConfig") {
            patch_new_agent_config(&mut record.target, value)?;
        }
        if let Some(value) = params.get("maxRuns") {
            record.max_runs = serde_json::from_value(value.clone()).map_err(|_| Error::Invalid)?;
        }
        if let Some(value) = params.get("expiresAt") {
            record.expires_at =
                serde_json::from_value(value.clone()).map_err(|_| Error::Invalid)?;
        }
        validate(&record.prompt, &record.target, record.max_runs)?;
        record.updated_at = now;
        Ok(record)
    }
    /// Delete settled continuations and stale reservations, including after a restart.
    /// A registry read error leaves the reservation intact. Never remove a run awaiting settlement.
    pub(crate) fn retire_resumes(
        &mut self,
        now: DateTime<Utc>,
        current: impl Fn(&str, &str) -> Result<bool, Error>,
    ) -> Result<(), Error> {
        let retired: Vec<_> = self
            .records
            .extract_if(.., |record| {
                if completed_resume(record) {
                    return true;
                }
                let (Some(failure), Target::Agent { agent_id }) =
                    (&record.quota_failure_id, &record.target)
                else {
                    return false;
                };
                record.runs.is_empty()
                    && (record.expires_at.is_some_and(|at| at <= now)
                        || matches!(current(agent_id, failure), Ok(false)))
            })
            .collect();
        if retired.is_empty() {
            return Ok(());
        }
        self.commit(|records| records.extend(retired))
    }

    pub(crate) fn due(&mut self, now: DateTime<Utc>) -> Result<Vec<String>, Error> {
        let schedulable = |schedule: &Schedule| {
            schedule.status == Status::Active
                && schedule.next_run_at.is_some()
                && !schedule.runs.iter().any(|r| r.status == RunStatus::Running)
        };
        let mut due = Vec::new();
        let mut expired = false;
        for schedule in self.records.iter().filter(|schedule| schedulable(schedule)) {
            if complete_due(schedule, now) {
                expired = true;
            } else if schedule.next_run_at.is_some_and(|at| at <= now) {
                due.push(schedule.id.clone());
            }
        }
        // Back up only the records that must be committed as completed.
        if expired {
            let mut previous = Vec::new();
            for (index, schedule) in self.records.iter_mut().enumerate() {
                if schedulable(schedule) && complete_due(schedule, now) {
                    previous.push((index, schedule.clone()));
                    complete(schedule, now);
                }
            }
            self.commit(|records| {
                for (index, schedule) in previous {
                    records[index] = schedule;
                }
            })?;
        }
        Ok(due)
    }
    pub(crate) fn begin(
        &mut self,
        id: &str,
        manual: bool,
        now: DateTime<Utc>,
    ) -> Result<(Schedule, String), Error> {
        let mut schedule = self.inspect(id)?;
        if complete_due(&schedule, now) && schedule.status != Status::Completed {
            complete(&mut schedule, now);
            self.replace(schedule)?;
            return Err(Error::Conflict);
        }
        if schedule.status == Status::Completed
            || (!manual && schedule.status != Status::Active)
            || schedule.runs.len() >= 4096
            || schedule.runs.iter().any(|r| r.status == RunStatus::Running)
        {
            return Err(Error::Conflict);
        }
        let run_id = Uuid::new_v4().to_string();
        schedule.runs.push(Run {
            id: run_id.clone(),
            scheduled_for: if manual {
                now
            } else {
                schedule.next_run_at.unwrap_or(now)
            },
            started_at: now,
            ended_at: None,
            status: RunStatus::Running,
            agent_id: None,
            workspace_id: schedule.workspace_id.clone(),
            output: None,
            error: None,
        });
        schedule.updated_at = now;
        self.replace(schedule.clone())?;
        Ok((schedule, run_id))
    }
    pub(crate) fn checkpoint(&mut self, update: &crate::ports::Checkpoint) -> Result<(), Error> {
        let mut schedule = self.inspect(&update.schedule_id)?;
        let run = schedule
            .runs
            .iter_mut()
            .find(|r| r.id == update.run_id && r.status == RunStatus::Running)
            .ok_or(Error::NotFound)?;
        run.agent_id.clone_from(&update.agent_id);
        run.workspace_id.clone_from(&update.workspace_id);
        self.replace(schedule)
    }
    pub(crate) fn finish(
        &mut self,
        id: &str,
        run_id: &str,
        manual: bool,
        outcome: Outcome,
        now: DateTime<Utc>,
    ) -> Result<(), Error> {
        let mut schedule = match self.inspect(id) {
            Ok(s) => s,
            Err(Error::NotFound) => return Ok(()),
            Err(e) => return Err(e),
        };
        let run = schedule
            .runs
            .iter_mut()
            .find(|r| r.id == run_id)
            .ok_or(Error::NotFound)?;
        run.status = if outcome.error.is_some() {
            RunStatus::Failed
        } else {
            RunStatus::Succeeded
        };
        run.ended_at = Some(now);
        if outcome.agent_id.is_some() {
            run.agent_id = outcome.agent_id;
        }
        if outcome.workspace_id.is_some() {
            run.workspace_id = outcome.workspace_id;
        }
        run.output = outcome.output.map(|s| limit_text(&s));
        run.error = outcome.error.map(|s| limit_text(&s));
        schedule.last_run_at = Some(now);
        schedule.updated_at = now;
        if outcome.target_gone || schedule.runs.len() >= 4096 || complete_due(&schedule, now) {
            complete(&mut schedule, now);
        } else if !manual && schedule.status == Status::Active {
            match advance(&schedule.cadence, schedule.next_run_at.unwrap_or(now), now)? {
                Some(at) => schedule.next_run_at = Some(at),
                None => complete(&mut schedule, now),
            }
        }
        self.replace(schedule)
    }
}
/// Returns the next slot after `now`, or `None` when the cadence never fires again.
fn advance(
    cadence: &Cadence,
    anchor: DateTime<Utc>,
    now: DateTime<Utc>,
) -> Result<Option<DateTime<Utc>>, Error> {
    // An in-flight run can finish after an edit/resume has already scheduled a future slot.
    if anchor > now {
        return Ok(Some(anchor));
    }
    if let Cadence::Every { every_ms } = cadence {
        let delta = now.signed_duration_since(anchor).num_milliseconds().max(0);
        let steps = delta
            .checked_div(*every_ms)
            .and_then(|n| n.checked_add(1))
            .ok_or(Error::Invalid)?;
        return anchor
            .checked_add_signed(chrono::Duration::milliseconds(
                steps.checked_mul(*every_ms).ok_or(Error::Invalid)?,
            ))
            .map(Some)
            .ok_or(Error::Invalid);
    }
    cadence::upcoming(cadence, now)
}
/// Schedule fields published by list and state-change replies; run history is omitted.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary<'a> {
    id: &'a str,
    workspace_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bot_scope: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bot_conversation: Option<ConversationId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    quota_failure_id: Option<&'a str>,
    name: Option<&'a str>,
    prompt: &'a str,
    cadence: &'a Cadence,
    start_at: Option<DateTime<Utc>>,
    target: &'a Target,
    status: Status,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    next_run_at: Option<DateTime<Utc>>,
    last_run_at: Option<DateTime<Utc>>,
    paused_at: Option<DateTime<Utc>>,
    expires_at: Option<DateTime<Utc>>,
    max_runs: Option<u64>,
}
fn summary(schedule: &Schedule) -> Summary<'_> {
    Summary {
        id: &schedule.id,
        workspace_id: schedule.workspace_id.as_deref(),
        bot_scope: schedule.bot_scope.as_deref(),
        bot_conversation: schedule.bot_conversation,
        quota_failure_id: schedule.quota_failure_id.as_deref(),
        name: schedule.name.as_deref(),
        prompt: &schedule.prompt,
        cadence: &schedule.cadence,
        start_at: schedule.start_at,
        target: &schedule.target,
        status: schedule.status,
        created_at: schedule.created_at,
        updated_at: schedule.updated_at,
        next_run_at: schedule.next_run_at,
        last_run_at: schedule.last_run_at,
        paused_at: schedule.paused_at,
        expires_at: schedule.expires_at,
        max_runs: schedule.max_runs,
    }
}
fn normalize_name(name: Option<String>) -> Option<String> {
    name.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty())
}
fn completed_resume(schedule: &Schedule) -> bool {
    schedule.quota_failure_id.is_some() && schedule.status == Status::Completed
}
fn complete_due(schedule: &Schedule, now: DateTime<Utc>) -> bool {
    schedule.expires_at.is_some_and(|at| at <= now)
        || (matches!(schedule.cadence, Cadence::Once { .. })
            && schedule
                .runs
                .iter()
                .any(|run| run.status != RunStatus::Running))
        || schedule.max_runs.is_some_and(|max| {
            schedule
                .runs
                .iter()
                .filter(|r| r.status != RunStatus::Running)
                .count() as u64
                >= max
        })
}
fn complete(schedule: &mut Schedule, now: DateTime<Utc>) {
    schedule.status = Status::Completed;
    schedule.next_run_at = None;
    schedule.paused_at = None;
    schedule.updated_at = now;
}
/// The `scheduleId` of a request that names one schedule and nothing else.
///
/// # Errors
/// Returns `Error::Invalid` for other fields or a missing or non-string id.
pub(crate) fn scheduled(params: &Value) -> Result<&str, Error> {
    only(params, &["scheduleId"])?;
    params["scheduleId"].as_str().ok_or(Error::Invalid)
}
pub(crate) fn only(value: &Value, fields: &[&str]) -> Result<(), Error> {
    if !value
        .as_object()
        .is_some_and(|map| map.keys().all(|key| fields.contains(&key.as_str())))
    {
        return Err(Error::Invalid);
    }
    Ok(())
}
fn validate_target_update(record: &Schedule, params: &Value) -> Result<(), Error> {
    // A continuation cannot be repurposed into recurring work or moved to a different Agent.
    if record.quota_failure_id.is_some()
        && (params
            .get("target")
            .is_some_and(|target| target != &json!(record.target))
            || params
                .get("cadence")
                .is_some_and(|cadence| cadence["type"] != "once"))
    {
        return Err(Error::Invalid);
    }
    if ["target", "newAgentConfig", "workspaceId"]
        .iter()
        .any(|field| params.get(field).is_some())
        && record
            .runs
            .iter()
            .any(|run| run.status == RunStatus::Running)
    {
        return Err(Error::Running);
    }
    Ok(())
}

fn validate(prompt: &str, target: &Target, max_runs: Option<u64>) -> Result<(), Error> {
    if prompt.trim().is_empty() || prompt.len() > 64 * 1024 || max_runs == Some(0) {
        return Err(Error::Invalid);
    }
    match target {
        Target::Agent { agent_id } => {
            Uuid::parse_str(agent_id).map_err(|_| Error::Invalid)?;
        }
        Target::NewAgent { config } => {
            only(
                config,
                &[
                    "provider",
                    "cwd",
                    "modeId",
                    "model",
                    "thinkingOptionId",
                    "archiveOnFinish",
                    "isolation",
                    "title",
                    "providerOptions",
                    "featureValues",
                    "systemPrompt",
                    "mcpServers",
                ],
            )?;
            for key in ["provider"] {
                if config[key].as_str().is_none_or(|s| s.trim().is_empty()) {
                    return Err(Error::Invalid);
                }
            }
            for key in ["cwd", "model", "modeId", "thinkingOptionId", "isolation"] {
                if let Some(value) = config.get(key)
                    && value.as_str().is_none_or(|s| s.trim().is_empty())
                {
                    return Err(Error::Invalid);
                }
            }
            if config
                .get("isolation")
                .is_some_and(|v| v != "local" && v != "worktree")
                || config
                    .get("archiveOnFinish")
                    .is_some_and(|v| !v.is_boolean())
            {
                return Err(Error::Invalid);
            }
        }
    }
    Ok(())
}
fn patch_new_agent_config(target: &mut Target, value: &Value) -> Result<(), Error> {
    only(
        value,
        &[
            "provider",
            "cwd",
            "model",
            "modeId",
            "thinkingOptionId",
            "archiveOnFinish",
            "isolation",
        ],
    )?;
    let Target::NewAgent { config } = target else {
        return Err(Error::Invalid);
    };
    for (key, value) in value.as_object().ok_or(Error::Invalid)? {
        if ["model", "modeId", "thinkingOptionId"].contains(&key.as_str())
            && (value.is_null() || value.as_str().is_some_and(|s| s.trim().is_empty()))
        {
            config.as_object_mut().ok_or(Error::Invalid)?.remove(key);
        } else {
            config[key] = value.clone();
        }
    }
    Ok(())
}

fn validate_workspace_id(id: &str) -> Result<(), Error> {
    if id.trim().is_empty() || id.trim() != id || id.len() > 256 {
        return Err(Error::Invalid);
    }
    Ok(())
}
fn validate_trigger(
    cadence: &Cadence,
    start_at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> Result<(), Error> {
    if let Cadence::Once { at } = cadence
        && (*at <= now || start_at.is_some())
    {
        return Err(Error::Invalid);
    }
    cadence::next(cadence, now).map(|_| ())
}
fn first_trigger(
    cadence: &Cadence,
    start_at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> Result<DateTime<Utc>, Error> {
    match cadence {
        Cadence::Every { .. } if start_at.is_some_and(|at| at >= now) => {
            start_at.ok_or(Error::Invalid)
        }
        Cadence::Cron { .. } => cadence::next(
            cadence,
            start_at.map_or(now, |at| {
                at.checked_sub_signed(chrono::Duration::milliseconds(1))
                    .unwrap_or(at)
                    .max(now)
            }),
        ),
        _ => cadence::next(cadence, now),
    }
}
fn limit_text(text: &str) -> String {
    let end = text.floor_char_boundary((64 * 1024).min(text.len()));
    text[..end].to_owned()
}
#[cfg(test)]
pub(crate) mod tests;

#[cfg(test)]
mod storage_tests;
