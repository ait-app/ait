//! `ait-hub-v1` frames as seen by a serve endpoint; wire-compatible with the center.
//!
//! Each frame is one WebSocket Binary message: `header_len:u16 BE | JSON header | payload`.

use model::peer::Identity;
use model::share::Visitor;
use serde::{Deserialize, Serialize};
use tokio_tungstenite::tungstenite::Bytes;
use uuid::Uuid;

use crate::Error;

pub(super) const VERSION: u32 = 1;
const MAX_HEADER: usize = 4 * 1024;
pub(super) const MAX_PAYLOAD: usize = 1024 * 1024;
pub(super) const MAX_FRAME: usize = 2 + MAX_HEADER + MAX_PAYLOAD;
/// Link features of a main serve link. The center must declare every one of
/// them (`hub_features`); this daemon does not serve centers predating them.
pub(super) const FEATURES: [&str; 4] = ["lease", "credit", "download", BULK];
/// Feature letting the center ask the main link for a download-only bulk link.
pub(super) const BULK: &str = "bulk";
/// The whole `hello.f` of a bulk link; the center requires both.
pub(super) const BULK_FEATURES: [&str; 2] = ["credit", "download"];
/// Optional feature for sessions between sibling Hosts of one account, and
/// the session kind (`k`) they use. A link runs whether or not it is enabled.
pub(super) const PEER: &str = "peer";
/// Optional feature compressing `rpc` session payloads end to end (`za`, `z`).
/// A link runs whether or not it is enabled.
pub(super) const DEFLATE: &str = "deflate";
/// Features a main link declares only when the center declared them, and runs without.
const OPTIONAL: [&str; 2] = [PEER, DEFLATE];

/// `hello.f` of a main link. `bulk` is declared only when the owner can obtain
/// bulk tickets (`bulk_lane`), since the link must open a bulk link on request;
/// `peer` and `deflate` only when the center declared them (`declared`, its
/// `hub_features`), so a center predating them gets the same hello as before.
pub(super) fn offer(bulk_lane: bool, declared: &[String]) -> Vec<&'static str> {
    FEATURES
        .into_iter()
        .filter(|feature| bulk_lane || *feature != BULK)
        .chain(
            OPTIONAL
                .into_iter()
                .filter(|feature| has(declared, feature)),
        )
        .collect()
}

/// Whether the feature list `features` names `feature`.
pub(super) fn has(features: &[String], feature: &str) -> bool {
    features.iter().any(|name| name == feature)
}

/// The first required feature of `offer` missing from `enabled`, if any;
/// the optional `peer` and `deflate` are never missing.
pub(super) fn missing(offer: &[&'static str], enabled: &[String]) -> Option<&'static str> {
    offer
        .iter()
        .copied()
        .filter(|feature| !OPTIONAL.contains(feature))
        .find(|feature| !has(enabled, feature))
}

/// Business WebSocket message type carried in a payload.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum PayloadKind {
    Text,
    Binary,
}

/// Destination of a session this Host opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(super) struct Target {
    /// The node whose main serve link receives the session.
    pub(super) node: Uuid,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(super) struct Resume {
    pub(super) link: Uuid,
    pub(super) recv: u64,
}

/// What an opened session carries; omitted on the wire for business sessions.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum SessionKind {
    #[default]
    Rpc,
    Download,
    /// A session from a sibling Host of the account (feature `peer`).
    Peer,
    /// A kind this Host does not implement; refused as `unsupported`.
    #[serde(other)]
    Unsupported,
}

/// Frames a serve endpoint sends. Sequenced kinds carry `seq`.
#[derive(Debug, Serialize)]
#[serde(tag = "t")]
pub(super) enum Outbound {
    /// `f` is the same on every connection of one link.
    #[serde(rename = "hello")]
    Hello {
        v: u32,
        resume: Option<Resume>,
        f: Vec<&'static str>,
    },
    #[serde(rename = "ack")]
    Ack { a: u64 },
    #[serde(rename = "call")]
    Call {
        seq: u64,
        id: Uuid,
        method: &'static str,
    },
    /// A session this Host opens to `to`; `w` is this Host's receive window
    /// when the session is flow-controlled.
    #[serde(rename = "open")]
    Open {
        seq: u64,
        s: Uuid,
        to: Target,
        k: &'static str,
        #[serde(skip_serializing_if = "Option::is_none")]
        w: Option<u32>,
    },
    /// `w` (this Host's receive window) only answers an `open` that carried one,
    /// and `za` (this Host inflates `z` messages) only one that carried `za`.
    /// `z` marks a compressed payload. `za` and `z` are sent only when true.
    #[serde(rename = "accept")]
    Accept {
        seq: u64,
        s: Uuid,
        #[serde(skip_serializing_if = "Option::is_none")]
        w: Option<u32>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        za: bool,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        z: bool,
    },
    /// `z`, sent only when true, marks a compressed payload.
    #[serde(rename = "msg")]
    Msg {
        seq: u64,
        s: Uuid,
        pt: PayloadKind,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        z: bool,
    },
    #[serde(rename = "close")]
    Close {
        seq: u64,
        s: Uuid,
        code: &'static str,
    },
    /// Cumulative payload bytes of session `s` delivered locally; unsequenced.
    #[serde(rename = "credit")]
    Credit { s: Uuid, c: u64 },
}

