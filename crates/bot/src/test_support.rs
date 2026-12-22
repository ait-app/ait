use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use domain::bot::AgentOwner;
use model::ErrorCode;
use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
use model::workspace::worktrees::WorktreeProvisioning;
use persistence::storage::bot::FileStore;
use persistence::storage::registry::{FileBackedProjectRegistry, FileBackedWorkspaceRegistry};
use provider::service::bot_execution::Action;
use secrecy::SecretString;
use serde_json::{Value, json};

use crate::mcp::Scopes;
use crate::ports::{Credentials, Executor};
use crate::service::{Bots, Dependencies};
use crate::state::State;

#[derive(Debug, Default)]
pub(crate) struct Native {
    pub(crate) calls: Mutex<Vec<(AgentOwner, Action)>>,
    messages: Mutex<BTreeMap<String, String>>,
    pub(crate) hold: AtomicBool,
    pub(crate) approval: AtomicBool,
    pub(crate) fail_denial: AtomicBool,
    pub(crate) status: Mutex<Option<Value>>,
    /// Scripted `Action::Create` results, in order; a new system-prompt Agent once exhausted.
    pub(crate) creates: Mutex<VecDeque<Value>>,
}
#[async_trait::async_trait]
impl Executor for Native {
    async fn execute(&self, owner: AgentOwner, action: Action) -> Result<Value, ErrorCode> {
        self.calls.lock().unwrap().push((owner, action.clone()));
        Ok(match action {
            Action::Create { .. } => {
                self.creates.lock().unwrap().pop_front().unwrap_or_else(
                    || json!({"created":true,"instructionDelivery":"system_prompt"}),
                )
            }
            Action::Close { .. } | Action::Cancel { .. } => json!({"ok":true}),
            Action::Release { .. } => json!({"released":true}),
            Action::Send { agent_id, text, .. } => {
                self.messages
                    .lock()
                    .unwrap()
                    .insert(agent_id, input_body(&text));
                json!({"accepted":true})
            }
            Action::Permission { .. } => {
                if self.fail_denial.load(Ordering::SeqCst) {
                    return Err(ErrorCode::AgentIo);
                }
                self.approval.store(false, Ordering::SeqCst);
                json!({"resolved":true})
            }
            Action::Poll { agent_id, .. } | Action::Status { agent_id } => {
                if let Some(status) = self.status.lock().unwrap().as_ref() {
                    return Ok(status.clone());
                }
                if self.approval.load(Ordering::SeqCst) {
                    json!({"status":"permission","final":{"pendingPermissions":[{"id":"approval-1","options":["allow","deny"]}]}})
                } else if self.hold.load(Ordering::SeqCst) {
                    json!({"status":"running"})
                } else {
                    json!({"status":"idle","lastMessage":format!("reply:{}",self.messages.lock().unwrap().get(&agent_id).unwrap())})
                }
            }
        })
    }
}
#[derive(Debug)]
struct NoCredentials;
impl Credentials for NoCredentials {
    fn resolve(&self, _: &str) -> Result<SecretString, ErrorCode> {
        Err(ErrorCode::BotIo)
    }
}

#[derive(Debug)]
struct NoWorktrees;

impl WorktreeProvisioning for NoWorktrees {
    fn prepare_directory(
        &self,
        _: &str,
        _: &domain::workspace::worktrees::DirectoryGit,
    ) -> Result<(), domain::workspace::worktrees::WorktreeCreationError> {
        Err(worktree_unavailable())
    }

    fn archive(
        &self,
        _: &str,
        _: &str,
    ) -> Result<(), domain::workspace::worktrees::WorktreeCreationError> {
        Err(worktree_unavailable())
    }

    fn create(
        &self,
        _: &domain::workspace::worktrees::WorktreeCreation,
        _: &str,
    ) -> Result<
        domain::workspace::worktrees::CreatedWorktreeWorkspace,
        domain::workspace::worktrees::WorktreeCreationError,
    > {
        Err(worktree_unavailable())
    }
}

fn worktree_unavailable() -> domain::workspace::worktrees::WorktreeCreationError {
    domain::workspace::worktrees::WorktreeCreationError {
        code: "test_unavailable",
        message: "Worktrees are unavailable in this fixture".to_owned(),
    }
}

/// Credentials port that keeps stored secrets in memory.
#[derive(Debug, Default)]
pub(crate) struct MemorySecrets(Mutex<BTreeMap<domain::ChannelId, String>>);
impl MemorySecrets {
    pub(crate) fn stored(&self) -> Vec<String> {
        self.0.lock().unwrap().values().cloned().collect()
    }
}
impl Credentials for MemorySecrets {
    fn resolve(&self, _: &str) -> Result<SecretString, ErrorCode> {
        Err(ErrorCode::BotIo)
    }
    fn store(&self, channel: domain::ChannelId, secret: &SecretString) -> Result<(), ErrorCode> {
        use secrecy::ExposeSecret;
        self.0
            .lock()
            .unwrap()
            .insert(channel, secret.expose_secret().to_owned());
        Ok(())
    }
    fn delete(&self, channel: domain::ChannelId) -> Result<(), ErrorCode> {
        self.0.lock().unwrap().remove(&channel);
        Ok(())
    }
}

