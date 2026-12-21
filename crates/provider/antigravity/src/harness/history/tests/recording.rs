//! Encode only the existing sanitized Connect recording's allowlisted fields as small protobufs.

use super::fixtures::{Fixture, bytes, database, integer, model_descriptor};
use super::*;

pub(super) fn fixture() -> (Fixture, Value) {
    let live: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/orchestration-native.json"
    ))
    .unwrap();
    let trajectory = &live["trajectory"];
    let root = trajectory["cascadeId"].as_str().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let database = database(directory.path(), root, None);
    database
        .execute(
            "UPDATE trajectory_meta SET trajectory_id=?1",
            [trajectory["trajectoryId"].as_str().unwrap()],
        )
        .unwrap();
    database
        .execute(
            "UPDATE trajectory_metadata_blob SET data=?1",
            [bytes(6, root.as_bytes())],
        )
        .unwrap();
    let reader = reader(directory.path(), root);
    for (index, step) in trajectory["steps"].as_array().unwrap().iter().enumerate() {
        database
            .execute(
                "INSERT INTO steps(idx,metadata) VALUES(?1,?2)",
                params![index, step_metadata(&step["metadata"])],
            )
            .unwrap();
    }
    for (index, generation) in trajectory["generatorMetadata"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        database
            .execute(
                "INSERT INTO gen_metadata(idx,data) VALUES(?1,?2)",
                params![index, generator_metadata(generation)],
            )
            .unwrap();
    }
    for (index, executor) in trajectory["executorMetadatas"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        let data = [
            bytes(9, executor["executionId"].as_str().unwrap().as_bytes()),
            bytes(
                10,
                &bytes(1, &planner(&executor["cascadeConfig"]["plannerConfig"])),
            ),
        ]
        .concat();
        database
            .execute(
                "INSERT INTO executor_metadata(idx,data) VALUES(?1,?2)",
                params![index, data],
            )
            .unwrap();
    }
    (
        Fixture {
            directory,
            database,
            reader,
        },
        live,
    )
}

pub(super) fn reader(directory: &Path, root: &str) -> Reader {
    Reader {
        directory: directory.canonicalize().unwrap(),
        root: root.to_owned(),
        parents: BTreeMap::new(),
        models: Models::parse(&model_descriptor(&[
            (0, "MODEL_UNSPECIFIED"),
            (1537, "MODEL_PLACEHOLDER_M537"),
            (1669, "MODEL_PLACEHOLDER_M669"),
        ]))
        .unwrap(),
        emitted: BTreeSet::new(),
    }
}

fn step_metadata(metadata: &Value) -> Vec<u8> {
    let time =
        chrono::DateTime::parse_from_rfc3339(metadata["createdAt"].as_str().unwrap()).unwrap();
    let timestamp = [
        integer(1, u64::try_from(time.timestamp()).unwrap()),
        integer(2, u64::from(time.timestamp_subsec_nanos())),
    ]
    .concat();
    [
        bytes(12, metadata["executionId"].as_str().unwrap().as_bytes()),
        integer(11, model(&metadata["generatorModel"])),
        bytes(1, &timestamp),
    ]
    .concat()
}

fn generator_metadata(generation: &Value) -> Vec<u8> {
    let chat = &generation["chatModel"];
    let chat = [
        integer(3, model(&chat["model"])),
        bytes(19, chat["responseModel"].as_str().unwrap().as_bytes()),
        bytes(21, chat["modelDisplayName"].as_str().unwrap().as_bytes()),
    ]
    .concat();
    let mut data = [
        bytes(4, generation["executionId"].as_str().unwrap().as_bytes()),
        bytes(1, &chat),
        bytes(3, &planner(&generation["plannerConfig"])),
    ]
    .concat();
    for index in generation["stepIndices"].as_array().unwrap() {
        data.extend(integer(2, index.as_u64().unwrap()));
    }
    data
}

fn planner(config: &Value) -> Vec<u8> {
    let mut data = [
        integer(1, model(&config["planModel"])),
        bytes(
            60,
            &integer(1, model(&config["planExecuteConfig"]["executionModel"])),
        ),
    ]
    .concat();
    if let Some(name) = config["modelName"].as_str() {
        data.extend(bytes(28, name.as_bytes()));
    }
    data
}

fn model(value: &Value) -> u64 {
    match value.as_str() {
        None => 0,
        Some("MODEL_PLACEHOLDER_M537") => 1537,
        Some("MODEL_PLACEHOLDER_M669") => 1669,
        Some(_) => panic!("model missing from the sanitized recording's minimal descriptor"),
    }
}
