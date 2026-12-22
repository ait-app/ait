//! GitHub App webhook admission and pull-request review delivery.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use domain::ChannelId;
use domain::bot::review_status::{ReviewStatusKey, StatusEvent};
use domain::bot::{
    Channel, ChannelConfig, GithubRepositoryBinding, GithubReviewContext, GithubReviewTrigger,
    StatusLanguage, TurnContext,
};
use hmac::{Hmac, Mac};
use model::ErrorCode;
use secrecy::{ExposeSecret, SecretString};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

use super::{Incoming, deliver};
use crate::ports::Credentials;
use crate::service::Bots;
use crate::state::ReviewPublication;
use client::{Board, Failure, GithubClient};

mod client;
mod setup;
mod status;
pub(crate) use setup::{configure, create};

const MAX_MANDATE_BYTES: usize = 4096;
const CREATE_METHOD: &str = "hub.automation.github.create";
const DELETE_METHOD: &str = "hub.automation.github.delete";

pub(crate) async fn release(bots: Bots, channel: ChannelId) {
    super::webhook::release_at(bots, channel, DELETE_METHOD).await;
}

/// An authenticated GitHub delivery with work for the review channel.
pub(crate) enum WebhookEvent {
    /// A request for a review.
    Review(Box<Incoming>),
    /// A push to the PR head.
    HeadChanged(ReviewStatusKey),
}

/// A delivery whose raw body has been authenticated for its channel.
pub(crate) struct VerifiedWebhook(Value);

impl VerifiedWebhook {
    /// The PR identity shared by pushes, comments and assignments on this channel.
    pub(crate) fn review_key(&self, channel_id: ChannelId) -> Option<ReviewStatusKey> {
        let payload = &self.0;
        let repository = required_text(&payload["repository"], "full_name", 201).ok()?;
        let pull_number = payload["issue"]["number"]
            .as_u64()
            .or_else(|| payload["pull_request"]["number"].as_u64())
            .or_else(|| payload["number"].as_u64())
            .filter(|number| *number > 0)?;
        Some(ReviewStatusKey {
            channel_id,
            repository: repository.to_ascii_lowercase(),
            pull_number,
        })
    }
}

/// Verify the signature before a webhook can observe or update any PR state.
pub(crate) fn verify_webhook(
    channel: &Channel,
    credentials: &dyn Credentials,
    delivery_id: &str,
    signature: &str,
    body: &[u8],
) -> Result<VerifiedWebhook, ErrorCode> {
    let ChannelConfig::Github {
        webhook_secret_ref, ..
    } = &channel.config
    else {
        return Err(ErrorCode::InvalidMessage);
    };
    let webhook_secret = credentials.resolve(webhook_secret_ref)?;
    verify_signature(&webhook_secret, body, signature)?;
    if !model::valid_id(delivery_id) {
        return Err(ErrorCode::InvalidMessage);
    }
    serde_json::from_slice(body)
        .map(VerifiedWebhook)
        .map_err(|_| ErrorCode::InvalidMessage)
}

