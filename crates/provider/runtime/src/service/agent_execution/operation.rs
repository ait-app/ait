//! Closed worker operations and their ownership requirements. Wire names are decoded at admission.

use model::methods::{routable, split};

use crate::rpc::ErrorCode;

/// The resource an operation must read or exclusively own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Access {
    Catalog,
    Discovery,
    Read,
    Create,
    WorkspaceCreate,
    Native,
    Bot,
    Mutation,
    Timeline,
    Session,
    Side,
}

/// A validated identity location; parent and plugin identities cannot fall through as free reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Target {
    Agent,
    Parent,
    AppendedAgent,
}

impl Target {
    /// Return the JSON pointer used only when adapting the wire request.
    pub(crate) const fn pointer(self) -> &'static str {
        match self {
            Self::Agent => "/agentId",
            Self::Parent => "/parentAgentId",
            Self::AppendedAgent => "/request/agentId",
        }
    }
}

/// Every operation accepted by the native worker, including trusted host-only commands, each
/// named by the wire method it answers. In-process callers name the operation directly; wire
/// requests are decoded once at admission.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Operation {
    /// `agent.create.request`.
    Create,
    /// `agent.resume.request`.
    Resume,
    /// `agent.message.send.request`.
    Send,
    /// `agent.queue.update.request`.
    QueueUpdate,
    /// `agent.cancel.request`.
    Cancel,
    /// `agent.finish.wait.request`.
    Wait,
    /// `agent.model.set.request`.
    Model,
    /// `agent.model_preset.select.request`.
    ModelPreset,
    /// `agent.model_preset.context.request`.
    ModelPresetContext,
    /// `agent.thinking.set.request`.
    Thinking,
    /// `agent.config.apply.request`.
    Configure,
    /// `agent.mode.set.request`.
    Mode,
    /// `agent.feature.set.request`.
    Feature,
    /// `agent.permission.resolve.request`.
    Permission,
    /// `provider.sessions.recent.list.request`.
    RecentSessions,
    /// `provider.sessions.preview.get.request`.
    SessionPreview,
    /// `agent.import.request`.
    Import,
    /// `agent.refresh.request`.
    Refresh,
    /// `agent.fork_context.request`.
    ForkContext,
    /// `agent.rewind.request`.
    Rewind,
    /// `agent.commands.list.request`.
    Commands,
    /// `agent.commands.list.v2.request`.
    CommandsV2,
    /// `agent.provider_subagents.list.request`.
    Subagents,
    /// `agent.subagents.list.request`.
    UnifiedSubagents,
    /// `agent.subagents.guide.request`.
    ChildGuide,
    /// `agent.subagents.stop.request`.
    ChildStop,
    /// `agent.provider_subagents.timeline.get.request`.
    ChildTimeline,
    /// `provider.connection.request`.
    Connection,
    /// `provider.diagnostic.request`.
    Diagnostic,
    /// `provider.mcp.list.request`: the MCP servers a session in a directory would load.
    McpServers,
    /// `provider.presets.describe.request`.
    PresetDescribe,
    /// `provider.presets.list.request`.
    PresetList,
    /// `provider.presets.save.request`.
    PresetSave,
    /// `provider.presets.delete.request`.
    PresetDelete,
    /// `provider.usage.list.request`.
    Usage,
    /// `provider.usage.get.request`.
    UsageGet,
    /// `provider.usage.ledger.request`.
    UsageLedger,
    /// `agent.statistics.get.request`.
    Statistics,
    /// `provider.available.list.request`.
    Available,
    /// `internal.provider.availability`: availability from discovered entries, for daemon
    /// status and diagnostics; waits only for a Provider that has no answer yet.
    KnownAvailable,
    /// `provider.models.list.request`.
    Models,
    /// `provider.modes.list.request`.
    Modes,
    /// `provider.features.list.request`.
    Features,
    /// `provider.snapshot.get.request`.
    Snapshot,
    /// `provider.snapshot.refresh.request`.
    RefreshSnapshot,
    /// `agent.get.request`.
    Get,
    /// `agent.list.request`.
    List,
    /// `agent.history.get.request`.
    History,
    /// `agent.update.request`.
    Update,
    /// `agent.archive.request`.
    Archive,
    /// `agent.delete.request`.
    Delete,
    /// `agent.detach.request`.
    Detach,
    /// `agent.attention.clear.request`.
    ClearAttention,
    /// `agent.items.close.request`.
    CloseItems,
    /// `agent.timeline.get.request`.
    Timeline,
    /// `agent.timeline.search.request`.
    SearchTimeline,
    /// `agent.timeline.list_prompts.request`.
    Prompts,
    /// `internal.bot`.
    Bot,
    /// `internal.workspace.agent.create`.
    WorkspaceCreate,
    /// `internal.workspace.retire`.
    RetireWorkspaces,
    /// `internal.agent.directory.prepare`.
    PrepareDirectory,
    /// `internal.agent.identities.resolve`.
    ResolveIdentities,
    /// `internal.voice.send`.
    VoiceSend,
    /// `internal.voice.status`.
    VoiceStatus,
    /// `internal.voice.cancel`.
    VoiceCancel,
    /// `internal.realtime.start`.
    Realtime,
    /// `internal.timeline.append`.
    AppendTimeline,
    /// `internal.execution.wake`.
    Wake,
    /// `agent.side_question.ask.request`.
    SideAsk,
    /// `agent.side_question.cancel.request`.
    SideCancel,
    /// `agent.side_question.history.request`.
    SideHistory,
    /// `agent.side_question.transfer.request`.
    SideTransfer,
}

