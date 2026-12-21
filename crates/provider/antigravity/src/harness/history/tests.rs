use super::*;

mod fixtures;
mod recording;
use fixtures::{
    CHILD, Fixture, OTHER, PRIVATE, ROOT, TRAJECTORY, bytes, database, descriptor, integer,
};

#[test]
fn committed_wal_restores_only_whitelisted_facts_and_stable_handoffs() {
    let mut fixture = Fixture::new();
    fixture.orchestration();
    assert!(
        fixture
            .directory
            .path()
            .join(format!("{ROOT}.db-wal"))
            .exists()
    );
    let snapshot = fixture.reader.read(ROOT).unwrap();
    assert_eq!(snapshot.update["trajectoryId"], TRAJECTORY);
    let facts = snapshot.orchestration.unwrap();
    assert_eq!(facts["execution"]["state"], "unknown");
    assert!(facts["execution"]["role"].is_null());
    assert!(facts["execution"].get("model").is_none());
    assert_eq!(facts["configuration"]["planner"]["id"], "observed-planner");
    assert_eq!(facts["configuration"]["executor"]["id"], "observed-worker");
    assert_eq!(snapshot.handoffs.len(), 2);
    assert_eq!(snapshot.handoffs[0].item["metadata"]["role"], "executor");
    assert_eq!(
        snapshot.handoffs[0].item["metadata"]["orchestrationStepIndex"],
        2
    );
    assert_eq!(snapshot.handoffs[1].item["metadata"]["role"], "planner");
    assert_eq!(
        snapshot.handoffs[1].item["metadata"]["nativeTrajectoryId"],
        TRAJECTORY
    );
    assert!(!snapshot.update.to_string().contains(PRIVATE));
    assert!(!snapshot.update.to_string().contains("usage"));
    assert_eq!(fixture.reader.read(ROOT).unwrap().handoffs, Vec::new());
}

#[test]
fn late_metadata_and_updates_at_the_same_index_are_read_again() {
    let mut fixture = Fixture::new();
    fixture.step(0, "plan", 11);
    fixture.step(1, "work", 12);
    assert_eq!(fixture.reader.read(ROOT).unwrap().handoffs, Vec::new());
    fixture.generation(0, "plan", &[0], 11, (11, 12));
    fixture.generation(1, "work", &[1], 12, (12, 12));
    let recovered = fixture.reader.read(ROOT).unwrap();
    assert_eq!(recovered.handoffs.len(), 1);
    assert_eq!(recovered.handoffs[0].item["metadata"]["role"], "executor");
    fixture.step(1, "work", 11);
    fixture.generation(1, "work", &[1], 11, (11, 12));
    let corrected = fixture.reader.read(ROOT).unwrap();
    assert_eq!(corrected.handoffs, Vec::new());
    assert_eq!(
        corrected.update["mainTrajectoryUpdate"]["stepsUpdate"]["steps"][1]["metadata"]["generatorModel"],
        "MODEL_PLANNER"
    );
}

