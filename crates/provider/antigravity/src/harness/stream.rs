//! Incremental, bounded Connect JSON envelopes from the owned native server.
use provider_core::ports::agent_session::AgentSessionError;
use reqwest::Response;
use serde_json::Value;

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

    pub(super) async fn next(&mut self) -> Result<Value, AgentSessionError> {
        loop {
            if self.bytes.len() >= 5 {
                let size = u32::from_be_bytes(
                    self.bytes[1..5]
                        .try_into()
                        .map_err(|_| AgentSessionError::Failed)?,
                ) as usize;
                if size > super::MAX_BODY || self.bytes[0] != 0 {
                    return Err(AgentSessionError::Failed);
                }
                if self.bytes.len() >= size + 5 {
                    let value = serde_json::from_slice(&self.bytes[5..size + 5])
                        .map_err(|_| AgentSessionError::Failed)?;
                    self.bytes.drain(..size + 5);
                    return Ok(value);
                }
            }
            let chunk = self
                .response
                .chunk()
                .await
                .map_err(|_| AgentSessionError::Failed)?
                .ok_or(AgentSessionError::Failed)?;
            if self.bytes.len().saturating_add(chunk.len()) > super::MAX_BODY + 5 {
                return Err(AgentSessionError::Failed);
            }
            self.bytes.extend_from_slice(&chunk);
        }
    }
}
