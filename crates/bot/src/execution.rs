use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use domain::bot::permissions::ChannelAccess;
use domain::bot::{
    AgentOwner, Conversation, ExecutionConfig, Turn, TurnMessage, TurnMessageStatus, TurnStatus,
};
use provider::service::bot_execution::{Action, Created, TimelineCursor};
use provider_core::ports::bot_session::InstructionDelivery;
use provider_core::protocol::prompt::PromptImage;
use tokio_util::sync::CancellationToken;

use crate::channels::media;
use crate::ports::Executor;
use crate::service::Bots;

pub(crate) struct Run {
    pub(crate) turn: Turn,
    pub(crate) conversation: Conversation,
    pub(crate) owner: AgentOwner,
    pub(crate) config: ExecutionConfig,
    pub(crate) instructions: String,
    /// What the input's Channel allows; stated in the source metadata when narrowed.
    pub(crate) access: ChannelAccess,
    pub(crate) cancel: CancellationToken,
    pub(crate) output_cursor: Option<TimelineCursor>,
}

/// Failure of a turn whose hidden Agent could not reach the Bot's safe profile even after rotation.
const UNSAFE_SESSION: &str =
    "Bot session could not be switched to its safe mode; reset this conversation";

pub(crate) async fn run(bots: Bots, executor: Arc<dyn Executor>, mut run: Run) {
    let conversation = run.turn.conversation_id;
    let result = perform(&bots, &executor, &mut run).await;
    let isolated = run.turn.context.is_some();
    if isolated && run.cancel.is_cancelled() {
        let _ = bots
            .progress(run.turn.id, TurnStatus::Cancelled, None, None)
            .await;
    } else if let Err(error) = &result {
        tracing::warn!(
            conversation_id = %conversation,
            turn_id = %run.turn.id,
            agent_id = %run.conversation.session_id,
            ?error,
            "Bot turn execution outcome could not be confirmed"
        );
        let _ = bots.progress(run.turn.id, TurnStatus::Uncertain, None,
            Some("Native execution outcome could not be confirmed; inspect and reset this conversation".into())).await;
    }
    if isolated {
        close_review(
            &bots,
            executor.as_ref(),
            &run.owner,
            &run.conversation.session_id,
        )
        .await;
    } else if result.is_ok() {
        let _ = executor
            .execute(
                run.owner.clone(),
                Action::Release {
                    agent_id: run.conversation.session_id.clone(),
                },
            )
            .await;
    }
    let _ = bots.finished(conversation).await;
}

// Keep the PR's running slot until the provider confirms the isolated Agent is closed.
async fn close_review(bots: &Bots, executor: &dyn Executor, owner: &AgentOwner, agent: &str) {
    let mut delay = Duration::from_millis(250);
    loop {
        let result = executor
            .execute(
                owner.clone(),
                Action::Close {
                    agent_id: agent.to_owned(),
                },
            )
            .await;
        if result.is_ok() || result == Err(model::ErrorCode::AgentNotFound) {
            return;
        }
        tokio::select! {
            () = bots.stopped() => return,
            () = tokio::time::sleep(delay) => {}
        }
        delay = (delay * 2).min(Duration::from_secs(5));
    }
}

