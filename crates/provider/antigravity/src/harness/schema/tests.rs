use super::*;

#[test]
fn descriptor_checks_cross_buffer_boundaries_and_reject_changes() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("native");
    let name = b"example.proto";
    let mut descriptor = vec![10, u8::try_from(name.len()).unwrap()];
    descriptor.extend_from_slice(name);
    descriptor.extend_from_slice(b"schema fields");
    let digest = format!("{:x}", Sha256::digest(&descriptor));
    let expected = [Descriptor {
        name,
        length: descriptor.len(),
        digest: &digest,
    }];
    for offset in [0, CHUNK - 1, CHUNK + name.len()] {
        let mut data = vec![0; offset];
        data.extend_from_slice(&descriptor);
        std::fs::write(&path, &data).unwrap();
        assert!(verify(&path, &expected).unwrap());
        assert_eq!(
            scan(&path, &expected, Some(name))
                .unwrap()
                .unwrap()
                .captured,
            Some(descriptor.clone())
        );
        assert!(
            scan(&path, &expected, None)
                .unwrap()
                .unwrap()
                .captured
                .is_none()
        );
        *data.last_mut().unwrap() = b'!';
        std::fs::write(&path, &data).unwrap();
        assert!(!verify(&path, &expected).unwrap());
        assert!(scan(&path, &expected, Some(name)).unwrap().is_none());
    }
    std::fs::write(&path, b"unknown schema").unwrap();
    assert!(!verify(&path, &expected).unwrap());
    std::fs::write(&path, &descriptor[..descriptor.len() - 1]).unwrap();
    assert!(verify(&path, &expected).is_err());
    assert!(!compatible(&directory.path().join("missing")));
}

#[test]
#[ignore = "requires the explicitly selected native AGY 1.5.16 executable; no model turn"]
fn installed_native_descriptors_match_verified_harness_schema() {
    let path = std::env::var("AIT_AGY_TEST_BIN").expect("explicit native executable");
    assert!(compatible(Path::new(&path)));
}
