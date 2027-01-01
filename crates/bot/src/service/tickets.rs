//! Ticket operations of [`Bots`]: opening, assigning, progress and closing.

use domain::TicketId;
use domain::bot::ticket::{TicketStatus, TicketUpdate};
use model::ErrorCode;
use serde_json::Value;

use crate::protocol::decode;
use crate::tickets::{AssignTicket, OpenTicket, OpenedTicket, WorkerReport};

use super::{Bots, Operation, TicketOperation};

impl Bots {
    /// Open a ticket for the first Agent a Bot starts for a task, before the Agent is
    /// created; an earlier attempt with the same key returns its ticket with `created: false`.
    /// # Errors
    /// Returns `ResourceExhausted` at the open ticket limit (report
    /// [`crate::tickets::OPEN_LIMIT_MESSAGE`]), `IdempotencyConflict` when the key opened a
    /// different ticket, `InvalidMessage` for a blank title, a malformed key or a conversation
    /// of another Bot, `BotNotFound` without a Bot, `BotConflict` when it is not active, and
    /// persistence or lifecycle failures.
    pub async fn open_ticket(&self, request: OpenTicket) -> Result<OpenedTicket, ErrorCode> {
        decode(self.ticket(TicketOperation::Open(request)).await?)
    }

    /// Record that an Agent works on a ticket, after the Agent was created; assigning the same
    /// Agent again changes nothing. Any ticket status is accepted.
    /// # Errors
    /// Returns `ResourceExhausted` beyond the assignment limit, `InvalidMessage` for malformed
    /// identities, `BotNotFound` for a ticket of another Bot, `BotConflict` when the Bot is not
    /// active, and persistence or lifecycle failures.
    pub async fn assign_ticket(&self, request: AssignTicket) -> Result<(), ErrorCode> {
        self.ticket(TicketOperation::Assign(request))
            .await
            .map(|_| ())
    }

    /// Delete a ticket [`Bots::open_ticket`] opened whose first Agent could not be created; a
    /// ticket that already has an assignment is kept.
    /// # Errors
    /// Returns `BotNotFound` for a ticket of another Bot, `BotConflict` when the Bot is not
    /// active, and persistence or lifecycle failures.
    pub async fn abandon_ticket(&self, root: String, ticket: TicketId) -> Result<(), ErrorCode> {
        self.ticket(TicketOperation::Abandon(root, ticket))
            .await
            .map(|_| ())
    }

    /// Record what an Agent whose `ait.bot.ticket` label names the ticket reports about it,
    /// assigning the Agent first when it is not assigned and the ticket has room. `blocked`,
    /// `done` and `failed` also wake the Bot in the ticket's conversation through the
    /// notification inbox; `progress` never wakes it. Returns the ticket's status afterwards.
    /// # Errors
    /// Returns `BotConflict` for a closed ticket or a Bot that is not active, `InvalidMessage`
    /// for malformed identities, `BotNotFound` for a ticket of another Bot, and persistence or
    /// lifecycle failures.
    pub async fn report_progress(&self, report: WorkerReport) -> Result<TicketStatus, ErrorCode> {
        decode(self.ticket(TicketOperation::Report(report)).await?)
    }

    /// Apply the Bot's own `update` to its ticket: close, reopen, end a wait, retitle or add a
    /// note. Returns `{"ticket":…,"changed":bool}` like `bot.ticket.update.request`.
    /// # Errors
    /// Returns `InvalidMessage` for an empty or malformed update, `BotConflict` for closing a
    /// closed ticket with another status or a Bot that is not active, `ResourceExhausted` for
    /// reopening at the open ticket limit, `BotNotFound` for a ticket of another Bot, and
    /// persistence or lifecycle failures.
    pub async fn update_ticket(
        &self,
        root: String,
        ticket: TicketId,
        update: TicketUpdate,
    ) -> Result<Value, ErrorCode> {
        let answered = update.answer.is_some();
        let mut result = self
            .ticket(TicketOperation::Update(root.clone(), ticket, update))
            .await?;
        if answered {
            result["delivered"] = Value::Bool(self.flush(&root, ticket).await);
        }
        Ok(result)
    }

    /// Close a ticket of the Bot of `root` on Ait's behalf because every Agent working on it
    /// is archived, which the caller judged from a complete read of the Agent directory: as
    /// `done` when its newest worker report says the work finished, otherwise `cancelled`.
    /// Returns the new status, or `None` when the ticket is waiting, closed or has no Agent.
    /// # Errors
    /// Returns `BotNotFound` for a ticket of another Bot, `BotConflict` when the Bot is not
    /// active, and persistence or lifecycle failures.
    pub async fn close_finished_ticket(
        &self,
        root: String,
        ticket: TicketId,
    ) -> Result<Option<TicketStatus>, ErrorCode> {
        decode(
            self.ticket(TicketOperation::CloseFinished(root, ticket))
                .await?,
        )
    }

    /// Delete a ticket of the Bot of `root` on Ait's behalf because a crash left it without
    /// its first Agent: it is unclosed, has no assignment and no report about an Agent, was
    /// opened at least [`domain::bot::ticket::ORPHAN_GRACE`] ago, and the caller found no
    /// Agent, archived or not, carrying its label in a complete read of the Agent directory.
    /// Nothing is notified. Returns whether it was deleted; `false` when it no longer
    /// qualifies.
    /// # Errors
    /// Returns `BotNotFound` for a ticket of another Bot, `BotConflict` when the Bot is not
    /// active, and persistence or lifecycle failures.
    pub async fn remove_orphaned_ticket(
        &self,
        root: String,
        ticket: TicketId,
    ) -> Result<bool, ErrorCode> {
        decode(
            self.ticket(TicketOperation::RemoveOrphaned(root, ticket))
                .await?,
        )
    }

    /// Reopen a closed ticket of the Bot of `root` on Ait's behalf because the Bot gave
    /// `agent`, one of its Agents, more work; `false` when it was not closed.
    /// # Errors
    /// Returns `ResourceExhausted` at the open ticket limit, `BotNotFound` for a ticket of
    /// another Bot, `BotConflict` when the Bot is not active, and persistence or lifecycle
    /// failures.
    pub async fn reopen_ticket(
        &self,
        root: String,
        ticket: TicketId,
        agent: String,
    ) -> Result<bool, ErrorCode> {
        decode(
            self.ticket(TicketOperation::Reopen(root, ticket, agent))
                .await?,
        )
    }

    /// Run a ticket entry point, waiting for command capacity so a busy worker never refuses
    /// it with the `ResourceExhausted` reserved for the limits.
    pub(super) async fn ticket(&self, operation: TicketOperation) -> Result<Value, ErrorCode> {
        if self.0.cancellation.is_cancelled() {
            return Err(ErrorCode::ServerDraining);
        }
        self.send(Operation::Ticket(Box::new(operation))).await
    }
}
