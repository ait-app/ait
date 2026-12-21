//! A live `AgentSession` owns its counters. Never reconstruct them from a prior session.

use std::collections::HashSet;
use std::time::Instant;

use provider_core::ports::usage_ledger::{
    Generation, MAX_EXACT_COUNTER, RequestUsage, UsageBoundary,
};

use crate::ports::usage_ledger::{AgentStatistics, CallOutcome, GenerationSample};

/// Bound the per-turn deduplication set even for a runaway provider.
const MAX_SEGMENTS: usize = 4096;

#[derive(Debug, Default)]
pub(super) struct Session {
    totals: AgentStatistics,
    foreground: u64,
    turn: Turn,
}

#[derive(Debug, Default)]
struct Turn {
    start: Option<Instant>,
    seen: HashSet<String>,
    foreground: u64,
    unusable_timing: bool,
}

/// Retain a lower bound when a bucket is incomplete or exceeds the wire's exact range.
fn count(sum: &mut Option<u64>, value: Option<u64>, first: bool) -> bool {
    let missing = !first && sum.is_some() != value.is_some();
    if let Some(value) = value {
        let total = sum.unwrap_or_default().saturating_add(value);
        *sum = Some(total.min(MAX_EXACT_COUNTER));
        return missing || total > MAX_EXACT_COUNTER;
    }
    missing
}

/// Optional diagnostics and rate inputs require a complete, exact sum.
fn reported(sum: Option<u64>, value: Option<u64>, first: bool) -> Option<u64> {
    let previous = if first { 0 } else { sum? };
    previous
        .checked_add(value?)
        .filter(|n| *n <= MAX_EXACT_COUNTER)
}

impl Session {
    /// Open `id`, resetting only the turn-specific measurements.
    pub(super) fn begin(&mut self, id: &str) {
        self.turn = Turn {
            start: Some(Instant::now()),
            ..Turn::default()
        };
        let totals = &mut self.totals;
        totals.calls += 1;
        totals.running = true;
        totals.turn_id = Some(id.to_owned());
        totals.turn_requests = None;
        totals.turn_output_tokens = None;
        totals.generation = None;
        totals.first_token_ms = None;
        totals.first_text_ms = None;
        totals.request_duration_ms = None;
        totals.duration_ms = None;
    }

    /// Observe the first nonempty assistant `text`.
    pub(super) fn observe_text(&mut self, text: &str) {
        if self.totals.first_text_ms.is_none() && !text.trim().is_empty() {
            self.totals.first_text_ms = self.elapsed();
        }
    }

    fn elapsed(&self) -> Option<u64> {
        u64::try_from(self.turn.start?.elapsed().as_millis()).ok()
    }

    /// Account for one new `usage` segment, keeping child streams separate.
    pub(super) fn record(&mut self, usage: &RequestUsage) {
        let totals = &mut self.totals;
        if self.turn.seen.len() >= MAX_SEGMENTS || !usage.is_valid() {
            if usage.parent.is_some() {
                totals.child_partial = true;
            } else {
                totals.partial = true;
            }
            return;
        }
        if !self.turn.seen.insert(usage.segment_id.clone()) {
            return;
        }
        let metrics = usage.metrics;
        if usage.parent.is_some() {
            let covered = metrics.input_known
                && metrics.output_known
                && metrics.cache.read
                && metrics.cache.write;
            totals.child_partial |= !usage.complete || !covered;
            let child = usage.input_tokens
                + usage.output_tokens
                + usage.cache_read_tokens
                + usage.cache_write_tokens;
            if child > 0 || covered {
                totals.child_partial |= count(&mut totals.child_tokens, Some(child), true);
            }
            return;
        }
        let first = self.foreground == 0;
        self.foreground += 1;
        let request = usage.boundary == UsageBoundary::Request;
        totals.partial |= !usage.complete || !request;
        totals.requests = reported(totals.requests, request.then_some(1), first);
        totals.partial |= count(
            &mut totals.input_tokens,
            metrics.input_known.then_some(usage.input_tokens),
            first,
        );
        totals.partial |= count(
            &mut totals.output_tokens,
            metrics.output_known.then_some(usage.output_tokens),
            first,
        );
        totals.partial |= count(
            &mut totals.cache_read_tokens,
            metrics.cache.read.then_some(usage.cache_read_tokens),
            first,
        );
        totals.partial |= count(
            &mut totals.cache_write_tokens,
            metrics.cache.write.then_some(usage.cache_write_tokens),
            first,
        );
        totals.reasoning_tokens = reported(totals.reasoning_tokens, usage.reasoning_tokens, first);
        totals.cache_write_1h_tokens = reported(
            totals.cache_write_1h_tokens,
            usage.cache_write_1h_tokens,
            first,
        );
        let previous = if first {
            Some(0.0)
        } else {
            totals.reported_cost_usd
        };
        totals.reported_cost_usd = previous
            .zip(usage.cost_usd_reported)
            .map(|(sum, cost)| sum + cost)
            .filter(|c| c.is_finite());
        self.measure(usage);
    }

    fn measure(&mut self, usage: &RequestUsage) {
        let first = self.turn.foreground == 0;
        self.turn.foreground += 1;
        let totals = &mut self.totals;
        let metrics = usage.metrics;
        let request = usage.boundary == UsageBoundary::Request;
        if first && request {
            totals.first_token_ms = metrics.first_token_ms;
        }
        totals.turn_requests = reported(totals.turn_requests, request.then_some(1), first);
        totals.turn_output_tokens = reported(
            totals.turn_output_tokens,
            metrics.output_known.then_some(usage.output_tokens),
            first,
        );
        totals.request_duration_ms =
            reported(totals.request_duration_ms, metrics.duration_ms, first);
        if let Some(sample) = metrics
            .generation
            .filter(|_| request && !self.turn.unusable_timing)
        {
            self.add_sample(sample);
        }
    }

    fn add_sample(&mut self, sample: Generation) {
        let sum = self.totals.generation.get_or_insert(GenerationSample {
            tokens: 0,
            elapsed_ms: 0,
            content_only: sample.content_only,
            requests: 0,
        });
        if sum.content_only != sample.content_only || sum.tokens > MAX_EXACT_COUNTER - sample.tokens
        {
            self.turn.unusable_timing = true;
            self.totals.generation = None;
            return;
        }
        sum.tokens += sample.tokens;
        sum.elapsed_ms += sample.elapsed_ms;
        sum.requests += 1;
    }

    /// Close the current turn with `outcome` and release the deduplication set.
    pub(super) fn finish(&mut self, outcome: CallOutcome) {
        self.totals.duration_ms = self.elapsed();
        self.totals.running = false;
        self.totals.partial |= outcome != CallOutcome::Completed || self.turn.foreground == 0;
        self.turn = Turn::default();
    }

    /// Copy only the summary across the RPC boundary.
    pub(super) fn snapshot(&self) -> AgentStatistics {
        let mut result = self.totals.clone();
        result.partial |= result.running;
        result
    }
}

#[cfg(test)]
mod tests;
