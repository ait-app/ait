use super::*;

const LIMIT: usize = 1024 * 1024;

/// `length` bytes of JSON-like text that compresses well.
fn text(length: usize) -> Bytes {
    let pattern = br#"{"path":"src/lib.rs","status":"modified"},"#;
    pattern.iter().copied().cycle().take(length).collect()
}

/// `length` bytes that do not compress (xorshift).
fn noise(length: usize) -> Bytes {
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    (0..length)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state.to_le_bytes()[0]
        })
        .collect()
}

#[test]
fn compresses_large_payloads_only_when_negotiated() {
    let body = text(64 * 1024);

    let packed = Payload::pack(body.clone(), true);

    assert!(packed.deflated);
    assert!(
        packed.bytes.len() < body.len() / 10,
        "{}",
        packed.bytes.len()
    );
    assert_eq!(inflate(&packed.bytes, LIMIT), Some(body.clone()));
    assert_eq!(Payload::pack(body.clone(), false), Payload::from(body));
}

#[test]
fn sends_small_and_incompressible_payloads_as_they_are() {
    for body in [text(MIN_DEFLATE - 1), Bytes::new(), noise(4096)] {
        assert_eq!(
            Payload::pack(body.clone(), true),
            Payload::from(body.clone()),
            "{}",
            body.len()
        );
    }
    assert!(Payload::pack(text(MIN_DEFLATE), true).deflated);
}

#[test]
fn inflates_payloads_up_to_the_limit_and_no_further() {
    let whole = text(LIMIT);
    let packed = Payload::pack(whole.clone(), true);
    assert_eq!(inflate(&packed.bytes, LIMIT), Some(whole));

    let over = Payload::pack(text(LIMIT + 1), true);
    assert!(over.deflated);
    assert_eq!(inflate(&over.bytes, LIMIT), None);

    // 16 MiB of zeros deflate to about 16 KiB; inflation stops at the limit.
    let mut bomb = Vec::with_capacity(LIMIT);
    let status = Compress::new(Compression::new(LEVEL), false)
        .compress_vec(&vec![0; 16 * LIMIT], &mut bomb, FlushCompress::Finish)
        .expect("compress");
    assert_eq!(status, Status::StreamEnd);
    assert!(bomb.len() < 64 * 1024, "{}", bomb.len());
    assert_eq!(inflate(&bomb, LIMIT), None);
}

#[test]
fn refuses_corrupt_truncated_and_trailing_streams() {
    let packed = Payload::pack(text(8 * 1024), true).bytes;
    let mut trailing = packed.to_vec();
    trailing.push(0);
    let truncated = &packed[..packed.len() - 1];
    // BTYPE 11 is reserved: an invalid block header.
    let reserved = [0x07_u8, 0, 0, 0];

    assert_eq!(inflate(&trailing, LIMIT), None);
    assert_eq!(inflate(truncated, LIMIT), None);
    assert_eq!(inflate(&reserved, LIMIT), None);
    assert_eq!(inflate(&[], LIMIT), None);
    assert_eq!(inflate(&noise(256), LIMIT), None);
}
