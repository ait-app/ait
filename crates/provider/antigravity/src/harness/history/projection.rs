//! Extract only identity, timestamp and model facts; prompts, signatures and usage never escape.

use chrono::{DateTime, SecondsFormat};
use serde_json::{Map, Value, json};

use super::models::Models;
use super::wire::Message;
use super::{Error, Result};

pub(super) fn identity(bytes: &[u8], root: &str, parent: Option<&str>) -> Result<()> {
    let value = Message(bytes);
    let actual_root = value.text(6, 128)?;
    let actual_parent = value.text(5, 128)?;
    if actual_root.as_deref() != Some(root) || actual_parent.as_deref() != parent {
        return Err(Error::Rejected);
    }
    Ok(())
}

pub(super) fn step(bytes: &[u8], models: &Models) -> Result<Value> {
    let value = Message(bytes);
    let mut metadata = Map::new();
    text(&mut metadata, "executionId", value.text(12, 128)?);
    text(
        &mut metadata,
        "generatorModel",
        models.get(value.integer(11)?)?.map(str::to_owned),
    );
    if let Some(timestamp) = value.bytes(1)? {
        let timestamp = Message(timestamp);
        let seconds =
            i64::try_from(timestamp.integer(1)?.unwrap_or(0)).map_err(|_| Error::Failed)?;
        let nanos = u32::try_from(timestamp.integer(2)?.unwrap_or(0)).map_err(|_| Error::Failed)?;
        let time = DateTime::from_timestamp(seconds, nanos).ok_or(Error::Failed)?;
        metadata.insert(
            "createdAt".into(),
            json!(time.to_rfc3339_opts(SecondsFormat::AutoSi, true)),
        );
    }
    Ok(json!({"metadata":metadata}))
}

pub(super) fn generation(bytes: &[u8], models: &Models) -> Result<Value> {
    let value = Message(bytes);
    let chat = value.message(1)?;
    let mut result = Map::new();
    text(&mut result, "executionId", value.text(4, 128)?);
    let mut model = Map::new();
    text(
        &mut model,
        "model",
        models.get(chat.integer(3)?)?.map(str::to_owned),
    );
    text(&mut model, "responseModel", chat.text(19, 512)?);
    text(&mut model, "modelDisplayName", chat.text(21, 512)?);
    result.insert("chatModel".into(), Value::Object(model));
    result.insert("stepIndices".into(), json!(value.indices(2)?));
    result.insert("plannerConfig".into(), planner(value.message(3)?, models)?);
    Ok(Value::Object(result))
}

pub(super) fn executor(bytes: &[u8], models: &Models) -> Result<Value> {
    let value = Message(bytes);
    let mut result = Map::new();
    text(&mut result, "executionId", value.text(9, 128)?);
    result.insert(
        "cascadeConfig".into(),
        json!({"plannerConfig":planner(value.message(10)?.message(1)?, models)?}),
    );
    Ok(Value::Object(result))
}

fn planner(value: Message<'_>, models: &Models) -> Result<Value> {
    let mut config = Map::new();
    text(
        &mut config,
        "planModel",
        models.get(value.integer(1)?)?.map(str::to_owned),
    );
    text(&mut config, "modelName", value.text(28, 512)?);
    if let Some(executor) = models.get(value.message(60)?.integer(1)?)? {
        config.insert(
            "planExecuteConfig".into(),
            json!({"executionModel":executor}),
        );
    }
    Ok(Value::Object(config))
}

fn text(object: &mut Map<String, Value>, key: &str, value: Option<String>) {
    if let Some(value) = value {
        object.insert(key.to_owned(), Value::String(value));
    }
}