pub(crate) async fn webhook(
    channel: &Channel,
    credentials: &dyn Credentials,
    client: &reqwest::Client,
    event: &str,
    verified: &VerifiedWebhook,
) -> Result<Option<WebhookEvent>, ErrorCode> {
    let ChannelConfig::Github {
        installation_id,
        mention,
        repositories,
        ..
    } = &channel.config
    else {
        return Err(ErrorCode::InvalidMessage);
    };
    let payload = &verified.0;
    if event == "ping" {
        return Ok(None);
    }
    if !matches!(event, "issue_comment" | "issues" | "pull_request") {
        return Ok(None);
    }
    if payload["installation"]["id"]
        .as_u64()
        .map(|id| id.to_string())
        != Some(installation_id.clone())
    {
        return Ok(None);
    }
    let repository = required_text(&payload["repository"], "full_name", 201)?;
    let Some(binding) = repositories
        .iter()
        .find(|binding| binding.full_name.eq_ignore_ascii_case(repository))
    else {
        return Ok(None);
    };
    if event == "pull_request" && payload["action"] == "synchronize" {
        let key = verified
            .review_key(channel.id)
            .ok_or(ErrorCode::InvalidMessage)?;
        object_name(required_text(payload, "before", 64)?)?;
        object_name(required_text(payload, "after", 64)?)?;
        return Ok(Some(WebhookEvent::HeadChanged(key)));
    }
    let sender = required_text(&payload["sender"], "login", 100)?;
    if sender.eq_ignore_ascii_case(mention)
        || sender.eq_ignore_ascii_case(&format!("{mention}[bot]"))
        || !allowed(binding, sender)
    {
        return Ok(None);
    }
    let trigger = trigger(event, payload, mention)?;
    let Some((trigger, mandate, comment_id)) = trigger else {
        return Ok(None);
    };
    let pull_number = verified
        .review_key(channel.id)
        .ok_or(ErrorCode::InvalidMessage)?
        .pull_number;
    // A delayed assignment can contain an older head. All triggers review GitHub's current head.
    let pull = current_pull(channel, credentials, client, repository, pull_number).await?;
    let context = review_context(
        binding,
        repository,
        pull_number,
        trigger,
        sender,
        comment_id,
        &pull,
    )?;
    let repository_id = payload["repository"]["id"]
        .as_u64()
        .ok_or(ErrorCode::InvalidMessage)?;
    Ok(Some(WebhookEvent::Review(Box::new(incoming(
        channel.id,
        repository_id,
        context,
        &mandate,
    )))))
}

async fn current_pull(
    channel: &Channel,
    credentials: &dyn Credentials,
    client: &reqwest::Client,
    repository: &str,
    number: u64,
) -> Result<Value, ErrorCode> {
    let ChannelConfig::Github {
        app_id,
        private_key_ref,
        installation_id,
        ..
    } = &channel.config
    else {
        return Err(ErrorCode::InvalidMessage);
    };
    let key = credentials.resolve_key(private_key_ref)?;
    GithubClient::new(client.clone())
        .pull(app_id, installation_id, &key, repository, number)
        .await
        .map_err(Failure::code)
}

/// Read the current head to reconcile delayed or missed synchronize deliveries.
pub(crate) async fn current_head(
    channel: &Channel,
    credentials: &dyn Credentials,
    client: &reqwest::Client,
    key: &ReviewStatusKey,
) -> Result<String, ErrorCode> {
    let pull = current_pull(
        channel,
        credentials,
        client,
        &key.repository,
        key.pull_number,
    )
    .await?;
    object_name(required_text(&pull["head"], "sha", 64)?)
}

pub(super) async fn run(
    bots: Bots,
    channel: Channel,
    credentials: Arc<dyn Credentials>,
    client: reqwest::Client,
    cancel: &CancellationToken,
) -> Result<(), ErrorCode> {
    let ChannelConfig::Github {
        app_id,
        private_key_ref,
        installation_id,
        mention,
        status_language,
        ..
    } = &channel.config
    else {
        return Err(ErrorCode::InvalidMessage);
    };
    bots.account(channel.id, format!("github:{installation_id}"))
        .await?;
    bots.channel_status(channel.id, json!({"state":"connected"}))
        .await;
    let app = App {
        id: app_id.clone(),
        installation: installation_id.clone(),
        key: credentials.resolve_key(private_key_ref)?,
    };
    let github = GithubClient::new(client);
    let language = *status_language;
    let publishing = deliver(&bots, channel.id, cancel, |turn, _conversation| {
        let (github, app, bots) = (github.clone(), app.clone(), bots.clone());
        async move { publish(&bots, &github, &app, language, &turn).await }
    });
    let showing = show_status(
        &bots,
        &github,
        &app,
        &channel,
        (mention, *status_language),
        cancel,
    );
    // When status updates stop on cancellation, let the outstanding delivery drain.
    tokio::pin!(publishing);
    tokio::select! {
        result = &mut publishing => result,
        () = showing => publishing.await,
    }
}

/// The App identity a channel acts as.
#[derive(Clone)]
struct App {
    id: String,
    installation: String,
    key: SecretString,
}