async fn perform(
    bots: &Bots,
    executor: &Arc<dyn Executor>,
    run: &mut Run,
) -> Result<(), model::ErrorCode> {
    let Some(created) = prepare(bots, executor, run).await? else {
        return Ok(());
    };
    // A stored picture can be gone by now, because the store drops its oldest files to stay
    // within its budget. The Bot is told, so it does not answer as if it had seen the picture.
    let (images, unreadable) = inline_images(bots, &run.turn).await;
    let message = media::with_missing_note(&run.turn.text, unreadable);
    // Without an updatable system prompt the instructions ride on every input: a resumed native
    // session may not retain an earlier prefix, so no delivery is assumed.
    let text = if created.instruction_delivery == InstructionDelivery::TurnPrefix {
        crate::instructions::prefix(&run.instructions, &message)
    } else {
        message
    };
    let mut source = serde_json::json!({"conversationId":run.turn.conversation_id,"channelId":run.conversation.channel_id,
        "peer":run.conversation.peer,"sender":run.conversation.sender,"thread":run.conversation.thread,
        "messageId":run.turn.message_id,"passive":run.turn.passive,"senderType":run.turn.sender_type});
    if !run.access.is_same() {
        source["access"] = serde_json::json!(run.access);
    }
    // The paths are the pictures' links: they reach every Provider, also one whose model
    // cannot take a picture inline, and let the Bot pass a picture on to an Agent or a reply.
    if !run.turn.images.is_empty() {
        source["images"] = run
            .turn
            .images
            .iter()
            .map(|image| image.path.as_str())
            .collect();
    }
    let send = executor.execute(
        run.owner.clone(),
        Action::Send {
            agent_id: run.conversation.session_id.clone(),
            message_id: run.turn.id.to_string(),
            text: format!(
                "<ait-input kind=\"bot_message\" source=\"{}\">\n{}\n</ait-input>",
                source
                    .to_string()
                    .replace('&', "&amp;")
                    .replace('\"', "&quot;")
                    .replace('<', "&lt;"),
                text.replace("</", "<\\/")
            ),
            images,
            output_schema: review_schema(&run.turn, &run.config.provider),
        },
    );
    tokio::select! {
        () = run.cancel.cancelled() => return cancel(bots, executor, run).await,
        result = send => {
            let accepted = result?;
            run.output_cursor = serde_json::from_value(accepted["cursor"].clone()).ok();
        }
    }
    bots.progress(run.turn.id, TurnStatus::Running, None, None)
        .await?;
    wait_for_completion(bots, executor, run).await
}

/// The stored pictures of `turn` in the Provider's inline form, and how many of its pictures
/// can no longer be read.
///
/// A picture is left out when its file can no longer be read or is larger than a model API
/// takes inline: its path is still in the input's source metadata, and one picture must not
/// fail the turn.
async fn inline_images(bots: &Bots, turn: &Turn) -> (Vec<PromptImage>, usize) {
    let directory = bots.image_directory();
    let mut images = Vec::with_capacity(turn.images.len());
    let mut unreadable = 0;
    for image in &turn.images {
        match media::load_stored(directory.as_deref(), &image.path).await {
            Ok(loaded) if loaded.bytes.len() <= media::MAX_INLINE_IMAGE_BYTES => {
                images.push(PromptImage {
                    data: base64::engine::general_purpose::STANDARD.encode(loaded.bytes),
                    mime_type: image.mime_type.clone(),
                });
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(turn_id = %turn.id, ?error, "Bot input picture is unreadable");
                unreadable += 1;
            }
        }
    }
    (images, unreadable)
}

fn review_schema(turn: &Turn, provider: &str) -> Option<serde_json::Value> {
    turn.context
        .as_ref()
        .filter(|_| matches!(provider, "codex" | "claude"))
        .map(|_| {
            serde_json::json!({
                "type":"object",
                "additionalProperties":false,
                "required":["summary","incomplete","findings"],
                "properties":{
                    "summary":{"type":"string"},
                    "incomplete":{"type":"boolean"},
                    "findings":{
                        "type":"array",
                        "maxItems":100,
                        "items":{
                            "type":"object",
                            "additionalProperties":false,
                            "required":["path","line","side","severity","title","body"],
                            "properties":{
                                "path":{"type":"string"},
                                "line":{"type":"integer","minimum":1},
                                "side":{"type":"string","enum":["LEFT","RIGHT"]},
                                "severity":{"type":"string","enum":["high","medium","low"]},
                                "title":{"type":"string"},
                                "body":{"type":"string"}
                            }
                        }
                    }
                }
            })
        })
}

