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
        .chain(crate::publication::METHODS.iter().copied())
        .chain(crate::shares::rpc::METHODS.iter().copied())
}

/// Behavior markers of the composed services; every crate-level service is always installed.
const FEATURES: &[&str] = &[
    model::server::single::FEATURE,
    "client-message-chunks-v1",
    "workspace-browser-tools-v1",
    "workspace-bots-v2",
    "github-app-slug-discovery-v1",
    "github-merge-v1",
    "github-cache-v1",
    "github-check-parts-v1",
    "github-edit-deltas-v1",
    "github-events-v1",
    "github-choices-v1",
    "github-commits-v1",
    // Separate agent creation and management groups, and Workspace creation (ADR-1046).
    "workspace-bot-permission-groups-v1",
    // `manageScope` in Bot permissions limits management to the Bot's own Agents (ADR-1075).
    "workspace-bot-manage-scope-v1",
    "workspace-bot-agent-configs-v1",
    // Channels carry `access`, which narrows the Bot's grant for their turns (ADR-1076).
    "workspace-bot-channel-access-v1",
    // `bot.message.send` takes inline pictures and Bot turns carry `images`.
    "workspace-bot-images-v1",
    "workspace-setup-events-v1",
    // Checkout diffs accept the `all` comparison: the merge base against the working tree.
    "checkout-diff-all-v1",
    "checkout-git-events-v1",
    "directory-sync-v1",
    "directory-subscriptions-v1",
    "terminal-activity-v1",
    "activity-log-events-v1",
    "agent-session-events-v1",
    "agent-timeline-cached-reads-v1",
    "creation-lifecycle-v1",
    // The `super_workspace` creation source: one Workspace holding a worktree of each
    // selected project (ADR-1160).
    "workspace-super-v1",
    // `workspace.member.add` and `workspace.member.remove` edit the projects of a super
    // workspace (ADR-1236).
    "workspace-super-members-v1",
    // `workspace.turn.rewind` and `workspace.turn.fork` use the checkpoints that turns in
    // LayerFS worktrees leave in the Timeline (ADR-1278).
    "workspace-turn-checkpoints-v1",
];

/// macOS and Linux can confine Agent writes (ADR-215, ADR-340); other hosts reject sandboxed
/// and read-only creation.
#[cfg(any(target_os = "macos", target_os = "linux"))]
const PLATFORM_FEATURES: &[&str] = &["workspace-sandbox-v1", "workspace-readonly-v1"];
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
const PLATFORM_FEATURES: &[&str] = &[];

/// Behaviors that need versioned discovery even when their method names already existed.
/// # Arguments
/// * `services` - The composed services, read only for runtime-dependent markers.
/// # Returns
/// The constant markers, the platform markers, and markers of the Forge adapters and terminal
/// runtime the host actually composed.
pub(super) fn features(services: &Services) -> Vec<String> {
    let mut features: Vec<String> = FEATURES
        .iter()
        .chain(PLATFORM_FEATURES)
        .map(|feature| (*feature).to_owned())
        .collect();
    let providers = services.filesystem.dependencies().forge.providers();
    // Each installed adapter is advertised on its own marker, so a client that knows only
    // one of them keeps its existing behavior.
    features.extend(
        [("gitlab", "forge-gitlab-v1"), ("cnb", "forge-cnb-v1")]
            .into_iter()
            .filter(|(provider, _)| providers.contains(provider))
            .map(|(_, feature)| feature.to_owned()),
    );
    // Without a terminal host, terminals end with the daemon (ADR-345).
    if services.terminal.outlive_daemon() {
        features.push("terminal-host-v1".to_owned());
    }
    features
}

#[cfg(test)]
mod tests;
