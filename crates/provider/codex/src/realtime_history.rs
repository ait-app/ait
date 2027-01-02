//! Read chronological display windows from a newest-first native timeline.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Write};

use serde_json::{Value, json};

use super::{Transport, discovery, native_sessions, realtime_timeline};
use provider_core::ports::agent_session::AgentSessionError;
use provider_core::ports::native_history::{HistoryError, HistoryFailure, HistoryPage};
use provider_core::protocol::timeline::NativeItem;

const METHOD: &str = "thread/timeline/list";
const MAX_ENTRIES: usize = 32_768;
const PAGE_SIZE: usize = 100;
const MAX_PAGES: usize = 512;

type ItemKey = (String, String);

#[derive(Debug)]
enum Entry {
    TurnStarted(String),
    Ordinary(ItemKey),
    Promotion(ItemKey),
    Voice(NativeItem),
}

#[derive(Debug, Default)]
struct Projection {
    entries: Vec<Entry>,
    ordinary: BTreeMap<ItemKey, Vec<NativeItem>>,
    stamps: BTreeMap<String, String>,
    voice: realtime_timeline::Timeline,
    voice_ids: BTreeSet<String>,
    count: usize,
    bytes: usize,
    position: Option<u64>,
}

impl Projection {
    fn error(&self, page: usize, failure: HistoryFailure) -> AgentSessionError {
        AgentSessionError::History(HistoryError {
            method: METHOD,
            page,
            bytes: self.bytes,
            failure,
        })
    }

    fn push(
        &mut self,
        entry: &Value,
        page: usize,
        created: &str,
        images: &provider_native::images::ImageStore,
    ) -> Result<(), AgentSessionError> {
        self.count += 1;
        if self.count > MAX_ENTRIES {
            return Err(self.error(
                page,
                HistoryFailure::Limit {
                    resource: "canonical entries",
                    limit: MAX_ENTRIES,
                    actual: self.count,
                },
            ));
        }
        let position = entry["position"].as_u64().ok_or_else(|| {
            self.error(
                page,
                HistoryFailure::Protocol("missing or invalid position"),
            )
        })?;
        if self.position.is_some_and(|previous| position >= previous) {
            return Err(self.error(
                page,
                HistoryFailure::Protocol("duplicate or out-of-order position"),
            ));
        }
        self.position = Some(position);
        self.project(entry, created, images)
            .map_err(|error| match error {
                AgentSessionError::History(_) => error,
                _ => self.error(
                    page,
                    HistoryFailure::Protocol("invalid entry or image projection"),
                ),
            })?;
        Ok(())
    }

    fn project(
        &mut self,
        entry: &Value,
        created: &str,
        images: &provider_native::images::ImageStore,
    ) -> Result<(), AgentSessionError> {
        let projected = match entry["type"].as_str() {
            Some("turnStarted") => {
                let turn = native_sessions::text(entry, "turnId")?.to_owned();
                if !entry["startedAt"].is_null() {
                    self.stamps.insert(
                        turn.clone(),
                        native_sessions::timestamp(&entry["startedAt"])?,
                    );
                }
                Entry::TurnStarted(turn)
            }
            Some("item") => {
                let turn = native_sessions::text(entry, "turnId")?;
                let id = native_sessions::text(&entry["item"], "id")?;
                let key = (turn.to_owned(), id.to_owned());
                if self.ordinary.contains_key(&key) {
                    return Err(AgentSessionError::Failed);
                }
                let items = discovery::timeline_items(&entry["item"], turn, created, images)?;
                for item in &items {
                    self.bytes += display_bytes(item)?;
                }
                self.ordinary.insert(key.clone(), items);
                Entry::Ordinary(key)
            }
            Some("realtime") if entry["item"]["type"] == "bemItemPromoted" => {
                let native = &entry["item"];
                Entry::Promotion((
                    native_sessions::text(native, "turnId")?.to_owned(),
                    native_sessions::text(native, "itemId")?.to_owned(),
                ))
            }
            Some("realtime") => {
                let Some(item) = realtime_timeline::project(&entry["item"], created)? else {
                    return Ok(());
                };
                if !self.voice_ids.insert(item.key.clone()) {
                    return Err(AgentSessionError::Failed);
                }
                self.voice.remember(&item)?;
                self.bytes += display_bytes(&item)?;
                Entry::Voice(item)
            }
            Some("turnCompleted") => return Ok(()),
            _ => return Err(AgentSessionError::Failed),
        };
        self.entries.push(projected);
        Ok(())
    }

