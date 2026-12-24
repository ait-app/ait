//! Crate-owned method declarations.

use model::methods::MethodSpec;

/// Return every method implemented by this crate for negotiation and envelope validation.
/// # Returns
/// Static names and message directions, independent of host installation or backend availability.
pub fn implemented_methods() -> impl Iterator<Item = MethodSpec> {
    [
        crate::skills::service::METHODS,
        crate::mcp_servers::service::METHODS,
        crate::rpc::agent_runtime::METHODS,
        crate::dispatch::agent_execution::METHODS,
        crate::rpc::timeline::METHODS,
        crate::dispatch::exports::METHODS,
        crate::dispatch::catalog::METHODS,
    ]
    .into_iter()
    .flat_map(|methods| methods.iter().copied())
}

#[cfg(test)]
mod tests;
