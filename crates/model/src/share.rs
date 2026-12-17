//! Resource sharing ports shared by the hub serve link, the local API and the daemon.
//!
//! A Host owns its share settings. Each share grants one group, or the people the owner
//! invited through the center (a direct share), access to a workspace, a project, or the
//! whole node (Host). The daemon publishes the settings to the center over
//! the hub serve link (`hub.shares.publish`) and applies the center's outcome. Guest
//! sessions arrive on the same link with a [`Visitor`]; the bridge hands the visitor to
//! the API in process, and the API confines that connection to the shared
//! [`ShareScope`].

use std::fmt;
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use uuid::Uuid;

/// Obsolete upgrade header. The local API rejects any request bearing this header.
pub const GUEST_HEADER: &str = "x-ait-guest";

/// Loopback download header naming the visiting account the center asserted for a guest
/// download. A token issued on a guest connection serves only that account; without the
/// header only tokens issued by the owner are served.
pub const DOWNLOAD_VISITOR_HEADER: &str = "x-ait-download-visitor";

/// Center method that replaces this Host's published share list.
pub const PUBLISH_METHOD: &str = "hub.shares.publish";

/// A center that can route a share of an individual Agent.
pub const AGENT_SHARES: &str = "agent-shares-v1";

/// A center that verifies client proofs and supplies the visitor's device identity.
pub const VERIFIED_CLIENTS: &str = "verified-clients-v1";

/// A share admits at most this many entries per Host, matching the center.
pub const MAX_SHARES: usize = 64;

/// A share names at most this many recipients, matching the center.
pub const MAX_RECIPIENTS: usize = 100;

/// A publication lists at most this many visitor grants, matching the center.
pub const MAX_VISITORS: usize = 4096;

/// Wire permissions are closed. Unknown values cannot create or admit a grant.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShareRole {
    /// New shares default to observation only.
    #[default]
    Viewer,
    /// Submit work without seeing shared content.
    Submitter,
    /// Observe and operate within the shared scope.
    Collaborator,
    /// A complete capability selection owned by this Host.
    Custom(CustomAccess),
    /// Legacy grants retain their original scope-specific authority.
    Operate,
}

impl ShareRole {
    /// Returns the role identifier for the policy context, excluding custom settings.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Viewer => "viewer",
            Self::Submitter => "submitter",
            Self::Collaborator => "collaborator",
            Self::Custom(_) => "custom",
            Self::Operate => "operate",
        }
    }
}

/// Access to files or terminals in the shared scope.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AccessLevel {
    /// No direct access.
    #[default]
    Disabled,
    /// Observe content.
    View,
    /// Modify files or drive the visitor's terminals.
    Edit,
}

/// Visibility of Agent sessions within the resource.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentVisibility {
    /// No session access.
    #[default]
    Disabled,
    /// Only Agents created with this share and account.
    Own,
    /// All sessions in scope.
    All,
}

/// Instruction and session control scope, always limited to visible Agents.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentControl {
    /// No interaction with existing Agents.
    #[default]
    Disabled,
    /// Only Agents created by this grant.
    Own,
}

/// Git RPC access. Remote review management stays outside custom grants.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GitAccess {
    /// No Git access.
    #[default]
    Disabled,
    /// Inspect the checkout.
    View,
    /// Also change the local checkout.
    Local,
    /// Also push to the configured remote.
    Push,
}

/// Explicit Host limits for a custom grant. Every field is required on the wire.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CustomAccess {
    /// File browser and editor access.
    pub files: AccessLevel,
    /// Allow download tokens for visible files and timeline exports.
    pub download: bool,
    /// Agents visible to the visitor.
    pub agents: AgentVisibility,
    /// Drive Agents created by this grant.
    pub control: AgentControl,
    /// Start Agents in this scope.
    pub create: bool,
    /// Resolve permission requests on controlled Agents.
    pub approve: bool,
    /// Observe terminals or also start and control personal terminals.
    pub terminal: AccessLevel,
    /// Checkout operations.
    pub git: GitAccess,
}

/// Kind of resource a share grants.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResourceKind {
    /// An individual Agent timeline.
    Agent,
    /// One workspace; the key is its workspace ID.
    Workspace,
    /// One project with all its current and future workspaces; the key is its project ID.
    Project,
    /// The whole node (Host); the key is empty.
    Node,
}

/// The resource one share grants, validated from a kind and key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ShareScope {
    /// A single Agent, by its complete stable ID.
    Agent(String),
    /// One workspace, by workspace ID.
    Workspace(String),
    /// One project, by project ID.
    Project(String),
    /// Every project and workspace on this Host.
    Node,
}

