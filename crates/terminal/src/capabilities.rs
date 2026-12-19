//! Crate-owned method declarations.

use model::methods::MethodSpec;

/// Return every method implemented by this crate for negotiation and envelope validation.
/// # Returns
/// Static names and message directions, independent of host installation or backend availability.
pub fn implemented_methods() -> impl Iterator<Item = MethodSpec> {
    crate::connection::METHODS.iter().copied()
}

#[cfg(test)]
mod tests;
