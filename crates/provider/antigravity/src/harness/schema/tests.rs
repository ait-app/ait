use super::*;

fn proto_bytes(fields: &[u8]) -> Vec<u8> {
    let mut descriptor = vec![
        10,
        u8::try_from(MODEL_DESCRIPTOR.len()).expect("short descriptor name"),
    ];
    descriptor.extend_from_slice(MODEL_DESCRIPTOR);
    descriptor.extend_from_slice(fields);
    descriptor
}

#[test]
fn model_descriptor_extracts_across_chunk_boundaries_and_stops_at_trailer() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("agy");
    // Field 2 (package, length-delimited) followed by field 12 (syntax, length-delimited).
    let expected = proto_bytes(&[
        0x12, 3, b'p', b'k', b'g', 0x62, 6, b'p', b'r', b'o', b't', b'o', b'3',
    ]);
    // Trailing field 1 restarts ascending order and must not be included.
    let trailer = [0x0a, 3, b'e', b'n', b'd'];
    for offset in [0, CHUNK - 10, CHUNK + MODEL_DESCRIPTOR.len()] {
        let mut data = vec![0; offset];
        data.extend_from_slice(&expected);
        data.extend_from_slice(&trailer);
        std::fs::write(&path, &data).unwrap();
        assert_eq!(model_descriptor(&path), Some(expected.clone()));
    }
}

#[test]
fn model_descriptor_returns_none_for_missing_or_unreadable_inputs() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("agy");
    std::fs::write(&path, b"no embedded descriptor").unwrap();
    assert!(model_descriptor(&path).is_none());
    assert!(model_descriptor(&directory.path().join("missing")).is_none());
    assert!(model_descriptor(directory.path()).is_none());
}