    fn unresolved_promotion(&self) -> bool {
        self.entries
            .iter()
            .any(|entry| matches!(entry, Entry::Promotion(key) if !self.ordinary.contains_key(key)))
    }

    fn ready(&self) -> bool {
        if self.unresolved_promotion() {
            return false;
        }
        self.entries
            .iter()
            .any(|row| matches!(row, Entry::Voice(_)))
            || self.ordinary.values().any(|items| !items.is_empty())
    }

    fn finish(mut self, created: &str, page: usize) -> Result<Vec<NativeItem>, AgentSessionError> {
        // Validate associations before removing items: a source can precede or follow a promotion.
        if self.unresolved_promotion() {
            return Err(self.error(
                page,
                HistoryFailure::Protocol("promotion has no source item"),
            ));
        }
        let mut timestamp = created.to_owned();
        let mut output = Vec::new();
        let mut identities = BTreeSet::new();
        // Pages arrived newest first. Only compact projections survive to this chronological pass.
        for entry in self.entries.into_iter().rev() {
            let items = match entry {
                Entry::TurnStarted(turn) => {
                    if let Some(stamp) = self.stamps.get(&turn) {
                        timestamp.clone_from(stamp);
                    }
                    continue;
                }
                Entry::Ordinary(key) | Entry::Promotion(key) => {
                    self.ordinary.remove(&key).unwrap_or_default()
                }
                Entry::Voice(item) => vec![item],
            };
            for mut item in items {
                item.timestamp.clone_from(
                    item.turn_id
                        .as_ref()
                        .and_then(|turn| self.stamps.get(turn))
                        .unwrap_or(&timestamp),
                );
                if self.voice.retain_handoff(&mut item) && identities.insert(item.key.clone()) {
                    output.push(item);
                }
            }
        }
        Ok(output)
    }
}

#[derive(Default)]
struct ByteCount(usize);