pub(crate) struct Fixture {
    pub(crate) root: tempfile::TempDir,
    pub(crate) store: Arc<FileStore>,
    pub(crate) workspaces: Arc<FileBackedWorkspaceRegistry>,
    pub(crate) projects: Arc<FileBackedProjectRegistry>,
    pub(crate) native: Arc<Native>,
    pub(crate) scopes: Arc<Scopes>,
}
impl Fixture {
    pub(crate) fn new() -> Self {
        Self::build(false)
    }
    /// Fixture whose [`WORKSPACE`] directory is `root/ws`, so tests can delete it.
    pub(crate) fn with_workspace_subdir() -> Self {
        Self::build(true)
    }
    fn build(workspace_subdir: bool) -> Self {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().to_str().unwrap();
        let workspace_dir = if workspace_subdir {
            let dir = root.path().join("ws");
            std::fs::create_dir(&dir).unwrap();
            dir
        } else {
            root.path().to_path_buf()
        };
        let projects = Arc::new(FileBackedProjectRegistry::new(
            root.path().join("projects.json"),
        ));
        projects.upsert(&serde_json::from_value(json!({"projectId":"project-1","rootPath":cwd,"kind":"non_git","displayName":"project", "createdAt":"2026-10-12T00:00:00Z","updatedAt":"2026-10-12T00:00:00Z","archivedAt":null})).unwrap()).unwrap();
        let workspaces = Arc::new(FileBackedWorkspaceRegistry::new(
            root.path().join("workspaces.json"),
        ));
        let other = root.path().join("other");
        std::fs::create_dir(&other).unwrap();
        for (id, cwd) in [
            (WORKSPACE, workspace_dir.to_str().unwrap()),
            (OTHER_WORKSPACE, other.to_str().unwrap()),
        ] {
            workspaces.upsert(&serde_json::from_value(json!({"workspaceId":id,"projectId":"project-1","cwd":cwd,"kind":"local_checkout","displayName":"workspace", "createdAt":"2026-10-12T00:00:00Z","updatedAt":"2026-10-12T00:00:00Z","archivedAt":null})).unwrap(), domain::workspace::registry::WorkspaceMutationContext::default()).unwrap();
        }
        Self {
            store: Arc::new(FileStore::new(root.path().join("bots"))),
            root,
            workspaces,
            projects,
            native: Arc::default(),
            scopes: Scopes::new(),
        }
    }
    pub(crate) fn state(&self) -> State {
        State::load(
            self.store.clone(),
            self.workspaces.clone(),
            self.projects.clone(),
            self.scopes.clone(),
        )
        .unwrap()
    }
    /// The persisted domain channel behind a client channel view, which omits the owner.
    pub(crate) fn channel(&self, view: &Value) -> domain::bot::Channel {
        let id = view["id"].as_str().unwrap();
        self.state()
            .channels()
            .into_iter()
            .find(|channel| channel.id.to_string() == id)
            .unwrap()
    }
    pub(crate) fn bots(&self) -> Bots {
        self.bots_with(Arc::new(NoCredentials))
    }
    /// Where the fixture's Bots store and read pictures; nothing creates it until one is stored.
    pub(crate) fn image_directory(&self) -> std::path::PathBuf {
        self.root.path().join("agents/provider-images")
    }
    pub(crate) fn bots_with(&self, credentials: Arc<dyn Credentials>) -> Bots {
        Bots::spawn(Dependencies {
            store: self.store.clone(),
            workspaces: self.workspaces.clone(),
            projects: self.projects.clone(),
            executor: self.native.clone(),
            credentials,
            scopes: self.scopes.clone(),
            image_directory: Some(self.image_directory()),
            worktrees: Arc::new(NoWorktrees),
        })
        .unwrap()
    }
}
/// Workspace registered by every [`Fixture`].
pub(crate) const WORKSPACE: &str = "wks_0123456789abcdef";
/// Second registered workspace, for isolation between Workspace Bots.
pub(crate) const OTHER_WORKSPACE: &str = "wks_fedcba9876543210";

pub(crate) fn setup(workspace: &str) -> Value {
    json!({"workspaceId":workspace,"execution":{"provider":"test","model":null,"modeId":null,"thinking":null}})
}

/// A complete one-pixel PNG, for tests that store or send a picture.
pub(crate) const PNG: &[u8] = &[
    0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', 0, 0, 0, 13, b'I', b'H', b'D', b'R', 0, 0,
    0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 13, b'I', b'D', b'A', b'T',
    0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f, 0, 5, 0, 1, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0, 0,
    0, 0, b'I', b'E', b'N', b'D', 0xae, 0x42, 0x60, 0x82,
];

/// The fake provider echoes user content, excluding the daemon's trusted delivery envelope.
pub(crate) fn input_body(text: &str) -> String {
    text.strip_prefix("<ait-input kind=\"bot_message\"")
        .and_then(|text| text.split_once("\">\n"))
        .and_then(|(_, text)| text.strip_suffix("\n</ait-input>"))
        .unwrap_or(text)
        .replace("<\\/", "</")
}