/// Publish one finished review turn and note the result on its status board.
async fn publish(
    bots: &Bots,
    github: &GithubClient,
    app: &App,
    language: StatusLanguage,
    turn: &domain::bot::Turn,
) -> Result<(), ErrorCode> {
    let Some(TurnContext::GithubReview(context)) = &turn.context else {
        return Err(ErrorCode::BotIo);
    };
    let result = GithubClient::retrying(
        || github.submit(&app.id, &app.installation, &app.key, turn, language),
        |wait| {
            let event = StatusEvent::RateLimited {
                wait_seconds: wait.as_secs(),
            };
            async move {
                let _ = bots.review_status_event(turn.id, event).await;
            }
        },
    )
    .await;
    let outcome = match result {
        Ok(Some(client::Submission::Published(published))) => {
            let outcome = ReviewPublication::Published {
                high: published.high,
                medium: published.medium,
                low: published.low,
                url: published.url,
            };
            bots.review_publication(turn.id, outcome).await
        }
        Ok(Some(client::Submission::Outdated(head))) => {
            bots.review_publication(turn.id, ReviewPublication::Skipped(head))
                .await
        }
        Ok(None) => Ok(()),
        Err(failure) => Err(failure.code()),
    };
    let _ = bots.archive_review(context.workspace_id.clone()).await;
    outcome
}

/// How often the status boards are checked; changes in between are merged into one write.
const STATUS_INTERVAL: Duration = Duration::from_secs(3);
/// Wait before retrying a board GitHub refused for good, such as a missing permission.
const STATUS_BACKOFF: Duration = Duration::from_secs(300);

/// Keep each pull request's status comment in step with its board until `cancel`.
async fn show_status(
    bots: &Bots,
    github: &GithubClient,
    app: &App,
    channel: &Channel,
    (mention, language): (&str, StatusLanguage),
    cancel: &CancellationToken,
) {
    let mut resting: BTreeMap<ReviewStatusKey, tokio::time::Instant> = BTreeMap::new();
    loop {
        tokio::select! {
            () = cancel.cancelled() => return,
            () = tokio::time::sleep(STATUS_INTERVAL) => {}
        }
        let Ok(boards) = bots.review_status_pending(channel.id).await else {
            continue;
        };
        let now = tokio::time::Instant::now();
        resting.retain(|_, until| *until > now);
        let due: Vec<_> = boards
            .iter()
            .filter(|status| !resting.contains_key(&status.key))
            .collect();
        for status in due {
            let board = Board {
                status,
                mention,
                language,
            };
            match github
                .sync_status(&app.id, &app.installation, &app.key, &board)
                .await
            {
                Ok(written) => {
                    let _ = bots.review_status_written(written).await;
                }
                Err(Failure::Later(wait)) => {
                    resting.insert(status.key.clone(), now + wait.max(STATUS_INTERVAL));
                }
                Err(Failure::Final) => {
                    tracing::warn!(channel = %channel.id, "GitHub review status could not be shown");
                    resting.insert(status.key.clone(), now + STATUS_BACKOFF);
                }
            }
        }
    }
}

fn trigger(
    event: &str,
    payload: &Value,
    mention: &str,
) -> Result<Option<(GithubReviewTrigger, String, Option<String>)>, ErrorCode> {
    match event {
        "issue_comment"
            if payload["action"] == "created" && payload["issue"]["pull_request"].is_object() =>
        {
            let body = required_text(&payload["comment"], "body", 256 * 1024)?;
            let Some(mandate) = review_command(body, mention) else {
                return Ok(None);
            };
            let comment = payload["comment"]["id"]
                .as_u64()
                .ok_or(ErrorCode::InvalidMessage)?
                .to_string();
            Ok(Some((GithubReviewTrigger::Mention, mandate, Some(comment))))
        }
        "pull_request" if payload["action"] == "review_requested" => {
            let Some(reviewer) = payload["requested_reviewer"]["login"].as_str() else {
                return Ok(None);
            };
            if !bot_login(reviewer, mention) {
                return Ok(None);
            }
            Ok(Some((
                GithubReviewTrigger::ReviewerAssignment,
                String::new(),
                None,
            )))
        }
        // GitHub reports a pull request's assignment as `pull_request.assigned`; the
        // `issues.assigned` form is kept for pull requests reported as issues.
        "pull_request" | "issues"
            if payload["action"] == "assigned"
                && (event == "pull_request" || payload["issue"]["pull_request"].is_object()) =>
        {
            let Some(assignee) = payload["assignee"]["login"].as_str() else {
                return Ok(None);
            };
            if !bot_login(assignee, mention) {
                return Ok(None);
            }
            Ok(Some((
                GithubReviewTrigger::AssigneeAssignment,
                String::new(),
                None,
            )))
        }
        _ => Ok(None),
    }
}