impl Operation {
    /// Decode a wire method before reserving or mutating native resources.
    ///
    /// The name is matched segment by segment: the root selects the `agent`, `provider` or
    /// host-only `internal` table, and each table matches only the segments after it.
    ///
    /// # Arguments
    /// * `name` - Full canonical method name, with or without its `.request` suffix.
    ///
    /// # Errors
    /// Unknown and connection-owned methods are not worker operations.
    pub(crate) fn parse(name: &str) -> Result<Self, ErrorCode> {
        match split(routable(name)) {
            ("agent", path) => Self::agent(path),
            ("provider", path) => Self::provider(path),
            ("internal", path) => Self::internal(path),
            _ => None,
        }
        .ok_or(ErrorCode::MethodNotFound)
    }

    /// Match the segments after `agent`.
    fn agent(path: &str) -> Option<Self> {
        Some(match split(path) {
            ("create", "") => Self::Create,
            ("resume", "") => Self::Resume,
            ("message", "send") => Self::Send,
            ("queue", "update") => Self::QueueUpdate,
            ("cancel", "") => Self::Cancel,
            ("finish", "wait") => Self::Wait,
            ("model", "set") => Self::Model,
            ("model_preset", "select") => Self::ModelPreset,
            ("model_preset", "context") => Self::ModelPresetContext,
            ("thinking", "set") => Self::Thinking,
            ("config", "apply") => Self::Configure,
            ("mode", "set") => Self::Mode,
            ("feature", "set") => Self::Feature,
            ("permission", "resolve") => Self::Permission,
            ("import", "") => Self::Import,
            ("refresh", "") => Self::Refresh,
            ("fork_context", "") => Self::ForkContext,
            ("rewind", "") => Self::Rewind,
            ("commands", "list") => Self::Commands,
            ("commands", "list.v2") => Self::CommandsV2,
            ("provider_subagents", "list") => Self::Subagents,
            ("provider_subagents", "timeline.get") => Self::ChildTimeline,
            ("subagents", action) => match action {
                "list" => Self::UnifiedSubagents,
                "guide" => Self::ChildGuide,
                "stop" => Self::ChildStop,
                _ => return None,
            },
            ("statistics", "get") => Self::Statistics,
            ("get", "") => Self::Get,
            ("list", "") => Self::List,
            ("history", "get") => Self::History,
            ("update", "") => Self::Update,
            ("archive", "") => Self::Archive,
            ("delete", "") => Self::Delete,
            ("detach", "") => Self::Detach,
            ("attention", "clear") => Self::ClearAttention,
            ("items", "close") => Self::CloseItems,
            ("timeline", action) => match action {
                "get" => Self::Timeline,
                "search" => Self::SearchTimeline,
                "list_prompts" => Self::Prompts,
                _ => return None,
            },
            ("side_question", action) => match action {
                "ask" => Self::SideAsk,
                "cancel" => Self::SideCancel,
                "history" => Self::SideHistory,
                "transfer" => Self::SideTransfer,
                _ => return None,
            },
            _ => return None,
        })
    }

