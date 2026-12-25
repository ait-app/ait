//! Channel admission, setup and cursor operations of [`Bots`].

use domain::ChannelId;
use domain::bot::Channel;
use model::ErrorCode;
use secrecy::SecretString;
use serde_json::Value;

use crate::channels::Incoming;
use crate::protocol::{ChannelCreate, decode};
use crate::state::{GithubSave, Reception, StoredChannel};

use super::worker::GithubOperation;
use super::{Admission, Bots, Operation};

impl Bots {
    /// Admit channel input, waiting for command capacity so a busy service never drops it.
    ///
    /// Returns [`Admission::Backlogged`] when the global turn backlog is full; the channel
    /// keeps the message and retries later.
    /// # Errors
    /// `ResourceExhausted` reports a backlog owned by this message's conversation (or the
    /// conversation catalog limit); `InvalidMessage` and `IdempotencyConflict` report a message
    /// that can never be admitted; other codes report lifecycle or persistence failures.
    pub(crate) async fn accept(&self, incoming: Incoming) -> Result<Admission, ErrorCode> {
        if self.0.cancellation.is_cancelled() {
            return Err(ErrorCode::ServerDraining);
        }
        let receipt = self.send(Operation::Accept(Box::new(incoming))).await?;
        Ok(if receipt["accepted"] == true {
            Admission::Accepted
        } else {
            Admission::Backlogged
        })
    }

    /// Decide what a Channel should do about the pictures of `incoming` before admitting it.
    ///
    /// A worker that cannot answer counts as [`Reception::Fetch`]; admission then reports why.
    pub(crate) async fn reception(&self, incoming: &Incoming) -> Reception {
        self.call(Operation::Reception(Box::new(incoming.clone())))
            .await
            .ok()
            .and_then(|reception| serde_json::from_value(reception).ok())
            .unwrap_or(Reception::Fetch)
    }

    /// Hold exclusive access to GitHub Channel provisioning.
    pub(crate) async fn github_setup(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.0.github_setup.lock().await
    }

    /// Check that a GitHub Channel may be provisioned with this identity.
    pub(crate) async fn check_github_channel_admission(
        &self,
        workspace: String,
        channel: ChannelId,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::Github(Box::new(
            GithubOperation::CheckAdmission(workspace, channel),
        )))
        .await
        .map(|_| ())
    }

    /// Inspect the current configuration before validating changes with GitHub.
    pub(crate) async fn github_channel_for_edit(
        &self,
        workspace: String,
        channel: ChannelId,
    ) -> Result<Channel, ErrorCode> {
        decode(
            self.call(Operation::Github(Box::new(GithubOperation::Edit(
                workspace, channel,
            ))))
            .await?,
        )
    }

    /// Persist a GitHub channel and any request-only key.
    pub(crate) async fn save_github_channel(&self, setup: GithubSave) -> Result<Value, ErrorCode> {
        self.send(Operation::SaveGithub(Box::new(setup))).await
    }

    /// Whether the Workspace's Bot could keep one more channel right now.
    pub(crate) async fn check_channel_admission(&self, workspace: String) -> Result<(), ErrorCode> {
        self.call(Operation::ChannelAdmission(workspace))
            .await
            .map(|_| ())
    }

    /// Whether no enabled channel is already connected to the external account `identity`.
    pub(crate) async fn account_available(&self, identity: String) -> Result<bool, ErrorCode> {
        let available = self.call(Operation::AccountAvailable(identity)).await?;
        Ok(available == true)
    }

    /// Durably store a verified secret and enable its channel, waiting for command capacity
    /// because the secret cannot be requested from the external account a second time.
    /// Save an enabled channel for an endpoint the center has issued.
    pub(crate) async fn create_webhook_channel(
        &self,
        request: ChannelCreate,
    ) -> Result<Value, ErrorCode> {
        self.send(Operation::CreateWebhook(request)).await
    }

    /// Refuse unless `channel` is a live webhook channel of the Workspace's Bot.
    pub(crate) async fn check_webhook_channel(
        &self,
        workspace: String,
        channel: ChannelId,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::WebhookChannel(workspace, channel))
            .await
            .map(|_| ())
    }

    pub(crate) async fn create_stored_channel(
        &self,
        channel: StoredChannel,
        secret: SecretString,
    ) -> Result<Value, ErrorCode> {
        self.send(Operation::CreateStored(channel, secret)).await
    }

    /// Record a channel's stream position after the batch it covers has been queued.
    pub(crate) async fn sync_token(
        &self,
        channel: ChannelId,
        token: String,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::SyncToken(channel, token))
            .await
            .map(|_| ())
    }

    pub(crate) async fn cursor(&self, channel: ChannelId, cursor: i64) -> Result<(), ErrorCode> {
        self.call(Operation::Cursor(channel, cursor))
            .await
            .map(|_| ())
    }

    /// Whether a channel not deleted already uses this Photon project.
    pub(crate) async fn photon_project_claimed(&self, project: String) -> Result<bool, ErrorCode> {
        let claimed = self.call(Operation::PhotonProjectClaimed(project)).await?;
        Ok(claimed == true)
    }

    /// The channel's durably saved stream position, for resuming after a reconnect.
    pub(crate) async fn channel_cursor(
        &self,
        channel: ChannelId,
    ) -> Result<Option<i64>, ErrorCode> {
        let cursor = self.call(Operation::ChannelCursor(channel)).await?;
        Ok(cursor.as_i64())
    }

    pub(crate) async fn channel_status(&self, channel: ChannelId, status: Value) {
        let _ = self.call(Operation::ChannelStatus(channel, status)).await;
    }

    pub(super) async fn webhook_observed(&self, channel: ChannelId, event: &str) {
        let _ = self
            .call(Operation::WebhookObserved(
                channel,
                event.to_owned(),
                chrono::Utc::now().to_rfc3339(),
            ))
            .await;
    }
}
