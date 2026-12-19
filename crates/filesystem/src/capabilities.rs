//! Crate-owned method declarations.

use model::methods::MethodSpec;

/// Return every method implemented by this crate for negotiation and envelope validation.
/// # Returns
/// Static names and message directions, independent of host installation or backend availability.
pub fn implemented_methods() -> impl Iterator<Item = MethodSpec> {
    [
        crate::git::rpc::METHODS,
        crate::forge::rpc::METHODS,
        crate::files::connection::METHODS,
    ]
    .into_iter()
    .flat_map(|methods| methods.iter().copied())
}

#[cfg(test)]
mod tests;
