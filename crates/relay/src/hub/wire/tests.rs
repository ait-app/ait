use super::*;

fn raw(header: &str, payload: &[u8]) -> Bytes {
    let mut frame = u16::try_from(header.len())
        .expect("short header")
        .to_be_bytes()
        .to_vec();
    frame.extend_from_slice(header.as_bytes());
    frame.extend_from_slice(payload);
    frame.into()
}

/// The JSON header of an encoded frame.
fn header(frame: &Bytes) -> serde_json::Value {
    let length = usize::from(u16::from_be_bytes([frame[0], frame[1]]));
    serde_json::from_slice(&frame[2..2 + length]).expect("json header")
}

#[test]
fn decodes_center_frames_and_tolerates_new_header_fields() {
    let s = Uuid::new_v4();
    let frame = raw(
        &format!(r#"{{"t":"msg","seq":4,"s":"{s}","pt":"binary","future":1}}"#),
        &[1, 2],
    );

    let (header, payload) = decode(&frame).expect("valid frame");

    assert!(matches!(
        header,
        Inbound::Msg { seq: 4, s: id, pt: PayloadKind::Binary, z: false } if id == s
    ));
    assert_eq!(header.seq(), Some(4));
    assert_eq!(payload.as_ref(), &[1, 2]);
}

#[test]
fn rejects_truncated_and_unknown_frames() {
    assert!(decode(&Bytes::from_static(&[0])).is_err());
    assert!(decode(&raw(r#"{"t":"presence","seq":1}"#, b"")).is_err());
    let mut short = 10_u16.to_be_bytes().to_vec();
    short.extend_from_slice(b"{}");
    assert!(decode(&short.into()).is_err());
}

#[test]
fn encodes_length_prefixed_header_and_payload() {
    let s = Uuid::new_v4();

    let frame = encode(
        &Outbound::Msg {
            seq: 9,
            s,
            pt: PayloadKind::Text,
            z: false,
        },
        b"hi",
    )
    .expect("encodable");

    let length = usize::from(u16::from_be_bytes([frame[0], frame[1]]));
    let header: serde_json::Value =
        serde_json::from_slice(&frame[2..2 + length]).expect("json header");
    assert_eq!(
        header,
        serde_json::json!({"t":"msg","seq":9,"s":s,"pt":"text"})
    );
    assert_eq!(&frame[2 + length..], b"hi");
    assert!(encode(&Outbound::Ack { a: 1 }, &vec![0; MAX_PAYLOAD + 1]).is_err());
}

#[test]
fn decodes_guest_opens_and_share_status() {
    let s = Uuid::new_v4();
    let share = Uuid::new_v4();
    let frame = raw(
        &format!(
            r#"{{"t":"open","seq":2,"s":"{s}","from":"{s}","visitor":{{"user_id":"{s}","display_name":null,"group_id":"{s}","share_id":"{share}","resource_kind":"workspace","resource_key":"ws_1","permission":"operate"}}}}"#
        ),
        b"hello",
    );
    let (header, _) = decode(&frame).expect("guest open");
    let Inbound::Open {
        seq: 2,
        visitor: Some(visitor),
        ..
    } = header
    else {
        std::panic!("expected a guest open, got {header:?}");
    };
    assert_eq!(
        (visitor.share_id, visitor.resource_key.as_str()),
        (share, "ws_1")
    );

    let (owner, _) = decode(&raw(
        &format!(r#"{{"t":"open","seq":3,"s":"{s}","from":"{s}"}}"#),
        b"",
    ))
    .expect("owner open");
    assert!(matches!(
        owner,
        Inbound::Open {
            visitor: None,
            k: SessionKind::Rpc,
            peer: None,
            ..
        }
    ));

    let (status, payload) = decode(&raw(r#"{"t":"share_status","seq":5}"#, b"{}")).expect("status");
    assert!(matches!(status, Inbound::ShareStatus { seq: 5 }));
    assert_eq!(status.seq(), Some(5));
    assert_eq!(payload.as_ref(), b"{}");
}

/// `hub_features` of a center: the six required features and `optional`.
fn declared(optional: &[&str]) -> Vec<String> {
    ["lease", "hosts", "state", "credit", "download", "bulk"]
        .iter()
        .chain(optional)
        .map(|&feature| feature.to_owned())
        .collect()
}

#[test]
fn main_links_offer_every_feature_and_bulk_only_with_a_bulk_lane() {
    assert_eq!(
        offer(true, &declared(&[])),
        ["lease", "credit", "download", "bulk"]
    );
    // Without bulk tickets the main link never asks for a bulk link.
    assert_eq!(
        offer(false, &declared(&[])),
        ["lease", "credit", "download"]
    );
    assert_eq!(
        offer(true, &declared(&["deflate", "future", "peer"])),
        ["lease", "credit", "download", "bulk", "peer", "deflate"]
    );
}

#[test]
fn finds_the_first_offered_feature_a_center_lacks() {
    let all = ["lease", "credit", "download", "bulk", "hosts"].map(str::to_owned);
    assert_eq!(missing(&offer(true, &[]), &all), None);
    assert_eq!(missing(&BULK_FEATURES, &all), None);
    let partial = ["lease", "download", "future"].map(str::to_owned);
    assert_eq!(missing(&offer(false, &[]), &partial), Some("credit"));
    assert_eq!(missing(&offer(true, &[]), &[]), Some("lease"));
}

#[test]
fn decodes_lane_hints_as_unsequenced() {
    let (hint, _) = decode(&raw(r#"{"t":"lane","lane":"bulk"}"#, b"")).expect("lane");
    assert!(matches!(&hint, Inbound::Lane { lane } if lane == "bulk"));
    assert_eq!(hint.seq(), None);
    let (other, _) = decode(&raw(r#"{"t":"lane","lane":"future"}"#, b"")).expect("unknown lane");
    assert!(matches!(other, Inbound::Lane { .. }));
}

#[test]
fn decodes_feature_fields_and_frames() {
    let s = Uuid::new_v4();
    let (open, _) = decode(&raw(
        &format!(r#"{{"t":"open","seq":1,"s":"{s}","from":"{s}","k":"download","w":65536}}"#),
        b"",
    ))
    .expect("open");
    assert!(matches!(
        open,
        Inbound::Open {
            k: SessionKind::Download,
            w: Some(65_536),
            ..
        }
    ));
    let (open, _) = decode(&raw(
        &format!(r#"{{"t":"open","seq":1,"s":"{s}","k":"tunnel"}}"#),
        b"",
    ))
    .expect("unknown kinds decode");
    assert!(matches!(
        open,
        Inbound::Open {
            k: SessionKind::Unsupported,
            w: None,
            ..
        }
    ));
    let (credit, _) =
        decode(&raw(&format!(r#"{{"t":"credit","s":"{s}","c":7}}"#), b"")).expect("credit");
    assert!(matches!(credit, Inbound::Credit { c: 7, .. }));
    assert_eq!(credit.seq(), None);
    let link = Uuid::new_v4();
    let (welcome, _) = decode(&raw(
        &format!(
            r#"{{"t":"welcome","link":"{link}","resumed":false,"recv":0,"resume_token":"t","grace_seconds":120,"f":["lease"],"win":262144}}"#
        ),
        b"",
    ))
    .expect("welcome");
    assert!(
        matches!(welcome, Inbound::Welcome { f, user_id: None, .. } if f == ["lease"]),
        "a center predating account IDs names none"
    );
    let account = Uuid::new_v4();
    let (welcome, _) = decode(&raw(
        &format!(
            r#"{{"t":"welcome","link":"{link}","resumed":false,"recv":0,"resume_token":"t","grace_seconds":120,"user_id":"{account}"}}"#
        ),
        b"",
    ))
    .expect("welcome with an account");
    assert!(matches!(welcome, Inbound::Welcome { user_id, .. } if user_id == Some(account)));
}

#[test]
fn encodes_feature_fields_only_when_present() {
    let s = Uuid::new_v4();
    let plain = encode(
        &Outbound::Accept {
            seq: 1,
            s,
            w: None,
            za: false,
            z: false,
        },
        b"",
    )
    .expect("accept");
    assert_eq!(
        header(&plain),
        serde_json::json!({"t":"accept","seq":1,"s":s})
    );
    let windowed = encode(
        &Outbound::Accept {
            seq: 1,
            s,
            w: Some(65_536),
            za: false,
            z: false,
        },
        b"",
    )
    .expect("accept");
    assert_eq!(header(&windowed)["w"], 65_536);
    let credit = encode(&Outbound::Credit { s, c: 9 }, b"").expect("credit");
    assert_eq!(
        header(&credit),
        serde_json::json!({"t":"credit","s":s,"c":9})
    );
}

#[test]
fn peer_and_deflate_are_offered_only_when_the_center_declares_them() {
    for feature in [PEER, DEFLATE] {
        assert!(!offer(true, &declared(&[])).contains(&feature));
        assert!(offer(true, &declared(&[feature])).contains(&feature));
        // Optional: a welcome that leaves it disabled still runs the link.
        let without = ["lease", "credit", "download"].map(str::to_owned);
        assert_eq!(
            missing(&offer(false, &declared(&[feature])), &without),
            None
        );
        assert!(!FEATURES.contains(&feature));
        assert!(!BULK_FEATURES.contains(&feature));
    }
}

#[test]
fn deflate_fields_are_sent_only_when_true_and_read_when_present() {
    let s = Uuid::new_v4();
    let accept = |za, z| {
        let frame = encode(
            &Outbound::Accept {
                seq: 7,
                s,
                w: Some(1_048_576),
                za,
                z,
            },
            b"",
        )
        .expect("accept");
        header(&frame)
    };
    assert_eq!(
        accept(true, true),
        serde_json::json!({"t":"accept","seq":7,"s":s,"w":1_048_576,"za":true,"z":true})
    );
    assert_eq!(
        accept(true, false),
        serde_json::json!({"t":"accept","seq":7,"s":s,"w":1_048_576,"za":true})
    );
    assert_eq!(
        accept(false, false),
        serde_json::json!({"t":"accept","seq":7,"s":s,"w":1_048_576})
    );
    let msg = encode(
        &Outbound::Msg {
            seq: 8,
            s,
            pt: PayloadKind::Text,
            z: true,
        },
        b"",
    )
    .expect("msg");
    assert_eq!(
        header(&msg),
        serde_json::json!({"t":"msg","seq":8,"s":s,"pt":"text","z":true})
    );

    let (open, _) = decode(&raw(
        &format!(r#"{{"t":"open","seq":1,"s":"{s}","w":1048576,"za":true}}"#),
        b"",
    ))
    .expect("open");
    assert!(matches!(open, Inbound::Open { za: true, .. }));
    let (plain, _) =
        decode(&raw(&format!(r#"{{"t":"open","seq":1,"s":"{s}"}}"#), b"")).expect("open");
    assert!(matches!(plain, Inbound::Open { za: false, .. }));
    let (deflated, _) = decode(&raw(
        &format!(r#"{{"t":"msg","seq":8,"s":"{s}","pt":"text","z":true}}"#),
        b"",
    ))
    .expect("msg");
    assert!(matches!(deflated, Inbound::Msg { z: true, .. }));
}

#[test]
fn peer_frames_round_trip() {
    let s = Uuid::new_v4();
    let (host_id, server_id) = (Uuid::new_v4(), Uuid::new_v4());
    let (open, payload) = decode(&raw(
        &format!(
            r#"{{"t":"open","seq":2,"s":"{s}","from":"{s}","k":"peer","peer":{{"host_id":"{host_id}","server_id":"{server_id}","name":"Studio"}}}}"#
        ),
        br#"{"v":1}"#,
    ))
    .expect("peer open");
    let Inbound::Open {
        seq: 2,
        k: SessionKind::Peer,
        peer: Some(identity),
        visitor: None,
        service: None,
        w: None,
        ..
    } = open
    else {
        std::panic!("expected a peer open, got {open:?}");
    };
    assert_eq!(
        identity,
        Identity {
            host_id,
            server_id,
            name: "Studio".to_owned(),
        }
    );
    assert_eq!(payload.as_ref(), br#"{"v":1}"#);

    let (accept, payload) = decode(&raw(
        &format!(r#"{{"t":"accept","seq":4,"s":"{s}"}}"#),
        br#"{"v":1}"#,
    ))
    .expect("accept");
    assert!(matches!(accept, Inbound::Accept { seq: 4, s: id, w: None } if id == s));
    assert_eq!(accept.seq(), Some(4));
    assert_eq!(payload.as_ref(), br#"{"v":1}"#);
    let (windowed, _) = decode(&raw(
        &format!(r#"{{"t":"accept","seq":5,"s":"{s}","w":65536}}"#),
        b"",
    ))
    .expect("windowed accept");
    assert!(matches!(
        windowed,
        Inbound::Accept {
            w: Some(65_536),
            ..
        }
    ));

    let (refused, _) = decode(&raw(
        &format!(r#"{{"t":"close","seq":6,"s":"{s}","code":"peer_disabled"}}"#),
        b"",
    ))
    .expect("close with code");
    assert!(matches!(
        &refused,
        Inbound::Close { seq: 6, s: id, code: Some(code) } if *id == s && code == "peer_disabled"
    ));
    let (closed, _) =
        decode(&raw(&format!(r#"{{"t":"close","seq":7,"s":"{s}"}}"#), b"")).expect("close");
    assert!(matches!(closed, Inbound::Close { code: None, .. }));

    let node = Uuid::new_v4();
    let frame = encode(
        &Outbound::Open {
            seq: 8,
            s,
            to: Target { node },
            k: PEER,
            w: None,
        },
        br#"{"v":1}"#,
    )
    .expect("open");
    assert_eq!(
        header(&frame),
        serde_json::json!({"t":"open","seq":8,"s":s,"to":{"node":node},"k":"peer"})
    );
    assert!(frame.ends_with(br#"{"v":1}"#));
    let windowed = encode(
        &Outbound::Open {
            seq: 9,
            s,
            to: Target { node },
            k: PEER,
            w: Some(65_536),
        },
        b"",
    )
    .expect("windowed open");
    assert_eq!(header(&windowed)["w"], 65_536);
}