impl Write for ByteCount {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 += bytes.len();
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn display_bytes(item: &NativeItem) -> Result<usize, AgentSessionError> {
    let mut count = ByteCount::default();
    serde_json::to_writer(&mut count, item).map_err(|_| AgentSessionError::Failed)?;
    Ok(count.0)
}

/// Complete operations need authoritative history. Browsing stops at the next display window.
#[derive(Clone, Copy)]
pub(super) enum Read<'a> {
    Complete,
    Page(Option<&'a str>),
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Cursor {
    thread: String,
    token: String,
    position: u64,
    page: usize,
}

/// Read and project one page at a time, returning `None` only for an unsupported first RPC.
/// Returns payload-free RPC, protocol or display-budget errors; native history is never changed.
pub(super) async fn read(
    transport: &mut Transport,
    thread: &Value,
    images: &provider_native::images::ImageStore,
) -> Result<Option<Vec<NativeItem>>, AgentSessionError> {
    Ok(window(transport, thread, images, Read::Complete)
        .await?
        .map(|page| page.entries))
}

/// Project a bounded window. Only an unsupported initial method may use the legacy read.
/// The continuation carries the position fence across independent app-server processes.
pub(super) async fn window(
    transport: &mut Transport,
    thread: &Value,
    images: &provider_native::images::ImageStore,
    read: Read<'_>,
) -> Result<Option<HistoryPage>, AgentSessionError> {
    let id = native_sessions::text(thread, "id")?;
    let created = native_sessions::timestamp(&thread["createdAt"])?;
    let mut projection = Projection::default();
    let mut cursors = BTreeSet::new();
    let mut cursor = None;
    let mut page_number: usize = 0;
    if let Read::Page(Some(saved)) = read {
        let saved: Cursor = serde_json::from_str(saved).map_err(|_| AgentSessionError::Failed)?;
        if saved.thread != id || saved.page == 0 || !valid_token(&saved.token) {
            return Err(AgentSessionError::Failed);
        }
        projection.position = Some(saved.position);
        page_number = saved.page;
        cursor = Some(saved.token);
        cursors.insert(cursor.clone());
    }
    for _ in 0..MAX_PAGES {
        page_number = page_number
            .checked_add(1)
            .ok_or(AgentSessionError::Failed)?;
        let result = transport
            .request(
                METHOD,
                json!({"threadId":id,"cursor":cursor,"limit":PAGE_SIZE}),
            )
            .await;
        let Some(page) = parse_page(result, &projection, page_number)? else {
            return Ok(None);
        };
        // Release each raw row after projection, before requesting the next page.
        for entry in page.data.into_iter().rev() {
            projection.push(&entry, page_number, &created, images)?;
        }
        let Some(token) = page.next else {
            return Ok(Some(HistoryPage {
                entries: projection.finish(&created, page_number)?,
                older: None,
            }));
        };
        cursor = Some(token.clone());
        if !cursors.insert(cursor.clone()) {
            return Err(projection.error(page_number, HistoryFailure::Protocol("cursor cycle")));
        }
        // A voice session can promote an item on either side of a page boundary and
        // repeat a transcript in a handoff. Keep that association together during projection.
        if matches!(read, Read::Page(_)) && !page.inside_voice && projection.ready() {
            let position = projection.position.ok_or(AgentSessionError::Failed)?;
            let saved = Cursor {
                thread: id.to_owned(),
                token,
                position,
                page: page_number,
            };
            let entries = projection.finish(&created, page_number)?;
            return Ok(Some(HistoryPage {
                entries,
                older: Some(serde_json::to_string(&saved).map_err(|_| AgentSessionError::Failed)?),
            }));
        }
    }
    Err(projection.error(
        page_number,
        HistoryFailure::Limit {
            resource: "pages",
            limit: MAX_PAGES,
            actual: MAX_PAGES + 1,
        },
    ))
}

fn valid_token(token: &str) -> bool {
    !token.is_empty() && token.len() <= 4096 && !token.chars().any(char::is_control)
}

struct NativePage {
    data: Vec<Value>,
    next: Option<String>,
    inside_voice: bool,
}

fn parse_page(
    result: Result<Value, AgentSessionError>,
    projection: &Projection,
    page_number: usize,
) -> Result<Option<NativePage>, AgentSessionError> {
    let mut page = match result {
        Err(AgentSessionError::Unavailable) if page_number == 1 => return Ok(None),
        Ok(page) => page,
        Err(error) => {
            let reason = match error {
                AgentSessionError::Unavailable => "method unavailable after pagination began",
                AgentSessionError::Failed => "transport or provider failure",
                AgentSessionError::Rejected => "request rejected",
                AgentSessionError::Busy => "session busy",
                AgentSessionError::SignInRequired => "sign-in required",
                AgentSessionError::CommandCatalogChanged => "command catalog changed",
                AgentSessionError::History(_) => return Err(error),
            };
            return Err(projection.error(page_number, HistoryFailure::Rpc(reason)));
        }
    };
    let Some(Value::Array(data)) = page.as_object_mut().and_then(|page| page.remove("data")) else {
        return Err(projection.error(
            page_number,
            HistoryFailure::Protocol("data is not an array"),
        ));
    };
    if data.len() > PAGE_SIZE {
        return Err(projection.error(page_number, HistoryFailure::Protocol("oversized page")));
    }
    let next = match page
        .as_object_mut()
        .and_then(|page| page.remove("nextCursor"))
    {
        Some(Value::Null) => None,
        Some(Value::String(cursor)) if valid_token(&cursor) => Some(cursor),
        _ => {
            return Err(
                projection.error(page_number, HistoryFailure::Protocol("invalid next cursor"))
            );
        }
    };
    Ok(Some(NativePage {
        data,
        next,
        inside_voice: page["activeRealtimeSessionAtPageStart"].is_string(),
    }))
}

#[cfg(test)]
mod tests;
