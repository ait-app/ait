//! Browser method declarations.

use model::methods::MethodSpec;

/// Return every component-owned method for negotiation and message validation.
/// # Returns
/// Method names and message directions, including events, without selecting a request handler.
pub fn implemented_methods() -> impl Iterator<Item = MethodSpec> {
    crate::connection::METHODS
        .iter()
        .chain(crate::tunnel::METHODS)
        .copied()
}

#[cfg(test)]
mod tests;
