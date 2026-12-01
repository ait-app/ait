//! Project native execution/model facts without interpreting response text or counting usage.

mod handoffs;

use std::collections::{BTreeMap, BTreeSet};

use chrono::{SecondsFormat, Utc};
use serde_json::{Value, json};

const MAX_STEPS: u64 = 4096;
const MAX_EXECUTIONS: usize = 256;
const MAX_FIELD_BYTES: usize = 512;

/// Model observation for one verified native conversation, independent of ACP turn ownership.
#[derive(Debug, Default)]
pub(super) struct Observation {
    conversation: Option<String>,
    trajectory: Option<String>,
    steps: BTreeMap<u64, Step>,
    generations: BTreeMap<u64, Generation>,
    pairs: BTreeMap<String, Option<Pair>>,
    availability: Availability,
    published: Option<Value>,
    handoffs: BTreeSet<String>,
    handoffs_dirty: bool,
    executions: BTreeMap<String, Execution>,
    roles_dirty: bool,
    facts_dirty: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
enum Availability {
    #[default]
    Observing,
    Unknown,
    Exhausted,
}

#[derive(Debug, Default)]
struct Execution {
    range: Option<(u64, u64)>,
    timestamp: Option<(u64, String)>,
    role: Option<String>,
    dirty: bool,
}

#[derive(Debug)]
struct Step {
    execution: String,
    model: Option<String>,
    created_at: Option<String>,
    conflicting: bool,
}

#[derive(Clone, Debug, PartialEq)]
struct Model {
    id: String,
    label: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
struct Generation {
    execution: String,
    native_model: String,
    model: Model,
}

#[derive(Debug)]
struct Pair {
    planner: String,
    planner_name: Option<String>,
    executor: String,
    conflicting: bool,
}

impl Observation {
    /// Consume a verified Connect update or trajectory snapshot, returning only changed facts.
    /// Unrelated conversations and unaligned generator metadata cannot replace current execution.
    pub(super) fn update(&mut self, value: &Value) -> Option<Value> {
        if self.availability == Availability::Exhausted {
            return None;
        }
        let snapshot = value.get("trajectory");
        let update = value.get("update").unwrap_or(value);
        let source = snapshot.unwrap_or(update);
        let conversation = text(
            source,
            if snapshot.is_some() {
                "cascadeId"
            } else {
                "conversationId"
            },
        );
        if let Some(conversation) = conversation
            && self
                .conversation
                .as_deref()
                .is_some_and(|known| known != conversation)
        {
            return None;
        }
        if !self.fields_fit(&[
            &source["cascadeId"],
            &source["conversationId"],
            &source["trajectoryId"],
        ]) {
            return self.publish();
        }
        if let Some(conversation) = conversation {
            self.conversation
                .get_or_insert_with(|| conversation.to_owned());
        }
        self.bind_trajectory(text(source, "trajectoryId"));
        let previous_step = self.steps.last_key_value().map(|(index, _)| *index);
        let mut touched = None;
        if let Some(snapshot) = snapshot {
            for (index, step) in array(snapshot, "steps").iter().enumerate() {
                self.step(index as u64, step, &mut touched);
            }
            for generation in array(snapshot, "generatorMetadata") {
                self.generation(generation, &mut touched);
            }
            for executor in array(snapshot, "executorMetadatas") {
                self.executor(executor);
            }
        } else {
            let trajectory = &update["mainTrajectoryUpdate"];
            for (index, step) in indexed(&trajectory["stepsUpdate"], "steps") {
                self.step(index, step, &mut touched);
            }
            for (_, generation) in indexed(
                &trajectory["generatorMetadatasUpdate"],
                "generatorMetadatas",
            ) {
                self.generation(generation, &mut touched);
            }
            for (_, executor) in
                indexed(&trajectory["executorMetadatasUpdate"], "executorMetadatas")
            {
                self.executor(executor);
            }
            self.executor(&update["executorMetadata"]);
        }
        if self.availability != Availability::Exhausted
            && touched.is_some_and(|index| previous_step.is_none_or(|previous| index >= previous))
        {
            self.facts_dirty |= self.availability == Availability::Unknown;
            self.availability = Availability::Observing;
        }
        self.publish()
    }