impl ShareScope {
    /// Build a scope from its wire form.
    ///
    /// # Arguments
    ///
    /// * `kind` - Resource kind of the share
    /// * `key` - Workspace or project ID; empty for a node share
    ///
    /// # Returns
    ///
    /// `None` when a workspace or project key is blank or a node key is not empty.
    #[must_use]
    pub fn new(kind: ResourceKind, key: &str) -> Option<Self> {
        match kind {
            ResourceKind::Agent => Uuid::parse_str(key)
                .ok()
                .filter(|id| id.to_string() == key)
                .map(|_| Self::Agent(key.to_owned())),
            ResourceKind::Node => key.is_empty().then_some(Self::Node),
            ResourceKind::Workspace if !key.trim().is_empty() => {
                Some(Self::Workspace(key.to_owned()))
            }
            ResourceKind::Project if !key.trim().is_empty() => Some(Self::Project(key.to_owned())),
            ResourceKind::Workspace | ResourceKind::Project => None,
        }
    }

    /// Resource kind of this scope.
    #[must_use]
    pub const fn kind(&self) -> ResourceKind {
        match self {
            Self::Agent(_) => ResourceKind::Agent,
            Self::Workspace(_) => ResourceKind::Workspace,
            Self::Project(_) => ResourceKind::Project,
            Self::Node => ResourceKind::Node,
        }
    }

    /// Resource key of this scope; empty for [`ShareScope::Node`].
    #[must_use]
    pub fn key(&self) -> &str {
        match self {
            Self::Agent(key) | Self::Workspace(key) | Self::Project(key) => key,
            Self::Node => "",
        }
    }
}

/// Kind of client reported by a registered installation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClientKind {
    /// A browser installation.
    Web,
    /// A desktop installation.
    Desktop,
    /// A native mobile installation.
    Mobile,
}

/// The center verified possession of this installation's key.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerifiedClient {
    /// Account-scoped installation.
    pub node_id: Uuid,
    /// Client family, not hardware attestation.
    pub kind: ClientKind,
    /// Display only.
    pub name: String,
}

/// Who opened a guest session and what they may reach, as asserted by the center.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Visitor {
    /// Sharing account, when supplied by the center.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_id: Option<Uuid>,
    /// Installation verified by the center, never by the guest's hello.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<Box<VerifiedClient>>,
    /// Visiting account.
    pub user_id: Uuid,
    /// Display name for attribution; never used for authorization.
    pub display_name: Option<String>,
    /// Unique account handle for attribution; absent from older centers and from accounts
    /// that have not chosen one. Never used for authorization.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    /// Group through which the share is granted; absent for a direct share.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<Uuid>,
    /// Center share identity.
    pub share_id: Uuid,
    /// Kind of the shared resource.
    pub resource_kind: ResourceKind,
    /// Workspace or project ID; empty for a node share.
    pub resource_key: String,
    /// Legacy wire placeholder. Only the Host setting determines the effective permission.
    pub permission: ShareRole,
}

impl Visitor {
    /// Encode the legacy [`GUEST_HEADER`] form for compatibility tests.
    ///
    /// # Panics
    /// Never in practice: every field is a string, UUID, enum or option of one.
    #[must_use]
    pub fn encode(&self) -> String {
        let json = serde_json::to_vec(self).expect("visitor fields serialize to JSON");
        URL_SAFE_NO_PAD.encode(json)
    }

    /// The shared resource, or `None` when kind and key do not form a valid scope.
    #[must_use]
    pub fn scope(&self) -> Option<ShareScope> {
        ShareScope::new(self.resource_kind, &self.resource_key)
    }
}

/// Who may see a share.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Audience {
    /// Every active member of the group.
    Group,
    /// Only the listed recipients.
    Members,
    /// A direct share outside any group: the center admits the people who accepted the
    /// owner's invitation, so the Host lists neither a group nor recipients.
    People,
}

/// One share setting as the daemon publishes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Published {
    /// Kind of the shared resource.
    pub resource_kind: ResourceKind,
    /// Workspace or project ID, unique on this Host; empty for a node share.
    pub resource_key: String,
    /// Group the resource is shared into; absent for [`Audience::People`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<Uuid>,
    /// Legacy wire placeholder. Only the Host setting determines the effective permission.
    pub permission: ShareRole,
    /// Whole group, listed members, or invited people.
    pub audience: Audience,
    /// Recipients for [`Audience::Members`]; empty otherwise.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recipients: Vec<Uuid>,
    /// Name shown to visitors; the center falls back to the directory title.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    /// Project name shown to visitors.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    /// Generated when the user creates the setting and kept while they edit it. The
    /// center records a revocation against it, so this setting never comes back.
    pub setting_id: Uuid,
}

/// Authenticated origin of a dispatched request. Never decoded from business parameters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Actor {
    /// Local or Hub connection of the sole Host owner.
    Owner,
    /// Visiting account and the particular grant checked at admission.
    Guest(Arc<GuestAuthor>),
    /// Agent resolved from the MCP caller context.
    Agent(String),
    /// Center automation, independently confined by its own policy.
    Automation,
    /// Daemon service work without a client identity.
    Internal,
}