async fn wait_for_completion(
    bots: &Bots,
    executor: &Arc<dyn Executor>,
    run: &mut Run,
) -> Result<(), model::ErrorCode> {
    loop {
        let status = tokio::select! {
            () = run.cancel.cancelled() => return cancel(bots, executor, run).await,
            result = poll(executor, run) => result?,
        };
        if let Ok(cursor) = serde_json::from_value(status["cursor"].clone()) {
            run.output_cursor = Some(cursor);
        }
        let fallback_id = run.turn.id.to_string();
        let messages = visible_messages(&status, &fallback_id)?;
        if let Some(permissions) = status["final"]["pendingPermissions"].as_array()
            && !permissions.is_empty()
        {
            if deny_permissions(executor, run, permissions).await.is_err() {
                executor
                    .execute(
                        run.owner.clone(),
                        Action::Cancel {
                            agent_id: run.conversation.session_id.clone(),
                        },
                    )
                    .await?;
                return bots
                    .progress(
                        run.turn.id,
                        TurnStatus::Failed,
                        None,
                        Some("Provider permission request could not be denied".into()),
                    )
                    .await;
            }
            // Observe a fresh status after answering, even if this snapshot was already idle.
            tokio::select! {
                () = run.cancel.cancelled() => return cancel(bots, executor, run).await,
                () = tokio::time::sleep(Duration::from_millis(250)) => {}
            }
            continue;
        }
        let replaced = status["messagesReplaced"].as_bool().unwrap_or(false);
        match status["status"].as_str() {
            Some("idle") => {
                return settle_idle(bots, run, &status, messages, &fallback_id, replaced).await;
            }
            // The turn was marked running before polling began.
            Some("running") if !messages.is_empty() || replaced => {
                let reply = messages.last().map(|message| message.text.clone());
                bots.progress_with_messages(
                    run.turn.id,
                    TurnStatus::Running,
                    reply,
                    messages,
                    None,
                )
                .await?;
            }
            Some("running") => {}
            Some("error") => {
                return settle_error(bots, run, messages, replaced).await;
            }
            Some(_) | None => return Err(model::ErrorCode::BotIo),
        }
        tokio::select! {
            () = run.cancel.cancelled() => return cancel(bots, executor, run).await,
            () = tokio::time::sleep(Duration::from_millis(250)) => {}
        }
    }
}

async fn settle_error(
    bots: &Bots,
    run: &Run,
    messages: Vec<TurnMessage>,
    replaced: bool,
) -> Result<(), model::ErrorCode> {
    let error = Some("Provider execution failed".into());
    if messages.is_empty() && !replaced {
        return bots
            .progress(run.turn.id, TurnStatus::Failed, None, error)
            .await;
    }
    match bots
        .progress_with_messages(
            run.turn.id,
            TurnStatus::Failed,
            None,
            messages,
            error.clone(),
        )
        .await
    {
        Ok(()) => Ok(()),
        Err(model::ErrorCode::InvalidMessage) => {
            bots.progress_with_messages(run.turn.id, TurnStatus::Failed, None, Vec::new(), error)
                .await
        }
        Err(other) => Err(other),
    }
}

async fn settle_idle(
    bots: &Bots,
    run: &Run,
    status: &serde_json::Value,
    messages: Vec<TurnMessage>,
    fallback_id: &str,
    replaced: bool,
) -> Result<(), model::ErrorCode> {
    let messages = completed_messages(messages, status, fallback_id);
    let Some(reply) = messages
        .last()
        .map(|message| message.text.clone())
        .or_else(|| status["lastMessage"].as_str().map(str::to_owned))
        .filter(|text| text.len() <= 256 * 1024)
    else {
        if replaced {
            let _ = bots
                .progress_with_messages(run.turn.id, TurnStatus::Running, None, Vec::new(), None)
                .await;
        }
        return Err(model::ErrorCode::BotIo);
    };
    if !messages.is_empty() {
        return bots
            .progress_with_messages(
                run.turn.id,
                TurnStatus::Completed,
                Some(reply),
                messages,
                None,
            )
            .await;
    }
    bots.progress(run.turn.id, TurnStatus::Completed, Some(reply), None)
        .await
}

async fn poll(
    executor: &Arc<dyn Executor>,
    run: &Run,
) -> Result<serde_json::Value, model::ErrorCode> {
    let action = run.output_cursor.as_ref().map_or_else(
        || Action::Status {
            agent_id: run.conversation.session_id.clone(),
        },
        |after| Action::Poll {
            agent_id: run.conversation.session_id.clone(),
            after: after.clone(),
        },
    );
    executor.execute(run.owner.clone(), action).await
}

