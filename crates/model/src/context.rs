use std::sync::{Arc, Mutex};

use serde_json::Value;

use crate::methods::Method;
use crate::outbound::{Outbound, QueueError};
use crate::{ErrorCode, Runtime, ServerMessage};

/// One request as it enters the system, its method already split into segments.
#[derive(Debug)]
pub struct Request {
    /// Connection-local correlation ID.
    pub id: String,
    /// Canonical method name, split once on entry.
    pub method: Method,
    /// Owned business payload.
    pub params: Value,
}

impl Request {
    /// Separate the method, which dispatchers route on, from the payload a [`Context`] carries.
    #[must_use]
    pub fn into_parts(self) -> (Method, Payload) {
        (
            self.method,
            Payload {
                id: self.id,
                params: self.params,
            },
        )
    }
}

/// An admitted request without its method: the correlation ID and the business payload.
#[derive(Debug)]
pub struct Payload {
    /// Connection-local correlation ID.
    pub id: String,
    /// Owned business payload.
    pub params: Value,
}

/// Concrete request resources shared by all capability dispatchers.
///
/// Business services and connection subscriptions are passed separately to their owning crate.
#[derive(Debug)]
pub struct Context<'a> {
    /// Authenticated caller, also retained by private dispatch on behalf of a visitor.
    pub actor: crate::share::Actor,
    /// Admitted request payload consumed exactly once; its method travels beside the Context.
    pub request: Payload,
    /// Shared Tokio task, admission and budget resources.
    pub runtime: &'a Runtime,
    /// Connection-owned, bounded response delivery queue.
    pub outbound: &'a Outbound,
    /// Remaining capacity across every subscription kind on this connection.
    pub available_subscriptions: usize,
}

impl Context<'_> {
    /// Execute an admitted `operation` after preceding shared-budget work completes.
    /// The API bounds pending requests; waiting here avoids rejecting a concurrent capability lane.
    ///
    /// # Arguments
    /// * `method` - The request's method, at the segment position the operation matches from.
    /// * `service` - Installed service the operation runs against.
    /// * `failure` - Error returned when the service is absent or its task fails.
    /// * `operation` - Blocking operation that receives the method and the taken parameters.
    ///
    /// # Errors
    /// Returns admission, service-lock, task or converted business errors.
    pub async fn call<S, R, E>(
        &mut self,
        method: Method,
        service: Option<Arc<Mutex<S>>>,
        failure: ErrorCode,
        operation: fn(&mut S, &Method, Value) -> Result<R, E>,
    ) -> Result<R, ErrorCode>
    where
        S: Send + 'static,
        R: Send + 'static,
        E: Into<ErrorCode> + 'static,
    {
        let params = std::mem::take(&mut self.request.params);
        self.runtime
            .run_queued(service, failure, move |service| {
                operation(service, &method, params).map_err(Into::into)
            })
            .await
    }

    /// Execute one ordinary RPC and send its response or stable error.
    /// Arguments are those of [`Context::call`].
    /// # Errors
    /// Returns an encoding or queue failure when the response cannot be delivered.
    pub async fn rpc<S, E>(
        mut self,
        method: Method,
        service: Option<Arc<Mutex<S>>>,
        failure: ErrorCode,
        operation: fn(&mut S, &Method, Value) -> Result<Value, E>,
    ) -> Result<(), QueueError>
    where
        S: Send + 'static,
        E: Into<ErrorCode> + 'static,
    {
        let result = self.call(method, service, failure, operation).await;
        self.respond(result)
    }

    /// Send one response or error using this request's correlation ID.
    /// # Errors
    /// Returns an encoding or queue failure; no later action should be activated on failure.
    pub fn respond(self, result: Result<Value, ErrorCode>) -> Result<(), QueueError> {
        self.outbound.respond(self.request.id, result)
    }

    /// Send a successful Workspace response before its optional update event.
    /// # Errors
    /// Returns the first encoding or queue failure.
    pub fn workspace(self, value: Value, event: Option<Value>) -> Result<(), QueueError> {
        let outbound = self.outbound;
        self.respond(Ok(value))?;
        if let Some(params) = event {
            outbound.send(&ServerMessage::Event {
                method: "workspace.update".to_owned(),
                params,
            })?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
