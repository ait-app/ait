//! Bounded schedule actor: disk operations run on a dedicated thread, not the WebSocket reactor.

/// Client methods implemented by this component; consumed by capability discovery.
pub(crate) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("schedule.create.request"),
    MethodSpec::request("schedule.list.request").read(GuestTarget::HostOperator),
    MethodSpec::request("schedule.inspect.request").read(GuestTarget::HostOperator),
    MethodSpec::request("schedule.logs.request").read(GuestTarget::HostOperator),
    MethodSpec::request("schedule.update.request"),
    MethodSpec::request("schedule.pause.request"),
    MethodSpec::request("schedule.resume.request"),
    MethodSpec::request("schedule.delete.request"),
    MethodSpec::request("schedule.run_once.request"),
    MethodSpec::request("schedule.run_once.start.request"),
];

use std::{
    fmt,
    sync::{Arc, Mutex},
    thread::JoinHandle,
    time::Duration,
};

use chrono::Utc;
use domain::storage::schedule::Error;
use model::methods::{GuestTarget, MethodSpec};
use model::storage::schedule::Store;
use serde_json::{Value, json};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinSet,
};
use tokio_util::sync::CancellationToken;

use crate::engine::{Engine, scheduled};
use crate::ports::{Checkpoint, Outcome, Progress, Runner};
use crate::protocol::{Create, Operation};

type Reply = oneshot::Sender<Result<Value, Error>>;