fn bot_login(login: &str, mention: &str) -> bool {
    login.eq_ignore_ascii_case(mention) || login.eq_ignore_ascii_case(&format!("{mention}[bot]"))
}

fn review_command(body: &str, mention: &str) -> Option<String> {
    let expected = format!("@{mention}");
    let words = body.split_whitespace().collect::<Vec<_>>();
    let index = words
        .iter()
        .position(|word| word.eq_ignore_ascii_case(&expected))?;
    if !words
        .get(index + 1)
        .is_some_and(|word| word.eq_ignore_ascii_case("review"))
    {
        return None;
    }
    let mandate = words.get(index + 2..).unwrap_or_default().join(" ");
    let end = mandate.floor_char_boundary(mandate.len().min(MAX_MANDATE_BYTES));
    Some(mandate[..end].to_owned())
}

fn review_context(
    binding: &GithubRepositoryBinding,
    repository: &str,
    pull_number: u64,
    trigger: GithubReviewTrigger,
    sender: &str,
    comment_id: Option<String>,
    pull: &Value,
) -> Result<GithubReviewContext, ErrorCode> {
    let head_sha = object_name(required_text(&pull["head"], "sha", 64)?)?;
    let base_sha = object_name(required_text(&pull["base"], "sha", 64)?)?;
    Ok(GithubReviewContext {
        repository: repository.to_ascii_lowercase(),
        project_id: binding.project_id.clone(),
        pull_number,
        title: required_text(pull, "title", 1024)?.to_owned(),
        url: required_text(pull, "html_url", 2048)?.to_owned(),
        base_ref: required_text(&pull["base"], "ref", 255)?.to_owned(),
        head_ref: required_text(&pull["head"], "ref", 255)?.to_owned(),
        base_sha,
        head_sha,
        trigger,
        trigger_user: sender.to_owned(),
        trigger_comment_id: comment_id,
        workspace_id: domain::workspace::registry::generate_workspace_id()
            .map_err(|_| ErrorCode::RegistryIo)?,
        delivery_ids: Vec::new(),
        review_language: None,
        publication_skipped: false,
    })
}

fn incoming(
    channel_id: ChannelId,
    repository_id: u64,
    context: GithubReviewContext,
    mandate: &str,
) -> Incoming {
    let identity = format!(
        "{}:{}:{}",
        context.repository, context.pull_number, context.head_sha
    );
    let message_id = format!("github-review:{:x}", Sha256::digest(identity.as_bytes()));
    let mandate = if mandate.is_empty() {
        "Apply the Bot's default review mandate.".to_owned()
    } else {
        format!("Additional review mandate from the authorized requester: {mandate}")
    };
    let text = format!(
        "Review GitHub pull request #{number} in {repository}. The admitted comparison is exactly {base}...{head}. The current directory is a read-only checkout of {head}: run `git diff {base}...{head}` there to read the complete diff, then inspect its callers. Do not modify files, push, merge, approve, or request changes. Report only actionable defects introduced by this diff. If the exact diff cannot be read, set incomplete to true and return an empty findings array. Return JSON only as {{\"summary\":\"...\",\"incomplete\":false,\"findings\":[{{\"path\":\"...\",\"line\":1,\"side\":\"RIGHT\",\"severity\":\"high\",\"title\":\"...\",\"body\":\"...\"}}]}}. Severity must be high, medium, or low; use LEFT only for removed lines and RIGHT for added or context lines. {mandate}",
        number = context.pull_number,
        repository = context.repository,
        base = context.base_sha,
        head = context.head_sha,
    );
    Incoming {
        images: Vec::new(),
        channel_id,
        peer: format!("repo:{repository_id}:pr:{}", context.pull_number),
        sender: "github-review".to_owned(),
        thread: Some(context.head_sha.clone()),
        root: None,
        message_id,
        text,
        reply_to: context.trigger_comment_id.clone(),
        context: Some(TurnContext::GithubReview(Box::new(context))),
        sender_type: None,
        passive: false,
    }
}

