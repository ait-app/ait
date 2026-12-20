//! Discovery replies are tracked independently of the physical WebSocket reader.

/// Client methods implemented by this component; consumed by capability discovery.
pub(crate) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("provider.usage.list.request").read(GuestTarget::Legacy),
    MethodSpec::request("provider.usage.get.request"),
    MethodSpec::request("provider.available.list.request").read(GuestTarget::Catalog),
    MethodSpec::request("provider.models.list.request").read(GuestTarget::Catalog),
    MethodSpec::request("provider.modes.list.request").read(GuestTarget::Catalog),
    MethodSpec::request("provider.features.list.request").read(GuestTarget::Catalog),
    MethodSpec::request("provider.snapshot.get.request").read(GuestTarget::Catalog),
    MethodSpec::request("provider.snapshot.refresh.request").read(GuestTarget::Legacy),
];

use model::Context;
use model::methods::{GuestTarget, Method, MethodSpec};
use model::outbound::QueueError;

use super::State;
use crate::service::agent_execution::AgentExecution;

/// Admit a discovery read on the executor's discovery lane and deliver it from a tracked task.
/// # Errors
/// Returns delivery failure; admission and execution errors use the original request ID.
pub(super) fn request(
    method: &Method,
    context: Context<'_>,
    state: &State,
) -> Result<(), QueueError> {
    super::agent_execution::respond_admitted(
        method,
        context,
        state,
        AgentExecution::admit_discovery,
        (),
    )
}
