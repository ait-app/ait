//! Pictures sent to a Bot: recognition, storage and the limits of one input.

use base64::Engine;

use super::*;
use crate::test_support::PNG;

const JPEG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 0, 0x10, b'J', b'F', b'I', b'F'];
const GIF: &[u8] = b"GIF89a\x01\0\x01\0";
const WEBP: &[u8] = b"RIFF\x1a\0\0\0WEBPVP8 ";

fn encoded(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// The names of the pictures stored for Bot inputs under the Provider image directory.
fn stored_files(directory: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(directory.join(INPUT_DIRECTORY)) else {
        return Vec::new();
    };
    let mut names: Vec<_> = entries
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// A distinct picture of `size` bytes.
fn picture(seed: u8, size: usize) -> Vec<u8> {
    let mut bytes = PNG.to_vec();
    bytes.push(seed);
    bytes.resize(size, seed);
    bytes
}

/// Date the file at `path` `age` seconds before now.
fn age(path: &Path, age: u64) {
    let modified = std::time::SystemTime::now() - Duration::from_secs(age);
    std::fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(modified)
        .unwrap();
}

#[test]
fn a_picture_is_recognised_by_its_bytes() {
    assert_eq!(sniff(PNG), Some("image/png"));
    assert_eq!(sniff(JPEG), Some("image/jpeg"));
    assert_eq!(sniff(GIF), Some("image/gif"));
    assert_eq!(sniff(b"GIF87a"), Some("image/gif"));
    assert_eq!(sniff(WEBP), Some("image/webp"));
    for other in [
        b"".as_slice(),
        b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
        b"RIFF\x1a\0\0\0WAVEfmt ",
        b"\x89PNG",
        b"%PDF-1.7",
    ] {
        assert_eq!(sniff(other), None, "{other:?}");
    }
}

#[tokio::test]
async fn a_picture_is_stored_once_under_the_digest_of_its_bytes() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("agents").join("provider-images");

    let first = store_image(Some(&directory), PNG.to_vec()).await.unwrap();
    let again = store_image(Some(&directory), PNG.to_vec()).await.unwrap();
    let other = store_image(Some(&directory), JPEG.to_vec()).await.unwrap();

    assert_eq!(first, again);
    assert_eq!(first.mime_type, "image/png");
    assert_eq!(other.mime_type, "image/jpeg");
    let digest = <sha2::Sha256 as sha2::Digest>::digest(PNG);
    let inputs = directory.join(INPUT_DIRECTORY);
    assert_eq!(
        Path::new(&first.path),
        inputs.join(format!("{digest:x}.png"))
    );
    assert_eq!(std::fs::read(&first.path).unwrap(), PNG);
    assert_eq!(Path::new(&other.path).extension().unwrap(), "jpg");
    assert_eq!(stored_files(&directory).len(), 2);
    #[cfg(unix)]
    for private in [&directory, &inputs] {
        use std::os::unix::fs::PermissionsExt as _;
        let mode = std::fs::metadata(private).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
    }
    // Outbound delivery and the Provider hand-off read the stored file back from here.
    let loaded = load_stored(Some(&directory), &first.path).await.unwrap();
    assert_eq!(loaded.bytes, PNG);
    assert_eq!(loaded.mime_type, "image/png");
    let replied = load_image(Some(&directory), &first.path).await.unwrap();
    assert_eq!(replied.bytes, PNG);
}

#[tokio::test]
async fn what_is_not_a_picture_within_the_limit_is_not_stored() {
    let root = tempfile::tempdir().unwrap();
    for refused in [
        Vec::new(),
        b"not a picture".to_vec(),
        picture(0, MAX_IMAGE_BYTES + 1),
    ] {
        assert_eq!(
            store_image(Some(root.path()), refused).await.unwrap_err(),
            ErrorCode::InvalidMessage
        );
    }
    assert_eq!(
        store_image(None, PNG.to_vec()).await.unwrap_err(),
        ErrorCode::BotIo
    );
    assert_eq!(stored_files(root.path()), Vec::<String>::new());
}

#[tokio::test]
async fn a_file_cut_short_under_the_name_of_a_picture_is_replaced() {
    let root = tempfile::tempdir().unwrap();
    let stored = store_image(Some(root.path()), PNG.to_vec()).await.unwrap();
    // Same length, other bytes: what a crash can leave behind a completed rename.
    std::fs::write(&stored.path, vec![0; PNG.len()]).unwrap();

    let again = store_image(Some(root.path()), PNG.to_vec()).await.unwrap();

    assert_eq!(again, stored);
    assert_eq!(std::fs::read(&stored.path).unwrap(), PNG);
    assert_eq!(stored_files(root.path()).len(), 1);
}

#[test]
fn the_oldest_pictures_make_room_for_a_new_one() {
    let root = tempfile::tempdir().unwrap();
    let store =
        |seed: u8| write_once(root.path(), &picture(seed, 1000), "image/png", 3000).unwrap();
    let (first, second, third) = (store(1), store(2), store(3));
    age(&first, 300);
    age(&second, 200);
    age(&third, 100);

    // Sent again, the oldest picture is the newest, so the next one in age makes room.
    assert_eq!(store(1), first);
    let fourth = store(4);

    assert!(first.exists());
    assert!(!second.exists());
    assert!(third.exists());
    assert!(fourth.exists());
    // A picture larger than the rest of the budget pushes out everything older than itself.
    let large = write_once(root.path(), &picture(5, 2500), "image/png", 3000).unwrap();
    let left: Vec<_> = std::fs::read_dir(root.path())
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    assert_eq!(left, [large]);
}

#[tokio::test]
async fn a_stored_picture_is_read_only_from_the_picture_directory() {
    let root = tempfile::tempdir().unwrap();
    // Characters a URL would read as a fragment, a query or an escape are part of the path.
    let directory = root.path().join("data #1?x%41");
    let stored = store_image(Some(&directory), PNG.to_vec()).await.unwrap();
    let outside = root.path().join("outside.png");
    std::fs::write(&outside, PNG).unwrap();
    let data_url = format!("data:image/png;base64,{}", encoded(PNG));

    assert_eq!(
        load_stored(Some(&directory), &stored.path)
            .await
            .unwrap()
            .bytes,
        PNG
    );
    for source in [
        outside.to_str().unwrap(),
        data_url.as_str(),
        "https://example.com/picture.png",
    ] {
        assert_eq!(
            load_stored(Some(&directory), source).await.unwrap_err(),
            ErrorCode::BotIo,
            "{source}"
        );
    }
}

#[tokio::test]
async fn inline_pictures_are_stored_in_the_order_they_were_sent() {
    let root = tempfile::tempdir().unwrap();

    let stored = store_inline(Some(root.path()), [encoded(JPEG), encoded(PNG)].into_iter())
        .await
        .unwrap();

    let types: Vec<_> = stored
        .iter()
        .map(|image| image.mime_type.as_str())
        .collect();
    assert_eq!(types, ["image/jpeg", "image/png"]);
    assert_eq!(std::fs::read(&stored[1].path).unwrap(), PNG);
}

#[tokio::test]
async fn inline_pictures_over_a_limit_store_nothing() {
    let root = tempfile::tempdir().unwrap();
    let too_many = vec![encoded(PNG); MAX_INPUT_IMAGES + 1];
    let malformed = vec![encoded(PNG), "not base64!".to_owned()];
    let one_too_long = vec![encoded(PNG), "A".repeat(MAX_DATA_URL_BYTES + 4)];
    // Five pictures of nine MiB each pass the limit of one picture and exceed the total.
    let too_heavy = vec!["A".repeat(9 * 1024 * 1024 / 3 * 4); 5];
    let not_a_picture = vec![encoded(PNG), encoded(b"plain text")];

    for refused in [too_many, malformed, one_too_long, too_heavy] {
        assert_eq!(
            store_inline(Some(root.path()), refused.into_iter())
                .await
                .unwrap_err(),
            ErrorCode::InvalidMessage
        );
        assert_eq!(stored_files(root.path()), Vec::<String>::new());
    }
    assert_eq!(
        store_inline(Some(root.path()), not_a_picture.into_iter())
            .await
            .unwrap_err(),
        ErrorCode::InvalidMessage
    );
}

#[tokio::test]
async fn a_channel_message_keeps_the_pictures_that_could_be_read() {
    let root = tempfile::tempdir().unwrap();

    let (stored, missing) = receive_images(
        Some(root.path()),
        vec![
            Ok(JPEG.to_vec()),
            Err(ErrorCode::BotIo),
            Ok(b"a sticker format nobody reads".to_vec()),
            Ok(PNG.to_vec()),
        ],
    )
    .await;

    let types: Vec<_> = stored
        .iter()
        .map(|image| image.mime_type.as_str())
        .collect();
    assert_eq!(types, ["image/jpeg", "image/png"]);
    assert_eq!(missing, 2);
}

#[tokio::test]
async fn a_channel_message_keeps_no_more_pictures_than_one_input_may_carry() {
    let root = tempfile::tempdir().unwrap();
    let pictures = (0..=MAX_INPUT_IMAGES)
        .map(|index| {
            let mut bytes = PNG.to_vec();
            bytes.push(u8::try_from(index).unwrap());
            Ok(bytes)
        })
        .collect();

    let (stored, missing) = receive_images(Some(root.path()), pictures).await;

    assert_eq!(stored.len(), MAX_INPUT_IMAGES);
    assert_eq!(missing, 1);
    assert_eq!(stored_files(root.path()).len(), MAX_INPUT_IMAGES);
}

#[tokio::test]
async fn a_channel_message_keeps_no_more_bytes_than_one_input_may_carry() {
    let root = tempfile::tempdir().unwrap();
    let size = 9 * 1024 * 1024;
    let pictures = (0..5).map(|seed| Ok(picture(seed, size))).collect();

    let (stored, missing) = receive_images(Some(root.path()), pictures).await;

    assert_eq!(stored.len(), MAX_INPUT_IMAGES_BYTES / size);
    assert_eq!(missing, 1);
    assert_eq!(stored_files(root.path()).len(), stored.len());
}

#[tokio::test]
async fn the_pictures_of_a_message_are_fetched_within_the_count_and_bytes_of_one_input() {
    let limits = Mutex::new(Vec::new());
    let fetch = |size: usize| {
        let limits = &limits;
        move |key: usize, limit: usize| async move {
            limits.lock().unwrap().push((key, limit));
            Ok(vec![0; size.min(limit)])
        }
    };

    let small = download_each(0..10, fetch(1)).await;

    assert!(small[..MAX_INPUT_IMAGES].iter().all(Result::is_ok));
    assert!(
        small[MAX_INPUT_IMAGES..]
            .iter()
            .all(|download| *download == Err(ErrorCode::ResourceExhausted))
    );
    assert_eq!(small.len(), 10);
    assert_eq!(limits.lock().unwrap().len(), MAX_INPUT_IMAGES);
    limits.lock().unwrap().clear();

    let large = download_each(0..6, fetch(9 * 1024 * 1024)).await;

    let sizes: Vec<_> = large
        .iter()
        .map(|download| download.as_ref().map(Vec::len))
        .collect();
    let mib = 1024 * 1024;
    assert_eq!(
        sizes,
        [
            Ok(9 * mib),
            Ok(9 * mib),
            Ok(9 * mib),
            Ok(9 * mib),
            Ok(4 * mib),
            Err(&ErrorCode::ResourceExhausted)
        ]
    );
    // Each fetch is told what the input still has room for, and the sixth is never made.
    let asked: Vec<_> = limits.lock().unwrap().iter().map(|ask| ask.1).collect();
    assert_eq!(asked, [10 * mib, 10 * mib, 10 * mib, 10 * mib, 4 * mib]);
}

#[tokio::test(start_paused = true)]
async fn the_pictures_of_a_message_share_one_deadline() {
    let asked = Mutex::new(Vec::new());
    let started = tokio::time::Instant::now();

    let downloads = download_each(0..3, |key: usize, _| {
        asked.lock().unwrap().push(key);
        async move {
            if key == 1 {
                std::future::pending::<()>().await;
            }
            Ok(PNG.to_vec())
        }
    })
    .await;

    assert_eq!(
        downloads,
        [
            Ok(PNG.to_vec()),
            Err(ErrorCode::BotIo),
            Err(ErrorCode::BotIo)
        ]
    );
    assert_eq!(started.elapsed(), RECEIVE_TIMEOUT);
    // The picture after the one that used up the time is not asked for.
    assert_eq!(*asked.lock().unwrap(), [0, 1]);
}

#[test]
fn the_bot_is_told_how_many_pictures_could_not_be_read() {
    assert_eq!(with_missing_note("look", 0), "look");
    assert_eq!(
        with_missing_note("look", 1),
        "look\n\n[1 attached picture could not be read]"
    );
    assert_eq!(
        with_missing_note(" ", 3),
        "[3 attached pictures could not be read]"
    );
}

#[tokio::test]
async fn a_picture_is_downloaded_only_over_http_from_a_public_address() {
    let address = chunked_server(vec![PNG.to_vec()]).await;
    for url in [
        format!("http://127.0.0.1:{}/picture.png", address.port()),
        format!("http://localhost:{}/picture.png", address.port()),
        "http://169.254.169.254/latest/meta-data".to_owned(),
        "file:///etc/hosts".to_owned(),
        "not a url".to_owned(),
    ] {
        assert_eq!(
            fetch_public(&url, MAX_IMAGE_BYTES).await.unwrap_err(),
            ErrorCode::BotIo,
            "{url}"
        );
    }
}

#[tokio::test]
async fn a_received_picture_goes_back_out_by_the_path_the_bot_was_given() {
    let root = tempfile::tempdir().unwrap();
    // A data directory may hold spaces and characters a URL reads as a fragment, query or escape.
    let directory = root.path().join("my data #1?x%41");
    let stored = store_image(Some(&directory), PNG.to_vec()).await.unwrap();

    let parts = reply_parts(&turn(&format!("here ![the picture](<{}>)", stored.path)));
    assert_eq!(
        parts,
        vec![
            ReplyPart::Text("here ".into()),
            ReplyPart::Image {
                alt: "the picture".into(),
                source: stored.path.clone(),
            },
        ]
    );
    assert_eq!(
        load_image(Some(&directory), &stored.path)
            .await
            .unwrap()
            .bytes,
        PNG
    );
    // A Provider image store writes the same path with its unsafe characters escaped.
    let escaped = stored.path.replace('%', "%25").replace(' ', "%20");
    let escaped = escaped.replace('#', "%23").replace('?', "%3F");
    assert_eq!(
        load_image(Some(&directory), &escaped).await.unwrap().bytes,
        PNG
    );
}
