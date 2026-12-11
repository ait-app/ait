//! Who submitted an input, as this daemon knows its caller: never what a client claims.
//!
//! The connection layer writes `sender` into every request that carries a person's input,
//! replacing whatever the client put there. The provider runtime keeps it beside the input and
//! shows it on the `user_message` the input becomes. It is display data: authorization keeps
//! reading the admitted connection, never a sender.

use model::Request;
use model::share::Visitor;
use serde_json::{Value, json};
use uuid::Uuid;

/// The Host owner: every owner session and local connection, whichever device it is.
///
/// # Arguments
///
/// * `account` - The owner's account ID, once a center has named it in a welcome
///
/// # Returns
///
/// The `sender` of an input submitted on an owner connection.
pub(crate) fn owner(account: Option<Uuid>) -> Value {
    let mut sender = json!({"kind":"owner"});
    if let Some(account) = account {
        sender["userId"] = json!(account);
    }
    sender
}

/// A visiting account, as the center asserted it when it opened the guest session.
///
/// # Arguments
///
/// * `visitor` - The center's account of the visitor and the share that admits them
/// * `group_name` - The name of the group the share is with, where this Host knows it
///
/// # Returns
///
/// The `sender` of every input submitted on that guest connection.
pub(crate) fn guest(visitor: &Visitor, group_name: Option<String>) -> Value {
    let mut sender = json!({
        "kind":"guest","userId":visitor.user_id,"shareId":visitor.share_id,
    });
    for (key, value) in [
        ("username", visitor.username.clone()),
        ("displayName", visitor.display_name.clone()),
        ("groupId", visitor.group_id.map(|group| group.to_string())),
        ("groupName", group_name),
    ] {
        if let Some(value) = value {
            sender[key] = json!(value);
        }
    }
    sender
}

/// Make `request` name the caller as the sender of the input it carries, if it carries one.
///
/// A message, a new Agent and the first Agent of a new Workspace carry input. `caller` is asked
/// only for those, and `None` leaves the input without a sender. A sender the client wrote is
/// always removed.
pub(crate) fn stamp(request: &mut Request, caller: impl FnOnce() -> Option<Value>) {
    let input = match request.method.as_str() {
        "agent.message.send.request" | "agent.create.request" => Some(&mut request.params),
        "workspace.create.request" => request.params.get_mut("agent"),
        _ => None,
    };
    let Some(input) = input.and_then(Value::as_object_mut) else {
        return;
    };
    match caller() {
        Some(sender) => input.insert("sender".to_owned(), sender),
        None => input.remove("sender"),
    };
}

#[cfg(test)]
mod tests;
