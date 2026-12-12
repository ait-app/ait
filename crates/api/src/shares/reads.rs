//! Personal attention overrides, stored locally and never included in a Hub publication.
use std::collections::BTreeMap;

use model::ErrorCode;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{Grant, Shares, lock};

/// One viewer's override for one version of an Agent's attention.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Mark {
    pub(crate) generation: String,
    pub(crate) unread: bool,
    pub(crate) at: String,
}

/// Only one override per account and Agent. Two shares into a Workspace see the same mark.
pub(super) type Reads = BTreeMap<Uuid, BTreeMap<String, Mark>>;

/// Cap the local receipt document independently of the number of visits or turns.
const MAX_MARKS: usize = 16_384;

impl Shares {
    /// Return this viewer's mark for the given Agent generation, if present.
    pub(crate) fn mark(&self, user: Uuid, id: &str, generation: &str) -> Option<Mark> {
        let book = lock(&self.book);
        let mark = book.reads.get(&user)?.get(id)?;
        (mark.generation == generation).then(|| mark.clone())
    }

    /// Whether a viewer has any local state to incorporate into Workspace summaries.
    pub(crate) fn has_marks(&self, user: Uuid) -> bool {
        lock(&self.book).reads.contains_key(&user)
    }

    /// Save a batch after rechecking the requesting grant. No publication is triggered.
    /// # Errors
    /// Returns a revoked grant, local storage failure or an oversized batch.
    pub(crate) async fn save_marks(
        &self,
        grant: Grant,
        marks: Vec<(String, Mark)>,
    ) -> Result<(), ErrorCode> {
        if marks.is_empty() {
            return Ok(());
        }
        if marks.len() > MAX_MARKS {
            return Err(ErrorCode::ResourceExhausted);
        }
        let (result, commit) = self.mutate(|book| {
            if !book.grants(grant) {
                return (Err(ErrorCode::Forbidden), false);
            }
            book.reads.entry(grant.user_id).or_default().extend(marks);
            trim(&mut book.reads);
            (Ok(()), false)
        });
        result?;
        self.finish(commit).await
    }
}

fn trim(reads: &mut Reads) {
    let count = reads.values().map(BTreeMap::len).sum::<usize>();
    if count <= MAX_MARKS {
        return;
    }
    let mut ages = reads
        .values()
        .flat_map(|marks| marks.values())
        .map(|mark| mark.at.as_str())
        .collect::<Vec<_>>();
    let oldest = ages.select_nth_unstable(count - MAX_MARKS).1.to_string();
    let mut excess = count - MAX_MARKS;
    reads.retain(|_, marks| {
        marks.retain(|_, mark| {
            if mark.at <= oldest && excess > 0 {
                excess -= 1;
                return false;
            }
            true
        });
        !marks.is_empty()
    });
}