    /// Match the segments after `provider`.
    fn provider(path: &str) -> Option<Self> {
        Some(match split(path) {
            ("sessions", "recent.list") => Self::RecentSessions,
            ("sessions", "preview.get") => Self::SessionPreview,
            ("connection", "") => Self::Connection,
            ("diagnostic", "") => Self::Diagnostic,
            ("mcp", "list") => Self::McpServers,
            ("presets", action) => match action {
                "describe" => Self::PresetDescribe,
                "list" => Self::PresetList,
                "save" => Self::PresetSave,
                "delete" => Self::PresetDelete,
                _ => return None,
            },
            ("usage", action) => match action {
                "list" => Self::Usage,
                "get" => Self::UsageGet,
                "ledger" => Self::UsageLedger,
                _ => return None,
            },
            ("available", "list") => Self::Available,
            ("models", "list") => Self::Models,
            ("modes", "list") => Self::Modes,
            ("features", "list") => Self::Features,
            ("snapshot", "get") => Self::Snapshot,
            ("snapshot", "refresh") => Self::RefreshSnapshot,
            _ => return None,
        })
    }

    /// Match the segments after `internal`: trusted host commands that no client can send.
    fn internal(path: &str) -> Option<Self> {
        Some(match split(path) {
            ("bot", "") => Self::Bot,
            ("workspace", "agent.create") => Self::WorkspaceCreate,
            ("workspace", "retire") => Self::RetireWorkspaces,
            ("agent", "directory.prepare") => Self::PrepareDirectory,
            ("agent", "identities.resolve") => Self::ResolveIdentities,
            ("voice", action) => match action {
                "send" => Self::VoiceSend,
                "status" => Self::VoiceStatus,
                "cancel" => Self::VoiceCancel,
                _ => return None,
            },
            ("realtime", "start") => Self::Realtime,
            ("timeline", "append") => Self::AppendTimeline,
            ("execution", "wake") => Self::Wake,
            ("provider", "availability") => Self::KnownAvailable,
            _ => return None,
        })
    }