#[test]
fn uncommitted_changes_do_not_leak_and_reads_do_not_change_the_store() {
    let mut fixture = Fixture::new();
    fixture.step(0, "plan", 11);
    let before = fixture.reader.read(ROOT).unwrap().update;
    fixture.database.execute_batch("BEGIN IMMEDIATE;").unwrap();
    fixture.step(0, "plan", 12);
    assert_eq!(fixture.reader.read(ROOT).unwrap().update, before);
    fixture.database.execute_batch("ROLLBACK;").unwrap();
    assert_eq!(fixture.reader.read(ROOT).unwrap().update, before);
    assert_eq!(
        fixture
            .database
            .query_row("SELECT count(*) FROM steps", [], |row| row.get::<_, u64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn only_explicit_targets_with_matching_native_ancestry_are_readable() {
    let mut fixture = Fixture::new();
    let child = database(fixture.directory.path(), CHILD, Some(ROOT));
    assert!(matches!(fixture.reader.read(CHILD), Err(Error::Rejected)));
    fixture.reader.parents = targets(
        ROOT,
        &[VerifiedDescendant {
            id: CHILD.into(),
            parent_id: ROOT.into(),
        }],
    )
    .unwrap();
    assert!(fixture.reader.read(CHILD).is_ok());
    child
        .execute(
            "UPDATE trajectory_metadata_blob SET data=?1",
            [[bytes(6, ROOT.as_bytes()), bytes(5, OTHER.as_bytes())].concat()],
        )
        .unwrap();
    assert!(matches!(fixture.reader.read(CHILD), Err(Error::Rejected)));
    fixture
        .database
        .execute("UPDATE trajectory_meta SET cascade_id=?1", [OTHER])
        .unwrap();
    assert!(matches!(fixture.reader.read(ROOT), Err(Error::Rejected)));
    assert!(matches!(
        fixture.reader.read("../outside"),
        Err(Error::Rejected)
    ));
}

#[test]
fn orphan_cycles_duplicate_targets_and_noncanonical_ids_are_rejected() {
    for descendants in [
        vec![VerifiedDescendant {
            id: CHILD.into(),
            parent_id: OTHER.into(),
        }],
        vec![VerifiedDescendant {
            id: CHILD.into(),
            parent_id: CHILD.into(),
        }],
        vec![
            VerifiedDescendant {
                id: CHILD.into(),
                parent_id: ROOT.into(),
            },
            VerifiedDescendant {
                id: CHILD.into(),
                parent_id: ROOT.into(),
            },
        ],
        vec![
            VerifiedDescendant {
                id: CHILD.into(),
                parent_id: OTHER.into(),
            },
            VerifiedDescendant {
                id: OTHER.into(),
                parent_id: CHILD.into(),
            },
        ],
        vec![VerifiedDescendant {
            id: ROOT.into(),
            parent_id: ROOT.into(),
        }],
    ] {
        assert!(targets(ROOT, &descendants).is_err());
    }
    assert!(targets(&ROOT.replace('-', ""), &[]).is_err());
    let linked = targets(
        ROOT,
        &[
            VerifiedDescendant {
                id: OTHER.into(),
                parent_id: CHILD.into(),
            },
            VerifiedDescendant {
                id: CHILD.into(),
                parent_id: ROOT.into(),
            },
        ],
    )
    .unwrap();
    assert_eq!(linked.len(), 2);
}

#[test]
fn unsupported_schema_missing_binary_and_oversized_rows_fail_closed() {
    let mut fixture = Fixture::new();
    assert!(matches!(
        Reader::open(
            &fixture.directory.path().join("missing"),
            fixture.directory.path(),
            ROOT,
            &[]
        ),
        Err(Error::Unavailable)
    ));
    fixture
        .database
        .pragma_update(None, "user_version", 2)
        .unwrap();
    assert!(matches!(fixture.reader.read(ROOT), Err(Error::Unavailable)));
    fixture
        .database
        .pragma_update(None, "user_version", 1)
        .unwrap();
    fixture
        .database
        .execute(
            "INSERT INTO steps(idx,metadata) VALUES(0,zeroblob(?1))",
            [MAX_BLOB + 1],
        )
        .unwrap();
    assert!(matches!(fixture.reader.read(ROOT), Err(Error::Failed)));
    fixture.database.execute("DELETE FROM steps", []).unwrap();
    fixture.step(MAX_ROWS, "plan", 11);
    assert!(matches!(fixture.reader.read(ROOT), Err(Error::Failed)));
}

#[test]
fn sparse_native_indices_are_preserved_and_never_rebased() {
    let mut fixture = Fixture::new();
    fixture.step(17, "plan", 11);
    fixture.generation(0, "plan", &[17], 11, (11, 12));
    let snapshot = fixture.reader.read(ROOT).unwrap();
    assert_eq!(
        snapshot.update["mainTrajectoryUpdate"]["stepsUpdate"]["indices"],
        json!([17])
    );
    assert_eq!(
        snapshot.update["mainTrajectoryUpdate"]["generatorMetadatasUpdate"]["generatorMetadatas"]
            [0]["stepIndices"],
        json!([17])
    );
}

#[test]
fn model_names_come_from_the_descriptor_and_malformed_wire_is_rejected() {
    let models = Models::parse(&descriptor()).unwrap();
    assert_eq!(models.get(Some(11)).unwrap(), Some("MODEL_PLANNER"));
    assert_eq!(models.get(Some(0)).unwrap(), None);
    assert!(models.get(Some(1537)).is_err());
    for data in [
        vec![0],
        vec![10, 4, 1],
        vec![8, 255, 255, 255, 255, 255, 255, 255, 255, 255, 2],
        vec![11],
        [integer(11, 11), integer(11, 12)].concat(),
    ] {
        assert!(projection::step(&data, &models).is_err());
    }
    assert_eq!(
        wire::Message(&[integer(2, 1), integer(2, 2)].concat())
            .indices(2)
            .unwrap(),
        [1, 2]
    );
    assert!(
        wire::Message(&integer(2, MAX_ROWS as u64))
            .indices(2)
            .is_err()
    );
}

#[cfg(unix)]
#[test]
fn a_named_conversation_cannot_escape_the_admitted_directory_through_a_symlink() {
    let mut fixture = Fixture::new();
    let outside = tempfile::tempdir().unwrap();
    let _database = database(outside.path(), CHILD, Some(ROOT));
    std::os::unix::fs::symlink(
        outside.path().join(format!("{CHILD}.db")),
        fixture.directory.path().join(format!("{CHILD}.db")),
    )
    .unwrap();
    fixture.reader.parents.insert(CHILD.into(), ROOT.into());
    assert!(fixture.reader.read(ROOT).is_ok());
    assert!(matches!(fixture.reader.read(CHILD), Err(Error::Rejected)));
}

#[test]
#[ignore = "requires an explicitly authorized native AGY executable, HOME and conversation; no model call"]
fn owned_native_database_restores_an_unknown_snapshot_without_a_writer() {
    let program = std::env::var("AIT_AGY_TEST_BIN").expect("explicit native executable");
    let home = std::env::var("AIT_AGY_TEST_HOME").expect("explicit owned native HOME");
    let root = std::env::var("AIT_AGY_TEST_CONVERSATION")
        .expect("explicit authorized native conversation");
    let mut reader = Reader::open(Path::new(&program), Path::new(&home), &root, &[]).unwrap();
    let snapshot = reader.read(&root).unwrap();
    let facts = snapshot.orchestration.unwrap();
    assert_eq!(facts["execution"]["state"], "unknown");
    assert_eq!(facts["configuration"]["access"], "readonly");
    assert_eq!(
        reader.models.get(Some(1537)).unwrap(),
        Some("MODEL_PLACEHOLDER_M537")
    );
    assert_eq!(
        reader.models.get(Some(1669)).unwrap(),
        Some("MODEL_PLACEHOLDER_M669")
    );
    assert_eq!(reader.read(&root).unwrap().handoffs, Vec::new());
}

#[test]
fn restored_recording_and_live_updates_share_exact_handoffs_across_reader_restarts() {
    let (mut fixture, live) = recording::fixture();
    let root = fixture.reader.root.clone();
    let restored = fixture.reader.read(&root).unwrap();
    let mut live_only = Observation::default();
    live_only.update(&live);
    let expected = live_only.handoffs();
    assert_eq!(expected.len(), 2);
    assert_eq!(restored.handoffs, expected);
    for (stored, original) in restored.update["mainTrajectoryUpdate"]["stepsUpdate"]["steps"]
        .as_array()
        .unwrap()
        .iter()
        .zip(live["trajectory"]["steps"].as_array().unwrap())
    {
        assert_eq!(stored["metadata"], original["metadata"]);
    }
    let mut combined = Observation::default();
    combined.update(&restored.update);
    assert_eq!(combined.unknown().unwrap()["execution"]["state"], "unknown");
    assert_eq!(combined.handoffs(), expected);
    let current = combined.update(&live).unwrap();
    assert_eq!(current["execution"]["state"], "current");
    assert_eq!(
        current["execution"]["model"]["id"],
        "gemini-pro-orchestrator-neon"
    );
    assert_eq!(combined.handoffs(), Vec::new());
    assert!(combined.update(&live).is_none());
    let mut restarted = recording::reader(fixture.directory.path(), &root);
    assert_eq!(restarted.read(&root).unwrap().handoffs, expected);
}

#[test]
fn model_descriptor_extracts_exact_proto_and_parses() {
    let directory = tempfile::tempdir().unwrap();
    let program = directory.path().join("agy");
    let expected = [
        bytes(
            1,
            b"third_party/jetski/codeium_common_pb/codeium_common.proto",
        ),
        bytes(2, b"exa.codeium_common_pb"),
        fixtures::model_descriptor(&[(0, "MODEL_UNSPECIFIED"), (1, "MODEL_OTHER")]),
        bytes(12, b"proto3"),
    ]
    .concat();
    let mut executable = vec![0; 128];
    executable.extend_from_slice(&expected);
    executable.extend_from_slice(&[0xff, 0xff, 0xff]);
    std::fs::write(&program, executable).unwrap();
    let descriptor = schema::model_descriptor(&program).unwrap();
    assert_eq!(descriptor, expected);
    let models = Models::parse(&descriptor).unwrap();
    assert_eq!(models.get(Some(1)).unwrap(), Some("MODEL_OTHER"));
}

#[test]
#[ignore = "requires an explicitly selected native AGY executable; no model turn"]
fn installed_native_model_descriptor_parses() {
    let path = std::env::var("AIT_AGY_TEST_BIN").expect("explicit native executable");
    let descriptor = schema::model_descriptor(Path::new(&path)).expect("embedded model descriptor");
    Models::parse(&descriptor).expect("parse Model enum");
}