    /// Invalidate current execution after observation loss, retaining verified configuration.
    pub(super) fn unknown(&mut self) -> Option<Value> {
        if self.availability == Availability::Observing {
            self.facts_dirty = true;
            self.availability = Availability::Unknown;
        }
        self.publish()
    }

    fn bind_trajectory(&mut self, trajectory: Option<&str>) {
        let Some(trajectory) = trajectory else { return };
        if self
            .trajectory
            .as_deref()
            .is_some_and(|known| known != trajectory)
        {
            self.steps.clear();
            self.generations.clear();
            self.pairs.clear();
            self.handoffs.clear();
            self.executions.clear();
            self.handoffs_dirty = true;
            self.facts_dirty = true;
            self.availability = Availability::Unknown;
        }
        self.trajectory = Some(trajectory.to_owned());
    }

    fn admit(&mut self, execution: &str) -> bool {
        if self.availability == Availability::Exhausted {
            return false;
        }
        if self.executions.contains_key(execution) {
            return true;
        }
        if execution.len() > MAX_FIELD_BYTES || self.executions.len() >= MAX_EXECUTIONS {
            self.exhaust();
            return false;
        }
        self.executions.entry(execution.to_owned()).or_default();
        true
    }

    fn fields_fit(&mut self, values: &[&Value]) -> bool {
        if values.iter().any(|value| {
            value
                .as_str()
                .is_some_and(|value| value.len() > MAX_FIELD_BYTES)
        }) {
            self.exhaust();
        }
        self.availability != Availability::Exhausted
    }

    fn index_fits(&mut self, index: u64) -> bool {
        if index >= MAX_STEPS {
            self.exhaust();
        }
        self.availability != Availability::Exhausted
    }

    fn changed(&mut self, execution: &str, changed: bool) {
        if changed && self.availability != Availability::Exhausted {
            self.facts_dirty = true;
            self.handoffs_dirty = true;
            if let Some(execution) = self.executions.get_mut(execution) {
                execution.dirty = true;
            }
        }
    }

    /// Exhaustion disables this observer for its lifetime, without failing the ACP writer.
    fn exhaust(&mut self) {
        if self.availability == Availability::Exhausted {
            return;
        }
        self.availability = Availability::Exhausted;
        self.facts_dirty = true;
        self.handoffs_dirty = false;
        self.roles_dirty = false;
        // Retain one verified identity if the first snapshot has not yet been published.
        let last = self.steps.pop_last();
        self.steps.clear();
        self.steps.extend(last);
        self.generations.clear();
        self.pairs.clear();
        self.executions.clear();
        self.handoffs.clear();
    }

    fn step(&mut self, index: u64, value: &Value, touched: &mut Option<u64>) {
        let metadata = &value["metadata"];
        let Some(execution) = text(metadata, "executionId") else {
            return;
        };
        if !self.admit(execution)
            || !self.fields_fit(&[&metadata["generatorModel"], &metadata["createdAt"]])
            || !self.index_fits(index)
        {
            return;
        }
        let model = model_key(&metadata["generatorModel"]);
        let mut changed = !self.steps.contains_key(&index);
        let entry = self.steps.entry(index).or_insert_with(|| Step {
            execution: execution.to_owned(),
            model: None,
            created_at: None,
            conflicting: false,
        });
        // One trajectory index cannot safely describe two executions.
        if entry.execution != execution {
            changed |= !entry.conflicting;
            entry.conflicting = true;
            let original = entry.execution.clone();
            self.changed(&original, changed);
            return;
        }
        if entry.model.is_some() && model.is_some() && entry.model != model {
            changed |= !entry.conflicting;
            entry.conflicting = true;
        } else if model.is_some() {
            changed |= entry.model != model;
            entry.model = model;
        }
        if entry.created_at.is_none() {
            entry.created_at = text(metadata, "createdAt")
                .filter(|time| chrono::DateTime::parse_from_rfc3339(time).is_ok())
                .map(str::to_owned);
            changed |= entry.created_at.is_some();
        }
        let boundary = self
            .executions
            .get_mut(execution)
            .expect("admitted execution");
        let range = boundary.range.get_or_insert((index, index));
        range.0 = range.0.min(index);
        range.1 = range.1.max(index);
        if entry.model.is_some()
            && let Some(timestamp) = &entry.created_at
            && boundary
                .timestamp
                .as_ref()
                .is_none_or(|(known, _)| index < *known)
        {
            boundary.timestamp = Some((index, timestamp.clone()));
        }
        self.changed(execution, changed);
        *touched = Some(touched.unwrap_or(index).max(index));
    }

