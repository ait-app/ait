use bot::capabilities as bot;
use browser::capabilities as browser;
use filesystem::capabilities as filesystem;
use metadata::capabilities as metadata;
use provider::capabilities as provider;
use schedule::capabilities as schedule;
use terminal::capabilities as terminal;
use voice::capabilities as voice;

use crate::Services;

/// Merge crate-owned method declarations for negotiation and envelope validation.
pub(super) fn implemented_methods() -> impl Iterator<Item = model::methods::MethodSpec> {
    schedule::implemented_methods()
        .chain(bot::implemented_methods())
        .chain(browser::implemented_methods())
        .chain(voice::implemented_methods())
        .chain(metadata::connection_methods())
        .chain(metadata::implemented_methods())
        .chain(filesystem::implemented_methods())
        .chain(provider::implemented_methods())
        .chain(terminal::implemented_methods())
        .chain(relay::rpc::METHODS.iter().copied())
        .chain(crate::publication::METHODS.iter().copied())
        .chain(crate::shares::rpc::METHODS.iter().copied())
}

/// Supply crate-level installation presence to each owner and collect its installed method names.
pub(super) fn installed_capabilities(services: &Services) -> Vec<String> {
    metadata::connection_methods()
        .chain(metadata::installed_methods(services.metadata.is_some()))
        .chain(filesystem::installed_methods(services.filesystem.is_some()))
        .chain(provider::installed_methods(services.provider.is_some()))
        .chain(terminal::installed_methods(services.terminal.is_some()))
        .chain(voice::installed_methods(services.voice.is_some()))
        .chain(schedule::installed_methods(services.schedule.is_some()))
        .chain(bot::installed_methods(services.bot.is_some()))
        .chain(browser::installed_methods(services.browser.is_some()))
        .chain(relay::rpc::METHODS.iter().copied())
        .chain(crate::publication::METHODS.iter().copied())
        .chain(crate::shares::rpc::METHODS.iter().copied())
        .map(|method| method.name.to_owned())
        .collect()
}

/// Behaviors that need versioned discovery even when their method names already existed.
pub(super) fn features(services: &Services) -> Vec<String> {
    let mut features = vec![
        model::server::single::FEATURE.to_owned(),
        "client-message-chunks-v1".to_owned(),
    ];
    if services.browser.is_some() {
        features.push("workspace-browser-tools-v1".to_owned());
    }
    if services.bot.is_some() {
        features.push("workspace-bots-v2".to_owned());
        features.push("github-app-slug-discovery-v1".to_owned());
        // Separate agent creation and management groups, and Workspace creation (ADR-1046).
        features.push("workspace-bot-permission-groups-v1".to_owned());
        // `manageScope` in Bot permissions limits management to the Bot's own Agents (ADR-1075).
        features.push("workspace-bot-manage-scope-v1".to_owned());
        features.push("workspace-bot-agent-configs-v1".to_owned());
        // Channels carry `access`, which narrows the Bot's grant for their turns (ADR-1076).
        features.push("workspace-bot-channel-access-v1".to_owned());
    }
    if services.metadata.is_some() {
        features.push("workspace-setup-events-v1".to_owned());
        // macOS and Linux can confine Agent writes (ADR-215, ADR-340); other hosts reject
        // sandboxed and read-only creation.
        if cfg!(any(target_os = "macos", target_os = "linux")) {
            features.push("workspace-sandbox-v1".to_owned());
            features.push("workspace-readonly-v1".to_owned());
        }
    }
    if services.filesystem.is_some() {
        // Checkout diffs accept the `all` comparison: the merge base against the working tree.
        features.push("checkout-diff-all-v1".to_owned());
    }
    if services.filesystem.is_some() && services.metadata.is_some() {
        features.push("checkout-git-events-v1".to_owned());
    }
    if let Some(providers) = services
        .filesystem
        .as_ref()
        .map(|filesystem| filesystem.dependencies().forge.providers())
    {
        // Each installed adapter is advertised on its own marker, so a client that knows only
        // one of them keeps its existing behavior.
        for (provider, feature) in [("gitlab", "forge-gitlab-v1"), ("cnb", "forge-cnb-v1")] {
            if providers.contains(&provider) {
                features.push(feature.to_owned());
            }
        }
    }
    if services.metadata.is_some() && services.provider.is_some() {
        features.extend(
            ["directory-sync-v1", "directory-subscriptions-v1"]
                .into_iter()
                .map(str::to_owned),
        );
    }
    if let Some(terminals) = &services.terminal {
        features.push("terminal-activity-v1".to_owned());
        if terminals.outlive_daemon() {
            features.push("terminal-host-v1".to_owned());
        }
    }
    if services.provider.is_some() {
        features.push("activity-log-events-v1".to_owned());
        features.push("agent-session-events-v1".to_owned());
        features.push("agent-timeline-cached-reads-v1".to_owned());
        if services.metadata.is_some() {
            features.push("creation-lifecycle-v1".to_owned());
        }
    }
    features
}

#[cfg(test)]
mod tests;