fn allowed(binding: &GithubRepositoryBinding, sender: &str) -> bool {
    binding
        .allowed_senders
        .iter()
        .any(|allowed| allowed.eq_ignore_ascii_case(sender))
}

fn required_text<'a>(value: &'a Value, field: &str, limit: usize) -> Result<&'a str, ErrorCode> {
    value[field]
        .as_str()
        .filter(|text| !text.is_empty() && text.len() <= limit && !text.contains('\0'))
        .ok_or(ErrorCode::InvalidMessage)
}

fn object_name(value: &str) -> Result<String, ErrorCode> {
    if matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(value.to_ascii_lowercase())
    } else {
        Err(ErrorCode::InvalidMessage)
    }
}

fn verify_signature(secret: &SecretString, body: &[u8], signature: &str) -> Result<(), ErrorCode> {
    let provided = signature
        .strip_prefix("sha256=")
        .and_then(decode_hex)
        .ok_or(ErrorCode::InvalidMessage)?;
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.expose_secret().as_bytes())
        .map_err(|_| ErrorCode::BotIo)?;
    mac.update(body);
    mac.verify_slice(&provided)
        .map_err(|_| ErrorCode::InvalidMessage)
}

fn decode_hex(value: &str) -> Option<Vec<u8>> {
    if value.len() != 64 {
        return None;
    }
    value
        .as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| {
            let high = hex_nibble(pair[0])?;
            let low = hex_nibble(pair[1])?;
            Some((high << 4) | low)
        })
        .collect()
}

fn hex_nibble(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewReport {
    #[serde(default)]
    incomplete: bool,
    summary: String,
    findings: Vec<ReviewFinding>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewFinding {
    path: String,
    line: u64,
    side: String,
    severity: String,
    title: String,
    body: String,
}

fn report(turn: &domain::bot::Turn) -> Result<ReviewReport, ErrorCode> {
    let reply = turn.reply.as_deref().ok_or(ErrorCode::BotIo)?;
    let report = parse_report(reply).ok_or(ErrorCode::BotIo)?;
    if report.incomplete
        || report.summary.trim().is_empty()
        || report.summary.len() > 60 * 1024
        || report.findings.len() > 100
    {
        return Err(ErrorCode::BotIo);
    }
    Ok(report)
}

fn parse_report(reply: &str) -> Option<ReviewReport> {
    serde_json::from_str(reply).ok().or_else(|| {
        let fenced = reply
            .trim()
            .strip_prefix("```json")
            .or_else(|| reply.trim().strip_prefix("```"))?
            .strip_suffix("```")?
            .trim();
        serde_json::from_str(fenced).ok()
    })
}

fn review_comment(finding: &ReviewFinding, text: &status::Catalog) -> Option<Value> {
    if finding.path.is_empty()
        || finding.path.len() > 500
        || finding.path.starts_with('/')
        || finding.path.split('/').any(|part| part == "..")
        || finding.path.chars().any(char::is_control)
        || finding.line == 0
        || !matches!(finding.side.as_str(), "LEFT" | "RIGHT")
        || !matches!(finding.severity.as_str(), "high" | "medium" | "low")
        || finding.title.trim().is_empty()
        || finding.title.len() > 500
        || finding.body.trim().is_empty()
        || finding.body.len() > 16 * 1024
    {
        return None;
    }
    Some(json!({
        "path":finding.path,
        "line":finding.line,
        "side":finding.side,
        "body":format!("**{}: {}**\n\n{}", text.review_severity(&finding.severity), finding.title, finding.body)
    }))
}

fn fallback_body(report: &ReviewReport, body: &str, text: &status::Catalog) -> String {
    let mut body = body.to_owned();
    for finding in report.findings.iter().take(100) {
        let entry = format!(
            "\n\n- **{}: {}** — {}: {}",
            text.review_severity(&finding.severity),
            finding.title,
            text.review_location(&finding.path, finding.line),
            finding.body
        );
        if body.len() + entry.len() > 60 * 1024 {
            break;
        }
        body.push_str(&entry);
    }
    body
}

fn short_sha(sha: &str) -> &str {
    sha.get(..12).unwrap_or(sha)
}

#[cfg(test)]
mod tests;