/// Snapshot of the authenticated guest at admission. Names are display-only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestAuthor {
    /// The visiting account and share checked at admission.
    #[serde(flatten)]
    pub grant: VisitorGrant,
    /// The sharing account, if known to the center.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_id: Option<Uuid>,
    /// The name in use when this session opened.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    /// Group through which the guest was admitted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<Uuid>,
    /// Name of the group in the accepted Host publication.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_name: Option<String>,
    /// Verified installation, absent for legacy clients.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_id: Option<Uuid>,
    /// Verified client family for rechecking queued Host input against current Cedar rules.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_kind: Option<ClientKind>,
    /// Optional display label of the verified installation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
}

/// Host-resolved sender of an input. Provider imports have no inferred author.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum MessageAuthor {
    /// The owner connection.
    Owner,
    /// A guest and the share used for this input.
    Guest(GuestAuthor),
    /// An Agent submitted the input through MCP.
    Agent {
        /// Display identifier only. Do not expose another session's title or full ID.
        short_id: String,
    },
}

impl Actor {
    /// Sender identity for an admission receipt. Automation and daemon work remain unattributed.
    #[must_use]
    pub fn message_author(&self) -> Option<MessageAuthor> {
        match self {
            Self::Owner => Some(MessageAuthor::Owner),
            Self::Guest(author) => Some(MessageAuthor::Guest(author.as_ref().clone())),
            Self::Agent(id) => Some(MessageAuthor::Agent {
                short_id: id.chars().take(8).collect(),
            }),
            Self::Automation | Self::Internal => None,
        }
    }
}

/// One visiting account's access through one share.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisitorGrant {
    /// Center share identity.
    pub share_id: Uuid,
    /// Visiting account.
    pub user_id: Uuid,
}

/// What the daemon publishes: its complete share list and the visitors it holds state for.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Publication {
    /// Grows with every change of `shares`.
    pub revision: u64,
    /// The complete share list.
    pub shares: Vec<Published>,
    /// Grants whose guests left terminals or Agents here; the center reports those that
    /// lose access in [`Outcome::denied`], even while their share stays accepted.
    pub visitors: Vec<VisitorGrant>,
}

/// A published entry the center accepted.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Accepted {
    /// Stable center identity.
    pub share_id: Uuid,
    /// Resource kind of the entry.
    pub resource_kind: ResourceKind,
    /// Resource key of the entry.
    pub resource_key: String,
    /// Group of the entry; absent for a direct share.
    #[serde(default)]
    pub group_id: Option<Uuid>,
    /// Setting the outcome is for.
    pub setting_id: Uuid,
    /// Recipients that are not active members right now; they are not admitted.
    #[serde(default)]
    pub missing_recipients: Vec<Uuid>,
}

/// A published entry the center refused.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rejected {
    /// Resource kind of the entry.
    pub resource_kind: ResourceKind,
    /// Resource key of the entry.
    pub resource_key: String,
    /// Group of the entry; absent for a direct share.
    #[serde(default)]
    pub group_id: Option<Uuid>,
    /// Setting the outcome is for.
    pub setting_id: Uuid,
    /// Reason: `group_inactive`, `not_member`, `revoked`, `missing_name` or `no_recipients`.
    pub code: String,
}

/// A group the Host owner belongs to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    /// Group identity.
    pub group_id: Uuid,
    /// Display name.
    pub name: String,
    /// `active` or `suspended`.
    pub status: String,
    /// The owner's role, `admin` or `member`.
    pub my_role: String,
}

/// The center's outcome for the latest publication, from a reply or a `share_status` frame.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    /// Revision of the publication the outcome applies to.
    pub revision: u64,
    /// Accepted entries with their identities.
    pub accepted: Vec<Accepted>,
    /// Refused entries with reasons.
    pub rejected: Vec<Rejected>,
    /// Visitors that lost access to a share that is still accepted.
    #[serde(default)]
    pub denied: Vec<VisitorGrant>,
    /// The owner's current groups.
    pub groups: Vec<Group>,
}

/// Daemon-owned share settings, implemented by the local API.
///
/// The publication loop reads [`ShareBook::publication`] whenever
/// [`ShareBook::changes`] advances or a fresh serve link appears, and feeds every
/// center outcome back through [`ShareBook::apply`].
pub trait ShareBook: fmt::Debug + Send + Sync {
    /// The complete list to publish, with a revision that grows with every change, and
    /// the visitors this Host holds state for.
    fn publication(&self) -> Publication;

    /// Advances whenever the list to publish changes.
    fn changes(&self) -> watch::Receiver<u64>;

    /// Record the center's outcome: identities of accepted entries, removal of revoked
    /// ones, and the owner's groups. Outcomes for an older revision or another setting
    /// are ignored. Guest sessions of shares that are no longer accepted, and of denied
    /// visitors, end with their terminals and agent runs.
    fn apply(&self, outcome: Outcome);
}

#[cfg(test)]
mod tests;
