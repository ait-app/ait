use model::ErrorCode;

mod wire_budgets;

#[test]
fn provider_failures_keep_public_codes_messages_and_retry_semantics() {
    use super::ErrorCode as ProviderError;

    for (business, expected, retryable) in [
        (ProviderError::InvalidMessage, "invalid_message", false),
        (
            ProviderError::WorkingDirectoryUnavailable,
            "working_directory_unavailable",
            false,
        ),
        (
            ProviderError::UnsupportedCapability,
            "unsupported_capability",
            false,
        ),
        (ProviderError::MethodNotFound, "method_not_found", false),
        (ProviderError::AgentIo, "agent_io", true),
        (
            ProviderError::ProviderSignInRequired,
            "provider_sign_in_required",
            false,
        ),
        (ProviderError::AgentNotFound, "agent_not_found", false),
        (
            ProviderError::IdempotencyConflict,
            "idempotency_conflict",
            false,
        ),
        (ProviderError::CatalogBusy, "catalog_busy", true),
        (
            ProviderError::UnsupportedFormat,
            "unsupported_format",
            false,
        ),
        (ProviderError::RegistryIo, "registry_io", true),
    ] {
        let error = ErrorCode::from(business);
        assert_eq!(serde_json::to_value(error).unwrap(), expected);
        assert_ne!(error.message(), "");
        assert_eq!(error.retryable(), retryable);
    }
}