/// How long after an occurrence ended a restarted worker reports it again.
///
/// A settlement saved while the daemon stopped, or just before a crash, may never have reached
/// the runner's observer; reporting it again on start delivers it. The daemon's Bot
/// notifications replay Agent attention over the same 15 minutes and dedupe by run id.
const REOFFER_WINDOW: chrono::TimeDelta = chrono::TimeDelta::minutes(15);
enum Command {
    Request(Operation, Value, Reply),
}
struct Worker {
    sender: mpsc::Sender<Command>,
    cancel: CancellationToken,
    thread: Mutex<Option<JoinHandle<()>>>,
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}
/// Cloneable, bounded owner of persistent schedules and running occurrences.
#[derive(Clone)]
pub struct Schedules(Arc<Worker>);
impl fmt::Debug for Schedules {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Schedules").finish_non_exhaustive()
    }
}
impl Schedules {
    /// Open state, recover interrupted runs, report the occurrences that ended within
    /// [`REOFFER_WINDOW`] to the runner again, and start the one-second scheduler.
    /// # Errors
    /// Returns storage or worker initialization failures.
    pub fn spawn(store: Box<dyn Store>, runner: Arc<dyn Runner>) -> Result<Self, Error> {
        let now = Utc::now();
        let engine = Engine::open(store, now)?;
        for (id, run_id) in engine.ended_since(now - REOFFER_WINDOW) {
            report(&engine, runner.as_ref(), &id, &run_id);
        }
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| Error::Storage)?;
        let (sender, receiver) = mpsc::channel(64);
        let cancel = CancellationToken::new();
        let stop = cancel.clone();
        let thread = std::thread::Builder::new()
            .name("schedule".into())
            .spawn(move || runtime.block_on(serve(engine, runner, receiver, stop)))
            .map_err(|_| Error::Storage)?;
        Ok(Self(Arc::new(Worker {
            sender,
            cancel,
            thread: Mutex::new(Some(thread)),
        })))
    }
    /// Execute one schedule request without holding the scheduler lane during a run.
    ///
    /// [`Operation::RunOnce`] resolves once the occurrence has settled, [`Operation::StartRun`] once
    /// it is recorded as running.
    ///
    /// # Arguments
    /// * `operation` - The decoded request.
    /// * `params` - Request parameters.
    ///
    /// # Errors
    /// Returns admission, validation, storage, or missing-schedule errors.
    pub async fn execute(&self, operation: Operation, params: Value) -> Result<Value, Error> {
        if self.0.cancel.is_cancelled() {
            return Err(Error::Conflict);
        }
        let (reply, receive) = oneshot::channel();
        self.0
            .sender
            .try_send(Command::Request(operation, params, reply))
            .map_err(|_| Error::Conflict)?;
        receive.await.map_err(|_| Error::Storage)?
    }
    /// Stop admission and cancel accepted runs. Joining remains asynchronous.
    pub fn stop(&self) {
        self.0.cancel.cancel();
    }
    /// Cancel accepted runs, settle their records and join the worker.
    /// # Errors
    /// Returns an error if the worker panicked or failed to acknowledge shutdown.
    pub async fn shutdown(&self) -> Result<(), Error> {
        self.stop();
        let thread = self.0.thread.lock().map_err(|_| Error::Storage)?.take();
        if let Some(thread) = thread {
            tokio::task::spawn_blocking(move || thread.join())
                .await
                .map_err(|_| Error::Storage)?
                .map_err(|_| Error::Storage)?;
        }
        Ok(())
    }
}
struct Finished {
    id: String,
    run_id: String,
    manual: bool,
    outcome: Outcome,
    reply: Option<Reply>,
}
/// Who asked for an occurrence, and when to answer them.
enum Trigger {
    /// The cadence; nobody waits for an answer.
    Automatic,
    /// A manual run answered once the occurrence is recorded as running.
    Start(Reply),
    /// A manual run answered once the occurrence has settled.
    Settle(Reply),
}
impl Trigger {
    /// Answer a manual run that was not admitted.
    fn refuse(self, error: Error) {
        if let Self::Start(reply) | Self::Settle(reply) = self {
            let _ = reply.send(Err(error));
        }
    }
}
fn launch(
    engine: &mut Engine,
    jobs: &mut JoinSet<Finished>,
    runner: &Arc<dyn Runner>,
    cancel: &CancellationToken,
    progress: &mpsc::Sender<Checkpoint>,
    input: (String, Trigger),
) {
    let (id, trigger) = input;
    if jobs.len() >= 16 {
        trigger.refuse(Error::Conflict);
        return;
    }
    let manual = !matches!(trigger, Trigger::Automatic);
    match engine.begin(&id, manual, Utc::now()) {
        Ok((schedule, run_id)) => {
            let reply = match trigger {
                Trigger::Automatic => None,
                Trigger::Start(reply) => {
                    let _ = reply.send(Ok(json!({"schedule":schedule,"error":null})));
                    None
                }
                Trigger::Settle(reply) => Some(reply),
            };
            let runner = runner.clone();
            let cancel = cancel.child_token();
            let progress = Progress {
                sender: progress.clone(),
                schedule_id: id.clone(),
                run_id: run_id.clone(),
            };
            jobs.spawn(async move {
                // The inner task converts a panicking host runner into a durable failed occurrence.
                let key = run_id.clone();
                let stop = cancel.clone();
                let job =
                    tokio::spawn(async move { runner.run(schedule, key, progress, stop).await });
                let outcome = match job.await {
                    Ok(result) => result,
                    Err(_) => Outcome {
                        error: Some("Schedule runner failed".into()),
                        ..Outcome::default()
                    },
                };
                Finished {
                    id,
                    run_id,
                    manual,
                    outcome,
                    reply,
                }
            });
        }
        Err(error) => trigger.refuse(error),
    }
}
/// Hand saved occurrence `run_id` of schedule `id` to the runner's settlement observer.
fn report(engine: &Engine, runner: &dyn Runner, id: &str, run_id: &str) {
    if let Ok(schedule) = engine.find(id)
        && let Some(run) = schedule.runs.iter().find(|run| run.id == run_id)
    {
        runner.settled(schedule, run);
    }
}
fn settle(
    engine: &mut Engine,
    runner: &dyn Runner,
    mut finished: Finished,
) -> Result<(), Box<Finished>> {
    if engine
        .finish(
            &finished.id,
            &finished.run_id,
            finished.manual,
            finished.outcome.clone(),
            Utc::now(),
        )
        .is_err()
    {
        return Err(Box::new(finished));
    }
    report(engine, runner, &finished.id, &finished.run_id);
    if let Some(reply) = finished.reply.take() {
        let _ = reply.send(
            engine
                .inspect(&finished.id)
                .map(|schedule| json!({"schedule":schedule,"error":null})),
        );
    }
    Ok(())
}
struct PreparedRequest {
    operation: Operation,
    params: Result<Value, Error>,
    reply: Reply,
    revision: Option<(String, chrono::DateTime<Utc>)>,
}
fn prepare_binding(
    engine: &Engine,
    operation: Operation,
    params: &Value,
) -> Result<Option<(String, domain::schedule::Target)>, Error> {
    match operation {
        Operation::Create => {
            let request: Create =
                serde_json::from_value(params.clone()).map_err(|_| Error::Invalid)?;
            Ok(Some((request.workspace_id, request.target)))
        }
        Operation::Update => {
            let record = engine.preview_update(params, Utc::now())?;
            if ["target", "newAgentConfig", "workspaceId"]
                .iter()
                .any(|field| params.get(field).is_some())
            {
                Ok(record.workspace_id.map(|id| (id, record.target)))
            } else {
                Ok(None)
            }
        }
        Operation::List
        | Operation::Inspect
        | Operation::Logs
        | Operation::Pause
        | Operation::Resume
        | Operation::Delete
        | Operation::RunOnce
        | Operation::StartRun => Ok(None),
    }
}
async fn resolve_params(
    runner: &Arc<dyn Runner>,
    mut params: Value,
    binding: (String, domain::schedule::Target),
) -> Result<Value, Error> {
    let target = tokio::time::timeout(Duration::from_secs(5), runner.resolve(binding.0, binding.1))
        .await
        .map_err(|_| Error::Conflict)??;
    if let Some(failure) = params["quotaFailureId"].as_str() {
        let domain::schedule::Target::Agent { agent_id } = &target else {
            return Err(Error::Invalid);
        };
        if !runner.awaits_quota_resume(agent_id, failure)? {
            return Err(Error::Conflict);
        }
    }
    params["target"] = serde_json::to_value(target).map_err(|_| Error::Invalid)?;
    params
        .as_object_mut()
        .ok_or(Error::Invalid)?
        .remove("newAgentConfig");
    Ok(params)
}
fn accept_request(
    engine: &mut Engine,
    runner: &Arc<dyn Runner>,
    validations: &mut JoinSet<PreparedRequest>,
    request: (Operation, Value, Reply),
) {
    let (operation, params, reply) = request;
    match prepare_binding(engine, operation, &params) {
        Ok(Some(binding)) if validations.len() < 8 => {
            let revision = if operation == Operation::Update {
                match params["scheduleId"]
                    .as_str()
                    .ok_or(Error::Invalid)
                    .and_then(|id| engine.inspect(id))
                {
                    Ok(record) => Some((record.id, record.updated_at)),
                    Err(error) => {
                        let _ = reply.send(Err(error));
                        return;
                    }
                }
            } else {
                None
            };
            let runner = runner.clone();
            validations.spawn(async move {
                PreparedRequest {
                    operation,
                    params: resolve_params(&runner, params, binding).await,
                    reply,
                    revision,
                }
            });
        }
        Ok(Some(_)) => {
            let _ = reply.send(Err(Error::Conflict));
        }
        Ok(None) => {
            let _ = reply.send(engine.request(operation, params, Utc::now()));
        }
        Err(error) => {
            let _ = reply.send(Err(error));
        }
    }
}
fn apply_prepared(engine: &mut Engine, prepared: PreparedRequest) {
    let result = prepared.params.and_then(|params| {
        if let Some((id, revision)) = prepared.revision
            && engine.inspect(&id)?.updated_at != revision
        {
            return Err(Error::Conflict);
        }
        engine.request(prepared.operation, params, Utc::now())
    });
    let _ = prepared.reply.send(result);
}
async fn serve(
    mut engine: Engine,
    runner: Arc<dyn Runner>,
    mut receiver: mpsc::Receiver<Command>,
    cancel: CancellationToken,
) {
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let (progress, mut updates) = mpsc::channel::<Checkpoint>(64);
    let mut jobs = JoinSet::new();
    let mut validations = JoinSet::new();
    let mut pending = Vec::new();
    loop {
        tokio::select! {
            ()=cancel.cancelled()=>break,
            Some(update)=updates.recv()=>{let result=engine.checkpoint(&update);let _=update.reply.send(result);},
            command=receiver.recv()=>match command {
                Some(Command::Request(operation @ (Operation::RunOnce | Operation::StartRun),params,reply))=>{
                    match scheduled(&params).map(str::to_owned) {
                        Ok(id) if pending.iter().any(|finished: &Finished| finished.id == id) => { let _ = reply.send(Err(Error::Storage)); },
                        Ok(id)=>launch(&mut engine,&mut jobs,&runner,&cancel,&progress,(id,if operation == Operation::StartRun { Trigger::Start(reply) } else { Trigger::Settle(reply) })),
                        Err(error)=>{let _=reply.send(Err(error));}
                    }
                },
                Some(Command::Request(operation,params,reply))=>{
                    accept_request(&mut engine, &runner, &mut validations, (operation, params, reply));
                },
                None=>break,
            },
            Some(result) = validations.join_next(), if !validations.is_empty() => { if let Ok(prepared) = result { apply_prepared(&mut engine, prepared); } },
            Some(result)=jobs.join_next(),if !jobs.is_empty()=>{if let Ok(finished)=result&& let Err(finished)=settle(&mut engine,runner.as_ref(),finished){pending.push(*finished);}},
            _=tick.tick()=>{
                pending=pending.into_iter().filter_map(|finished|settle(&mut engine,runner.as_ref(),finished).err().map(|entry|*entry)).collect();
                // A run that cannot be persisted holds back only its own schedule: `due`
                // and `begin` already refuse a schedule with a running occurrence.
                let now = Utc::now();
                let _ = engine.retire_resumes(now, |agent, failure| runner.awaits_quota_resume(agent, failure));
                if let Ok(due)=engine.due(now){for id in due {launch(&mut engine,&mut jobs,&runner,&cancel,&progress,(id,Trigger::Automatic));}}
            }
        }
    }
    cancel.cancel();
    drop(validations);
    let drained = async {
        while !jobs.is_empty() {
            tokio::select! {
                Some(update)=updates.recv()=>{let result=engine.checkpoint(&update);let _=update.reply.send(result);},
                Some(result)=jobs.join_next()=>{if let Ok(finished)=result&& let Err(finished)=settle(&mut engine,runner.as_ref(),finished){pending.push(*finished);}}
            }
        }
    };
    let _ = tokio::time::timeout(Duration::from_secs(5), drained).await;
    jobs.abort_all();
    for finished in pending {
        let _ = settle(&mut engine, runner.as_ref(), finished);
    }
}
#[cfg(test)]
mod tests;
