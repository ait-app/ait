//! Measure output only between samples from the same model request.

use std::time::Instant;

use provider_core::ports::usage_ledger::Generation;

/// Estimate the speed sample after the first token from total `tokens` and generation
/// `elapsed_ms`. Omit implausible intervals and short bursts dominated by buffering.
/// `content_only` distinguishes message content from output including reasoning.
#[must_use]
pub fn generation(tokens: u64, elapsed_ms: u64, content_only: bool) -> Option<Generation> {
    if !(2..=9_007_199_254_740_991).contains(&tokens) || !(100..=86_400_000).contains(&elapsed_ms) {
        return None;
    }
    Some(Generation {
        tokens: tokens - 1,
        elapsed_ms,
        content_only,
    })
}

/// First and last nonempty deltas, local to one streamed response.
#[derive(Debug, Default)]
pub struct StreamTiming {
    samples: Option<(Instant, Instant)>,
}

impl StreamTiming {
    /// Record a nonempty delta at the adapter.
    pub fn observe(&mut self) {
        self.observe_at(Instant::now());
    }

    fn observe_at(&mut self, now: Instant) {
        self.samples.get_or_insert((now, now)).1 = now;
    }

    /// Estimate generation for final output `tokens`, omitting single-frame responses.
    #[must_use]
    pub fn measure(&self, tokens: u64) -> Option<Generation> {
        let (first, last) = self.samples?;
        let elapsed = u64::try_from(last.checked_duration_since(first)?.as_millis()).ok()?;
        generation(tokens, elapsed, false)
    }
}

#[cfg(test)]
mod tests;