    fn generation(&mut self, value: &Value, touched: &mut Option<u64>) {
        let Some(execution) = text(value, "executionId") else {
            return;
        };
        if !self.admit(execution) {
            return;
        }
        self.pair(execution, &value["plannerConfig"]);
        let chat = &value["chatModel"];
        if !self.fields_fit(&[
            &chat["model"],
            &chat["responseModel"],
            &chat["modelDisplayName"],
        ]) {
            return;
        }
        let Some(native_model) = model_key(&chat["model"]) else {
            return;
        };
        let generation = Generation {
            execution: execution.to_owned(),
            model: Model {
                id: text(chat, "responseModel")
                    .unwrap_or(&native_model)
                    .to_owned(),
                label: text(chat, "modelDisplayName").map(str::to_owned),
            },
            native_model,
        };
        for index in array(value, "stepIndices").iter().filter_map(Value::as_u64) {
            if !self.index_fits(index) {
                return;
            }
            if self
                .steps
                .get(&index)
                .is_some_and(|step| step.execution != execution)
            {
                continue;
            }
            if self
                .steps
                .get(&index)
                .is_some_and(|step| step.execution == execution)
            {
                *touched = Some(touched.unwrap_or(index).max(index));
            }
            self.changed(execution, self.generations.get(&index) != Some(&generation));
            self.generations.insert(index, generation.clone());
        }
    }

    fn executor(&mut self, value: &Value) {
        if let Some(execution) = text(value, "executionId") {
            self.pair(execution, &value["cascadeConfig"]["plannerConfig"]);
        }
    }

    fn pair(&mut self, execution: &str, config: &Value) {
        if !self.admit(execution)
            || !self.fields_fit(&[
                &config["planModel"],
                &config["modelName"],
                &config["planExecuteConfig"]["executionModel"],
            ])
        {
            return;
        }
        let Some(planner) = model_key(&config["planModel"]) else {
            return;
        };
        let Some(executor) = model_key(&config["planExecuteConfig"]["executionModel"]) else {
            // An explicitly configured ordinary execution ends an earlier orchestration pair.
            let changed = self.pairs.get(execution).is_none_or(Option::is_some);
            self.roles_dirty |= changed;
            self.changed(execution, changed);
            self.pairs.insert(execution.to_owned(), None);
            return;
        };
        // The harness replaces planModel with executionModel inside a worker segment.
        // Equal models do not establish an original role pair, even in PLANNER_RESPONSE steps.
        if planner == executor {
            return;
        }
        if let Some(Some(pair)) = self.pairs.get_mut(execution) {
            let conflict = pair.planner != planner || pair.executor != executor;
            let changed = conflict && !pair.conflicting;
            pair.conflicting |= conflict;
            self.roles_dirty |= changed;
            self.changed(execution, changed);
        } else {
            self.roles_dirty = true;
            self.changed(execution, true);
            self.pairs.insert(
                execution.to_owned(),
                Some(Pair {
                    planner,
                    planner_name: text(config, "modelName").map(str::to_owned),
                    executor,
                    conflicting: false,
                }),
            );
        }
    }

    fn publish(&mut self) -> Option<Value> {
        if !std::mem::take(&mut self.facts_dirty) {
            return None;
        }
        let mut value = self.facts()?;
        if self.published.as_ref() == Some(&value) {
            return None;
        }
        self.published = Some(value.clone());
        value["execution"]["observedAt"] =
            json!(Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true));
        Some(value)
    }

