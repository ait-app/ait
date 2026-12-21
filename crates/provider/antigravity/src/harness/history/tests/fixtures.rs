//! Small, synthetic protobuf records; no native prompts, descriptors or databases are copied.

use super::*;

pub(super) const ROOT: &str = "10000000-0000-4000-8000-000000000001";
pub(super) const CHILD: &str = "10000000-0000-4000-8000-000000000002";
pub(super) const OTHER: &str = "10000000-0000-4000-8000-000000000003";
pub(super) const TRAJECTORY: &str = "20000000-0000-4000-8000-000000000001";
pub(super) const PRIVATE: &str = "excluded-system-prompt-signature-usage";

pub(super) struct Fixture {
    pub(super) directory: tempfile::TempDir,
    pub(super) database: Connection,
    pub(super) reader: Reader,
}

impl Fixture {
    pub(super) fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let database = database(directory.path(), ROOT, None);
        let reader = Reader {
            directory: directory.path().canonicalize().unwrap(),
            root: ROOT.to_owned(),
            parents: BTreeMap::new(),
            models: Models::parse(&descriptor()).unwrap(),
            emitted: BTreeSet::new(),
        };
        Self {
            directory,
            database,
            reader,
        }
    }

    pub(super) fn step(&self, index: usize, execution: &str, model: u64) {
        let metadata = [
            bytes(12, execution.as_bytes()),
            integer(11, model),
            bytes(1, &integer(1, 1_800_000_000 + index as u64)),
            bytes(9, PRIVATE.as_bytes()),
        ]
        .concat();
        self.database
            .execute(
                "INSERT OR REPLACE INTO steps(idx,metadata,step_payload) VALUES(?1,?2,?3)",
                params![index, metadata, PRIVATE.as_bytes()],
            )
            .unwrap();
    }

    pub(super) fn generation(
        &self,
        row: usize,
        execution: &str,
        indices: &[u64],
        model: u64,
        pair: (u64, u64),
    ) {
        let name = if model == 11 {
            "observed-planner"
        } else {
            "observed-worker"
        };
        let chat = [
            integer(3, model),
            bytes(19, name.as_bytes()),
            bytes(21, name.as_bytes()),
            bytes(99, PRIVATE.as_bytes()),
        ]
        .concat();
        let packed = indices
            .iter()
            .flat_map(|value| varint(*value))
            .collect::<Vec<_>>();
        let config = [integer(1, pair.0), bytes(60, &integer(1, pair.1))].concat();
        let data = [
            bytes(4, execution.as_bytes()),
            bytes(1, &chat),
            bytes(2, &packed),
            bytes(3, &config),
        ]
        .concat();
        self.database
            .execute(
                "INSERT OR REPLACE INTO gen_metadata(idx,data) VALUES(?1,?2)",
                params![row, data],
            )
            .unwrap();
    }

    pub(super) fn executor(&self, row: usize, execution: &str, pair: (u64, u64)) {
        let config = [integer(1, pair.0), bytes(60, &integer(1, pair.1))].concat();
        let data = [
            bytes(9, execution.as_bytes()),
            bytes(10, &bytes(1, &config)),
        ]
        .concat();
        self.database
            .execute(
                "INSERT OR REPLACE INTO executor_metadata(idx,data) VALUES(?1,?2)",
                params![row, data],
            )
            .unwrap();
    }

    pub(super) fn orchestration(&self) {
        for (index, execution, model) in [
            (0, "plan", 0),
            (1, "plan", 11),
            (2, "work", 0),
            (3, "work", 12),
            (4, "return", 0),
            (5, "return", 11),
        ] {
            self.step(index, execution, model);
        }
        self.generation(0, "plan", &[1], 11, (11, 12));
        self.generation(1, "work", &[3], 12, (12, 12));
        self.generation(2, "return", &[5], 11, (11, 12));
        self.executor(0, "plan", (11, 12));
        self.executor(1, "work", (12, 12));
        self.executor(2, "return", (11, 12));
    }
}

pub(super) fn database(directory: &Path, id: &str, parent: Option<&str>) -> Connection {
    let connection = Connection::open(directory.join(format!("{id}.db"))).unwrap();
    connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA user_version=1;
        CREATE TABLE trajectory_meta(trajectory_id TEXT PRIMARY KEY,cascade_id TEXT,trajectory_type INTEGER,source INTEGER);
        CREATE TABLE trajectory_metadata_blob(id TEXT PRIMARY KEY,data BLOB);
        CREATE TABLE steps(idx INTEGER PRIMARY KEY,metadata BLOB,step_payload BLOB);
        CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB,size INTEGER);
        CREATE TABLE executor_metadata(idx INTEGER PRIMARY KEY,data BLOB);").unwrap();
    connection
        .execute(
            "INSERT INTO trajectory_meta VALUES(?1,?2,0,17)",
            params![TRAJECTORY, id],
        )
        .unwrap();
    let mut metadata = bytes(6, ROOT.as_bytes());
    if let Some(parent) = parent {
        metadata.extend(bytes(5, parent.as_bytes()));
    }
    connection
        .execute(
            "INSERT INTO trajectory_metadata_blob VALUES('metadata',?1)",
            [metadata],
        )
        .unwrap();
    connection
}

pub(super) fn descriptor() -> Vec<u8> {
    model_descriptor(&[
        (0, "MODEL_UNSPECIFIED"),
        (11, "MODEL_PLANNER"),
        (12, "MODEL_WORKER"),
    ])
}

pub(super) fn model_descriptor(values: &[(u64, &str)]) -> Vec<u8> {
    let mut model = bytes(1, b"Model");
    for (number, name) in values {
        model.extend(bytes(
            2,
            &[bytes(1, name.as_bytes()), integer(2, *number)].concat(),
        ));
    }
    bytes(5, &model)
}

pub(super) fn bytes(field: u64, value: &[u8]) -> Vec<u8> {
    [
        varint((field << 3) | 2),
        varint(value.len() as u64),
        value.to_vec(),
    ]
    .concat()
}

pub(super) fn integer(field: u64, value: u64) -> Vec<u8> {
    [varint(field << 3), varint(value)].concat()
}

fn varint(mut value: u64) -> Vec<u8> {
    let mut bytes = Vec::new();
    while value >= 0x80 {
        bytes.push((value & 0x7f) as u8 | 0x80);
        value >>= 7;
    }
    bytes.push(u8::try_from(value).unwrap());
    bytes
}