/// Frames the center sends to a serve endpoint. Unknown fields are tolerated
/// so the center can extend headers without breaking deployed Hosts.
#[derive(Debug, Deserialize)]
#[serde(tag = "t")]
pub(super) enum Inbound {
    #[serde(rename = "welcome")]
    Welcome {
        link: Uuid,
        resumed: bool,
        recv: u64,
        resume_token: Option<String>,
        grace_seconds: u64,
        #[serde(default)]
        center_methods: Vec<String>,
        /// Features enabled on this link; absent only from centers predating
        /// them, which this daemon refuses.
        #[serde(default)]
        f: Vec<String>,
        /// The account that owns this Host; absent from centers predating it.
        #[serde(default)]
        user_id: Option<Uuid>,
    },
    #[serde(rename = "ack")]
    Ack { a: u64 },
    #[serde(rename = "reply")]
    Reply { seq: u64, id: Uuid },
    #[serde(rename = "error")]
    Error { code: String },
    /// `visitor` marks a guest session confined to one shared resource,
    /// `service` one the center opened for itself, and `peer` the calling Host
    /// of a `k:"peer"` session; `w`, the opener's receive window, is present
    /// only on flow-controlled sessions, and `za` only when the opener inflates
    /// compressed messages (feature `deflate`).
    #[serde(rename = "open")]
    Open {
        seq: u64,
        s: Uuid,
        #[serde(default)]
        visitor: Option<Visitor>,
        #[serde(default)]
        service: Option<Service>,
        #[serde(default)]
        k: SessionKind,
        #[serde(default)]
        peer: Option<Identity>,
        #[serde(default)]
        w: Option<u32>,
        #[serde(default)]
        za: bool,
    },
    /// The target accepted a session this Host opened; `w` is its receive
    /// window when the session is flow-controlled.
    #[serde(rename = "accept")]
    Accept {
        seq: u64,
        s: Uuid,
        #[serde(default)]
        w: Option<u32>,
    },
    /// `z` marks a payload the opener compressed (feature `deflate`).
    #[serde(rename = "msg")]
    Msg {
        seq: u64,
        s: Uuid,
        pt: PayloadKind,
        #[serde(default)]
        z: bool,
    },
    /// `code` says why the center or the other end closed the session.
    #[serde(rename = "close")]
    Close {
        seq: u64,
        s: Uuid,
        #[serde(default)]
        code: Option<String>,
    },
    /// Center-initiated outcome of the published shares; sent only after this
    /// Host called `hub.shares.publish` on the link.
    #[serde(rename = "share_status")]
    ShareStatus { seq: u64 },
    /// The peer's cumulative delivered bytes of a flow-controlled session.
    #[serde(rename = "credit")]
    Credit { s: Uuid, c: u64 },
    /// Hint to open the link for `lane` (only `bulk` is defined); sent only to
    /// a main link that declared `bulk`.
    #[serde(rename = "lane")]
    Lane { lane: String },
}

/// A center-opened session; only `automation` is defined.
#[derive(Debug, Deserialize)]
pub(super) struct Service {
    /// What the center opened the session for.
    pub(super) kind: String,
}

impl Service {
    /// Whether this is an automation session; other kinds are refused.
    pub(super) fn is_automation(&self) -> bool {
        self.kind == "automation"
    }
}

impl Inbound {
    /// Sequence number of a sequenced frame.
    pub(super) const fn seq(&self) -> Option<u64> {
        match self {
            Self::Open { seq, .. }
            | Self::Accept { seq, .. }
            | Self::Msg { seq, .. }
            | Self::Close { seq, .. }
            | Self::Reply { seq, .. }
            | Self::ShareStatus { seq } => Some(*seq),
            Self::Welcome { .. }
            | Self::Ack { .. }
            | Self::Error { .. }
            | Self::Credit { .. }
            | Self::Lane { .. } => None,
        }
    }
}

/// Encode one frame.
///
/// # Errors
/// Returns `Error::Protocol` when the payload exceeds the protocol limit.
pub(super) fn encode(header: &Outbound, payload: &[u8]) -> Result<Bytes, Error> {
    if payload.len() > MAX_PAYLOAD {
        return Err(Error::Protocol);
    }
    let header = serde_json::to_vec(header).map_err(|_| Error::Protocol)?;
    let length = u16::try_from(header.len()).map_err(|_| Error::Protocol)?;
    let mut frame = Vec::with_capacity(2 + header.len() + payload.len());
    frame.extend_from_slice(&length.to_be_bytes());
    frame.extend_from_slice(&header);
    frame.extend_from_slice(payload);
    Ok(frame.into())
}

/// Split one frame into its header and payload without copying the payload.
///
/// # Errors
/// Returns `Error::Protocol` for truncated, oversized or unrecognized frames.
pub(super) fn decode(frame: &Bytes) -> Result<(Inbound, Bytes), Error> {
    let [high, low, ..] = frame.as_ref() else {
        return Err(Error::Protocol);
    };
    let length = usize::from(u16::from_be_bytes([*high, *low]));
    if length > MAX_HEADER || frame.len() < 2 + length || frame.len() - 2 - length > MAX_PAYLOAD {
        return Err(Error::Protocol);
    }
    let header = serde_json::from_slice(&frame[2..2 + length]).map_err(|_| Error::Protocol)?;
    Ok((header, frame.slice(2 + length..)))
}

#[cfg(test)]
mod tests;
