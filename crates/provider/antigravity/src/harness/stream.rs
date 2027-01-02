//! Incremental, bounded Connect JSON envelopes from the owned native server.
use provider_core::ports::agent_session::AgentSessionError;
use reqwest::Response;
use serde_json::Value;

/// Upper bound on an oversized `flags == 0` frame that can be drained in constant memory.
///
/// Long Antigravity conversations can emit an initial snapshot frame exceeding `MAX_BODY`;
/// skipping it preserves live incremental frames and root steering without unbounded buffering,
/// while corrupted or implausibly large headers still fail closed.
const MAX_SKIP_BODY: usize = 256 * 1024 * 1024;
const SHRINK_BUFFER_THRESHOLD: usize = 64 * 1024;

/// One Connect envelope read from `StreamAgentStateUpdates`.
#[derive(Debug)]
pub(super) enum Frame {
    /// Parsed JSON update within the bounded payload budget.
    Value(Value),
    /// Oversized payload drained in constant memory so subsequent incremental frames continue.
    Skipped { size: usize },
}

pub(super) struct Events {
    response: Response,
    bytes: Vec<u8>,
}

impl Events {
    pub(super) fn new(response: Response) -> Result<Self, AgentSessionError> {
        if !response.status().is_success()
            || response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                != Some("application/connect+json")
        {
            return Err(AgentSessionError::Rejected);
        }
        Ok(Self {
            response,
            bytes: Vec::new(),
        })
    }

    pub(super) async fn next(&mut self) -> Result<Frame, AgentSessionError> {
        self.next_bounded(super::MAX_BODY, MAX_SKIP_BODY).await
    }

    pub(super) async fn next_bounded(
        &mut self,
        max_body: usize,
        max_skip: usize,
    ) -> Result<Frame, AgentSessionError> {
        while self.bytes.len() < 5 {
            self.read_chunk().await?;
        }
        let flags = self.bytes[0];
        let size = u32::from_be_bytes(
            self.bytes[1..5]
                .try_into()
                .map_err(|_| AgentSessionError::Failed)?,
        ) as usize;
        if flags != 0 || size > max_skip {
            return Err(AgentSessionError::Failed);
        }
        if size > max_body {
            self.skip_frame(size).await?;
            return Ok(Frame::Skipped { size });
        }
        let needed = size.checked_add(5).ok_or(AgentSessionError::Failed)?;
        while self.bytes.len() < needed {
            self.read_chunk().await?;
        }
        let value = serde_json::from_slice(&self.bytes[5..needed])
            .map_err(|_| AgentSessionError::Failed)?;
        self.bytes.drain(..needed);
        self.shrink_if_idle();
        Ok(Frame::Value(value))
    }

    async fn read_chunk(&mut self) -> Result<(), AgentSessionError> {
        let chunk = self
            .response
            .chunk()
            .await
            .map_err(|_| AgentSessionError::Failed)?
            .ok_or(AgentSessionError::Failed)?;
        self.bytes.extend_from_slice(&chunk);
        Ok(())
    }

    async fn skip_frame(&mut self, size: usize) -> Result<(), AgentSessionError> {
        self.bytes.drain(..5);
        let mut remaining = size;
        let buffered = remaining.min(self.bytes.len());
        self.bytes.drain(..buffered);
        remaining -= buffered;
        self.shrink_if_idle();
        while remaining > 0 {
            let chunk = self
                .response
                .chunk()
                .await
                .map_err(|_| AgentSessionError::Failed)?
                .ok_or(AgentSessionError::Failed)?;
            if chunk.len() <= remaining {
                remaining -= chunk.len();
            } else {
                self.bytes.extend_from_slice(&chunk[remaining..]);
                remaining = 0;
            }
        }
        Ok(())
    }

    fn shrink_if_idle(&mut self) {
        if self.bytes.is_empty() && self.bytes.capacity() > SHRINK_BUFFER_THRESHOLD {
            self.bytes = Vec::new();
        }
    }
}
