use super::*;

#[test]
fn windows_drive_and_network_paths_are_rendered_without_treating_them_as_base64() {
    let images = ImageStore::default();
    assert_eq!(
        images
            .render(&json!({"path":r"C:\images\result (1).png"}))
            .unwrap(),
        "![Image](C:/images/result%20%281%29.png)"
    );
    assert_eq!(
        images
            .render(&json!({"path":r"\\server\share\result.png"}))
            .unwrap(),
        "![Image](//server/share/result.png)"
    );
    assert!(images.render(&json!({"path":"C:\\bad\n.png"})).is_err());
}

#[test]
fn content_addressed_artifacts_survive_store_recreation_and_remove_raw_payload() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("images");
    let store = ImageStore::new(directory.clone());
    let block = json!({"type":"image","mimeType":"image/png","data":"aGVsbG8="});
    let (sanitized, images) = store
        .split(&json!({"content":[block,{"type":"text","text":"caption"}]}))
        .unwrap();
    assert_eq!(sanitized["content"][0]["text"], "[Image]");
    assert!(!sanitized.to_string().contains("aGVsbG8="));
    assert_eq!(
        images,
        vec![ImageStore::new(directory.clone()).render(&block).unwrap()]
    );
    let files: Vec<_> = std::fs::read_dir(directory).unwrap().collect();
    assert_eq!(files.len(), 1);
    assert_eq!(
        std::fs::read(files[0].as_ref().unwrap().path()).unwrap(),
        b"hello"
    );
}

#[test]
fn paths_and_urls_escape_markdown_and_malformed_images_fail_closed() {
    let root = tempfile::tempdir().unwrap();
    let store = ImageStore::new(root.path().join("images"));
    assert_eq!(
        store.render(&json!({"path":"/tmp/a (1).png"})).unwrap(),
        "![Image](/tmp/a%20%281%29.png)"
    );
    assert_eq!(
        store.render(&json!("https://example.test/a.png")).unwrap(),
        "![Image](https://example.test/a.png)"
    );
    assert!(store.render(&json!({"data":"?"})).is_err());
    assert!(
        store
            .render(&json!({"data":"aGVsbG8=","mimeType":"text/html"}))
            .is_err()
    );
    assert!(store.render(&json!("/tmp/line\nbreak")).is_err());
    assert!(store.render(&json!({"data":""})).is_err());
    assert_eq!(
        store
            .render(&json!("data:image/png;base64,aGVsbG8="))
            .unwrap(),
        store.render(&json!({"data":"aGVsbG8="})).unwrap()
    );
}

#[test]
fn large_native_image_is_materialized_without_embedding_base64_in_markdown() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("images");
    let store = ImageStore::new(directory.clone());
    let bytes = vec![0_u8; 2 * 1024 * 1024];
    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
    assert!(data.len() > 2 * 1024 * 1024);
    let block = json!({"data":data,"mimeType":"image/png"});
    let markdown = store.render(&block).unwrap();
    assert!(markdown.len() < 1024);
    assert_eq!(store.render(&block).unwrap(), markdown);
    let files: Vec<_> = std::fs::read_dir(directory).unwrap().collect();
    assert_eq!(files.len(), 1);
    assert_eq!(
        std::fs::read(files[0].as_ref().unwrap().path()).unwrap(),
        bytes
    );
}

#[test]
fn damaged_existing_artifacts_are_never_overwritten() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("images");
    let store = ImageStore::new(directory.clone());
    let block = json!({"data":"aGVsbG8="});
    store.render(&block).unwrap();
    let path = std::fs::read_dir(directory)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    std::fs::write(&path, b"other").unwrap();
    assert!(store.render(&block).is_err());
    assert_eq!(std::fs::read(path).unwrap(), b"other");
}

#[test]
fn concurrent_image_publication_reuses_one_complete_content_addressed_artifact() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("images");
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(24));
    let threads: Vec<_> = (0..24)
        .map(|_| {
            let store = ImageStore::new(directory.clone());
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                store
                    .render(&json!({"data":"aGVsbG8=","mimeType":"image/png"}))
                    .unwrap()
            })
        })
        .collect();

    let paths: Vec<_> = threads
        .into_iter()
        .map(|thread| thread.join().unwrap())
        .collect();

    assert!(paths.iter().all(|path| path == &paths[0]));
    let files: Vec<_> = std::fs::read_dir(directory)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1);
    assert_eq!(std::fs::read(&files[0]).unwrap(), b"hello");
}

#[cfg(unix)]
#[test]
fn symlink_and_public_artifact_directories_are_rejected() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("public");
    std::fs::create_dir(&directory).unwrap();
    std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(
        ImageStore::new(directory.clone())
            .render(&json!({"data":"aGVsbG8="}))
            .is_err()
    );
    let link = root.path().join("link");
    symlink(&directory, &link).unwrap();
    assert!(
        ImageStore::new(link)
            .render(&json!({"data":"aGVsbG8="}))
            .is_err()
    );
}

#[test]
fn a_picture_the_host_keeps_for_a_bot_input_is_named_there_and_not_copied() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("images");
    let store = ImageStore::new(directory.clone());
    store.prepare().unwrap();
    let inputs = directory.join(BOT_INPUT_IMAGES);
    std::fs::create_dir(&inputs).unwrap();
    let kept = inputs.join(format!("{:x}.png", Sha256::digest(b"hello")));
    std::fs::write(&kept, b"hello").unwrap();
    let block = json!({"data":"aGVsbG8="});

    assert_eq!(store.source(&block).unwrap(), kept.to_str().unwrap());
    let entries: Vec<_> = std::fs::read_dir(&directory)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    assert_eq!(entries, vec![inputs.clone()]);

    // Other bytes under that name are not the picture, so it gets its own artifact.
    std::fs::write(&kept, b"other").unwrap();
    let copied = store.source(&block).unwrap().into_owned();
    assert_eq!(Path::new(&copied).parent(), Some(directory.as_path()));
    assert_eq!(std::fs::read(&copied).unwrap(), b"hello");
    assert_eq!(std::fs::read(&kept).unwrap(), b"other");

    // Once the Host has dropped its file, the picture is kept here as before.
    std::fs::remove_file(&copied).unwrap();
    std::fs::remove_file(&kept).unwrap();
    assert_eq!(store.source(&block).unwrap(), copied);
}