    fn facts(&self) -> Option<Value> {
        if self.availability == Availability::Exhausted {
            let mut previous = self.published.clone().or_else(|| {
                self.steps
                    .last_key_value()
                    .map(|(_, step)| json!({"execution":{"id":step.execution}}))
            })?;
            previous["execution"].as_object_mut()?.remove("model");
            previous["execution"]["role"] = Value::Null;
            previous["execution"]["state"] = json!("unknown");
            return Some(previous);
        }
        let Some((&last_index, _)) = self.steps.last_key_value() else {
            let mut previous = self.published.clone()?;
            previous["execution"].as_object_mut()?.remove("model");
            previous["execution"]["role"] = Value::Null;
            previous["execution"]["state"] = json!("unknown");
            previous.as_object_mut()?.remove("configuration");
            return Some(previous);
        };
        self.facts_at(last_index, self.availability != Availability::Observing)
    }

    fn facts_at(&self, last_index: u64, invalidated: bool) -> Option<Value> {
        let last_step = self.steps.get(&last_index)?;
        let pair = self
            .steps
            .range(..=last_index)
            .map(|(_, step)| step)
            .rev()
            .find_map(|step| self.pairs.get(&step.execution))
            .and_then(Option::as_ref)
            .filter(|pair| !pair.conflicting);
        let mut result =
            json!({"execution":{"id":last_step.execution,"role":null,"state":"unknown"}});
        if let Some(pair) = pair {
            result["configuration"] = json!({
                "planner": self.named_model(&pair.planner, pair.planner_name.as_deref(), last_index),
                "executor": self.named_model(&pair.executor, None, last_index),
                "access":"readonly",
            });
        }
        if invalidated {
            return Some(result);
        }
        for (&index, step) in self
            .steps
            .range(..=last_index)
            .rev()
            .take_while(|(_, step)| step.execution == last_step.execution)
        {
            if step.conflicting {
                break;
            }
            let generation = self.aligned_generation(index, step);
            let Some(native_model) = step
                .model
                .as_deref()
                .or_else(|| generation.map(|item| item.native_model.as_str()))
            else {
                continue;
            };
            if generation.is_some_and(|item| item.native_model != native_model) {
                break;
            }
            let model = generation.map_or_else(
                || self.named_model(native_model, None, index),
                |item| item.model.value(),
            );
            result["execution"]["model"] = model;
            result["execution"]["state"] = json!("current");
            result["execution"]["role"] = match pair {
                Some(pair) if pair.planner == native_model => json!("planner"),
                Some(pair) if pair.executor == native_model => json!("executor"),
                Some(_) | None => Value::Null,
            };
            break;
        }
        Some(result)
    }

    fn aligned_generation(&self, index: u64, step: &Step) -> Option<&Generation> {
        self.generations
            .get(&index)
            .filter(|generation| generation.execution == step.execution)
    }

    fn named_model(&self, native: &str, fallback: Option<&str>, last_index: u64) -> Value {
        let observed =
            self.generations
                .range(..=last_index)
                .rev()
                .find_map(|(&index, generation)| {
                    let step = self.steps.get(&index)?;
                    (generation.native_model == native
                        && generation.execution == step.execution
                        && !step.conflicting
                        && step.model.as_deref().is_none_or(|model| model == native))
                    .then_some(&generation.model)
                });
        observed.map_or_else(|| json!({"id":fallback.unwrap_or(native)}), Model::value)
    }
}

impl Model {
    fn value(&self) -> Value {
        let mut value = json!({"id":self.id});
        if let Some(label) = &self.label {
            value["label"] = json!(label);
        }
        value
    }
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str().filter(|value| !value.is_empty())
}

fn model_key(value: &Value) -> Option<String> {
    match value {
        Value::String(value) if !value.is_empty() && value != "MODEL_UNSPECIFIED" => {
            Some(value.clone())
        }
        Value::Number(value) if value.as_u64().is_some_and(|value| value != 0) => {
            Some(value.to_string())
        }
        Value::Null
        | Value::Bool(_)
        | Value::Number(_)
        | Value::String(_)
        | Value::Array(_)
        | Value::Object(_) => None,
    }
}

fn array<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn indexed<'a>(value: &'a Value, key: &str) -> impl Iterator<Item = (u64, &'a Value)> {
    let indices = array(value, "indices");
    let values = array(value, key);
    indices
        .iter()
        .zip(values)
        .filter_map(move |(index, value)| {
            if indices.len() == values.len() {
                index.as_u64().map(|index| (index, value))
            } else {
                None
            }
        })
}

#[cfg(test)]
mod tests;