    /// Return the canonical wire name for downstream protocol projection and diagnostics.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Create => "agent.create.request",
            Self::Resume => "agent.resume.request",
            Self::Send => "agent.message.send.request",
            Self::QueueUpdate => "agent.queue.update.request",
            Self::Cancel => "agent.cancel.request",
            Self::Wait => "agent.finish.wait.request",
            Self::Model => "agent.model.set.request",
            Self::ModelPreset => "agent.model_preset.select.request",
            Self::ModelPresetContext => "agent.model_preset.context.request",
            Self::Thinking => "agent.thinking.set.request",
            Self::Configure => "agent.config.apply.request",
            Self::Mode => "agent.mode.set.request",
            Self::Feature => "agent.feature.set.request",
            Self::Permission => "agent.permission.resolve.request",
            Self::RecentSessions => "provider.sessions.recent.list.request",
            Self::SessionPreview => "provider.sessions.preview.get.request",
            Self::Import => "agent.import.request",
            Self::Refresh => "agent.refresh.request",
            Self::ForkContext => "agent.fork_context.request",
            Self::Rewind => "agent.rewind.request",
            Self::Commands => "agent.commands.list.request",
            Self::CommandsV2 => "agent.commands.list.v2.request",
            Self::Subagents => "agent.provider_subagents.list.request",
            Self::UnifiedSubagents => "agent.subagents.list.request",
            Self::ChildGuide => "agent.subagents.guide.request",
            Self::ChildStop => "agent.subagents.stop.request",
            Self::ChildTimeline => "agent.provider_subagents.timeline.get.request",
            Self::Connection => "provider.connection.request",
            Self::Diagnostic => "provider.diagnostic.request",
            Self::McpServers => "provider.mcp.list.request",
            Self::PresetDescribe => "provider.presets.describe.request",
            Self::PresetList => "provider.presets.list.request",
            Self::PresetSave => "provider.presets.save.request",
            Self::PresetDelete => "provider.presets.delete.request",
            Self::Usage => "provider.usage.list.request",
            Self::UsageGet => "provider.usage.get.request",
            Self::Statistics => "agent.statistics.get.request",
            Self::UsageLedger => "provider.usage.ledger.request",
            Self::Available => "provider.available.list.request",
            Self::KnownAvailable => "internal.provider.availability",
            Self::Models => "provider.models.list.request",
            Self::Modes => "provider.modes.list.request",
            Self::Features => "provider.features.list.request",
            Self::Snapshot => "provider.snapshot.get.request",
            Self::RefreshSnapshot => "provider.snapshot.refresh.request",
            Self::Get => "agent.get.request",
            Self::List => "agent.list.request",
            Self::History => "agent.history.get.request",
            Self::Update => "agent.update.request",
            Self::Archive => "agent.archive.request",
            Self::Delete => "agent.delete.request",
            Self::Detach => "agent.detach.request",
            Self::ClearAttention => "agent.attention.clear.request",
            Self::CloseItems => "agent.items.close.request",
            Self::Timeline => "agent.timeline.get.request",
            Self::SearchTimeline => "agent.timeline.search.request",
            Self::Prompts => "agent.timeline.list_prompts.request",
            Self::SideAsk => "agent.side_question.ask.request",
            Self::SideCancel => "agent.side_question.cancel.request",
            Self::SideHistory => "agent.side_question.history.request",
            Self::SideTransfer => "agent.side_question.transfer.request",
            Self::Bot => "internal.bot",
            Self::WorkspaceCreate => "internal.workspace.agent.create",
            Self::RetireWorkspaces => "internal.workspace.retire",
            Self::PrepareDirectory => "internal.agent.directory.prepare",
            Self::ResolveIdentities => "internal.agent.identities.resolve",
            Self::VoiceSend => "internal.voice.send",
            Self::VoiceStatus => "internal.voice.status",
            Self::VoiceCancel => "internal.voice.cancel",
            Self::Realtime => "internal.realtime.start",
            Self::AppendTimeline => "internal.timeline.append",
            Self::Wake => "internal.execution.wake",
        }
    }

    /// Classify the ownership requirement exhaustively; adding an operation requires a decision.
    pub(crate) const fn access(self) -> Access {
        match self {
            Self::SideAsk | Self::SideCancel | Self::SideHistory | Self::SideTransfer => {
                Access::Side
            }
            Self::Create => Access::Create,
            Self::Resume | Self::Import => Access::Native,
            Self::Send
            | Self::QueueUpdate
            | Self::Cancel
            | Self::Model
            | Self::ModelPreset
            | Self::Thinking
            | Self::Configure
            | Self::Mode
            | Self::Feature
            | Self::Permission
            | Self::Refresh
            | Self::ForkContext
            | Self::Rewind
            | Self::Subagents
            | Self::UnifiedSubagents
            | Self::ChildGuide
            | Self::ChildStop
            | Self::ChildTimeline
            | Self::Update
            | Self::Detach
            | Self::ClearAttention
            | Self::VoiceSend
            | Self::VoiceStatus
            | Self::VoiceCancel
            | Self::Realtime
            | Self::AppendTimeline
            | Self::Wake => Access::Session,
            Self::Wait
            | Self::Get
            | Self::List
            | Self::History
            | Self::UsageLedger
            | Self::Statistics
            | Self::PrepareDirectory
            | Self::ResolveIdentities => Access::Read,
            Self::ModelPresetContext
            | Self::RecentSessions
            | Self::SessionPreview
            | Self::Commands
            | Self::CommandsV2
            | Self::Connection
            | Self::Diagnostic
            | Self::McpServers
            | Self::PresetDescribe
            | Self::PresetList
            | Self::PresetSave
            | Self::PresetDelete
            | Self::Usage
            | Self::UsageGet => Access::Discovery,
            Self::Available
            | Self::KnownAvailable
            | Self::Models
            | Self::Modes
            | Self::Features
            | Self::Snapshot
            | Self::RefreshSnapshot => Access::Catalog,
            Self::Archive | Self::Delete | Self::CloseItems | Self::RetireWorkspaces => {
                Access::Mutation
            }
            Self::Timeline | Self::SearchTimeline | Self::Prompts => Access::Timeline,
            Self::Bot => Access::Bot,
            Self::WorkspaceCreate => Access::WorkspaceCreate,
        }
    }

    /// Whether this operation only reads an Agent, so it may address a Bot's hidden Agent.
    pub(crate) const fn inspects_agent(self) -> bool {
        matches!(
            self,
            Self::Get | Self::Statistics | Self::Timeline | Self::SearchTimeline | Self::Prompts
        )
    }

    /// Select the exact request identity, independently of operation naming conventions.
    pub(crate) const fn target(self) -> Option<Target> {
        match self {
            Self::Send
            | Self::QueueUpdate
            | Self::Cancel
            | Self::Wait
            | Self::Model
            | Self::ModelPreset
            | Self::ModelPresetContext
            | Self::Thinking
            | Self::Configure
            | Self::Mode
            | Self::Feature
            | Self::Permission
            | Self::Refresh
            | Self::ForkContext
            | Self::Rewind
            | Self::Commands
            | Self::CommandsV2
            | Self::Usage
            | Self::UsageGet
            | Self::Get
            | Self::Statistics
            | Self::Update
            | Self::Archive
            | Self::Delete
            | Self::Detach
            | Self::ClearAttention
            | Self::Timeline
            | Self::SearchTimeline
            | Self::Prompts
            | Self::VoiceSend
            | Self::VoiceStatus
            | Self::VoiceCancel
            | Self::Realtime
            | Self::SideAsk
            | Self::SideCancel
            | Self::SideHistory
            | Self::SideTransfer
            | Self::Wake => Some(Target::Agent),
            Self::Subagents
            | Self::UnifiedSubagents
            | Self::ChildTimeline
            | Self::ChildGuide
            | Self::ChildStop => Some(Target::Parent),
            Self::AppendTimeline => Some(Target::AppendedAgent),
            Self::Create
            | Self::Resume
            | Self::RecentSessions
            | Self::SessionPreview
            | Self::Import
            | Self::Connection
            | Self::Diagnostic
            | Self::McpServers
            | Self::PresetDescribe
            | Self::PresetList
            | Self::PresetSave
            | Self::PresetDelete
            | Self::UsageLedger
            | Self::Available
            | Self::KnownAvailable
            | Self::Models
            | Self::Modes
            | Self::Features
            | Self::Snapshot
            | Self::RefreshSnapshot
            | Self::List
            | Self::History
            | Self::CloseItems
            | Self::Bot
            | Self::WorkspaceCreate
            | Self::RetireWorkspaces
            | Self::PrepareDirectory
            | Self::ResolveIdentities => None,
        }
    }
}

#[cfg(test)]
mod tests;