fn visible_messages(
    status: &serde_json::Value,
    fallback_id: &str,
) -> Result<Vec<TurnMessage>, model::ErrorCode> {
    let Some(messages) = status["messages"].as_array() else {
        return Ok(Vec::new());
    };
    let mut visible: Vec<_> = messages
        .iter()
        .map(|message| {
            let id = message[0]
                .as_str()
                .or_else(|| message["id"].as_str())
                .unwrap_or(fallback_id)
                .to_owned();
            let text = message[1]
                .as_str()
                .or_else(|| message["text"].as_str())
                .ok_or(model::ErrorCode::BotIo)?
                .to_owned();
            Ok(TurnMessage {
                id,
                text,
                status: TurnMessageStatus::Streaming,
            })
        })
        .collect::<Result<Vec<TurnMessage>, model::ErrorCode>>()?;
    let last = visible.len().saturating_sub(1);
    for (index, message) in visible.iter_mut().enumerate() {
        message.status = if index == last {
            TurnMessageStatus::Streaming
        } else {
            TurnMessageStatus::Completed
        };
    }
    Ok(visible)
}

fn completed_messages(
    mut messages: Vec<TurnMessage>,
    status: &serde_json::Value,
    fallback_id: &str,
) -> Vec<TurnMessage> {
    if messages.is_empty()
        && let Some(text) = status["lastMessage"].as_str()
    {
        messages.push(TurnMessage {
            id: fallback_id.to_owned(),
            text: text.to_owned(),
            status: TurnMessageStatus::Completed,
        });
    }
    for message in &mut messages {
        message.status = TurnMessageStatus::Completed;
    }
    messages
}

/// Open the turn's hidden Agent, rotating the conversation once when the existing one
/// cannot reach the Bot's safe profile. `None` when the turn was settled instead.
async fn prepare(
    bots: &Bots,
    executor: &Arc<dyn Executor>,
    run: &mut Run,
) -> Result<Option<Created>, model::ErrorCode> {
    let Some(created) = open(executor, run).await? else {
        cancel(bots, executor, run).await?;
        return Ok(None);
    };
    if !created.reset_required {
        return Ok(Some(created));
    }
    let renewed = bots.rotate(run.conversation.id, run.turn.id).await?;
    run.turn.generation = renewed.generation;
    run.config = renewed.execution.clone();
    run.conversation = renewed;
    let Some(retried) = open(executor, run).await? else {
        cancel(bots, executor, run).await?;
        return Ok(None);
    };
    if retried.reset_required {
        let failure = Some(UNSAFE_SESSION.to_owned());
        bots.progress(run.turn.id, TurnStatus::Failed, None, failure)
            .await?;
        return Ok(None);
    }
    Ok(Some(retried))
}

/// Create or reuse the conversation's hidden Agent; `None` when the turn was cancelled.
async fn open(
    executor: &Arc<dyn Executor>,
    run: &Run,
) -> Result<Option<Created>, model::ErrorCode> {
    let create = executor.execute(
        run.owner.clone(),
        Action::Create {
            agent_id: run.conversation.session_id.clone(),
            config: run.config.clone(),
            instructions: run.instructions.clone(),
            isolated_review: run.turn.context.is_some(),
        },
    );
    tokio::select! {
        () = run.cancel.cancelled() => Ok(None),
        result = create => serde_json::from_value(result?)
            .map(Some)
            .map_err(|_| model::ErrorCode::BotIo),
    }
}

async fn deny_permissions(
    executor: &Arc<dyn Executor>,
    run: &Run,
    permissions: &[serde_json::Value],
) -> Result<(), model::ErrorCode> {
    for permission in permissions {
        let id = permission["id"].as_str().ok_or(model::ErrorCode::BotIo)?;
        executor
            .execute(
                run.owner.clone(),
                Action::Permission {
                    agent_id: run.conversation.session_id.clone(),
                    permission_id: id.to_owned(),
                    response: serde_json::json!({"behavior":"deny"}),
                },
            )
            .await?;
    }
    Ok(())
}

async fn cancel(
    bots: &Bots,
    executor: &Arc<dyn Executor>,
    run: &Run,
) -> Result<(), model::ErrorCode> {
    if run.turn.context.is_none() {
        executor
            .execute(
                run.owner.clone(),
                Action::Cancel {
                    agent_id: run.conversation.session_id.clone(),
                },
            )
            .await?;
    }
    bots.progress(run.turn.id, TurnStatus::Cancelled, None, None)
        .await
}

#[cfg(test)]
#[path = "execution/tests.rs"]
mod tests;
