//! Monitors the logind session that owns an attended Linux desktop offer.

use std::collections::HashMap;
use std::io::{self, Read, Write};

use anyhow::{Context, Result, ensure};
use futures_util::StreamExt;
use tokio::sync::oneshot;
use zbus::fdo::{DBusProxy, PropertiesChanged, PropertiesProxy};
use zbus::message::Type;
use zbus::zvariant::{ObjectPath, OwnedObjectPath, OwnedValue};
use zbus::{Connection, MatchRule, Message, MessageStream, Proxy};

const LOGIN: &str = "org.freedesktop.login1";
const MANAGER_PATH: &str = "/org/freedesktop/login1";
const MANAGER: &str = "org.freedesktop.login1.Manager";
const SESSION: &str = "org.freedesktop.login1.Session";

/// Write a single ready line after subscribing and checking the foreground, unlocked session.
/// Exit on lock, loss of the session or bus, or when the Electron parent's stdin pipe closes.
///
/// # Errors
/// Returns an error when logind cannot identify or monitor the current graphical session.
pub async fn monitor() -> Result<()> {
    let (closed, parent_closed) = oneshot::channel();
    // tokio::io::stdin would block runtime shutdown until the parent closed its pipe.
    std::thread::spawn(move || {
        let _ = io::stdin().lock().read(&mut [0]);
        let _ = closed.send(());
    });
    tokio::select! {
        _ = parent_closed => Ok(()),
        result = watch_session() => result,
    }
}

async fn watch_session() -> Result<()> {
    let connection = Connection::system().await?;
    let bus = DBusProxy::new(&connection).await?;
    let mut owner_changed = bus
        .receive_name_owner_changed_with_args(&[(0, LOGIN)])
        .await?;
    let owner = bus.get_name_owner(LOGIN.try_into()?).await?;
    // Pin sender identity and subscribe before even resolving the path. Signals emitted during
    // lookup and the initial property read are queued, including a quick lock/unlock cycle.
    let rule = MatchRule::builder()
        .msg_type(Type::Signal)
        .sender(owner.clone())?
        .path_namespace(MANAGER_PATH)?
        .build();
    let mut signals = MessageStream::for_match_rule(rule, &connection, None).await?;
    let manager = Proxy::new(&connection, &owner, MANAGER_PATH, MANAGER).await?;
    let path = current_session(&manager, &bus).await?;
    let properties = PropertiesProxy::builder(&connection)
        .destination(&owner)?
        .path(&path)?
        .build()
        .await?;
    let snapshot = properties.get_all(SESSION.try_into()?);
    let revoked = async {
        while let Some(signal) = signals.next().await {
            if ends_session(&signal?, &path)? {
                break;
            }
        }
        Ok::<(), anyhow::Error>(())
    };
    tokio::pin!(revoked);
    tokio::select! {
        biased;
        _ = owner_changed.next() => return Ok(()),
        result = &mut revoked => return result,
        state = snapshot => ensure!(can_share(&state?), "graphical session is not available"),
    }
    writeln!(io::stdout().lock(), "ready")?;
    tokio::select! {
        _ = owner_changed.next() => Ok(()),
        result = revoked => result,
    }
}

async fn current_session(manager: &Proxy<'_>, bus: &DBusProxy<'_>) -> Result<OwnedObjectPath> {
    match manager
        .call("GetSessionByPID", &(std::process::id(),))
        .await
    {
        Ok(path) => return Ok(path),
        Err(zbus::Error::MethodError(name, _, _))
            if name.as_str() == "org.freedesktop.login1.NoSessionForPID" => {}
        Err(error) => return Err(error.into()),
    }

    // Desktops may launch Electron as a systemd user service outside the login scope.
    // Only use its explicit session ID and verify that the graphical user owns it.
    let id = std::env::var("XDG_SESSION_ID").context("missing graphical session ID")?;
    ensure!(
        !id.is_empty() && id != "auto" && id != "self",
        "expected a specific session ID"
    );
    let path: OwnedObjectPath = manager.call("GetSession", &(id,)).await?;
    let connection = manager.connection();
    let session = Proxy::new(connection, manager.destination(), &path, SESSION).await?;
    let (session_uid, _): (u32, OwnedObjectPath) = session.get_property("User").await?;
    let unique_name = connection.unique_name().context("missing bus identity")?;
    let uid = bus.get_connection_unix_user(unique_name.into()).await?;
    ensure!(
        session_uid == uid,
        "graphical session belongs to another user"
    );
    Ok(path)
}

fn can_share(state: &HashMap<String, OwnedValue>) -> bool {
    let boolean = |key| state.get(key).and_then(|value| bool::try_from(value).ok());
    matches!(state.get("Type").and_then(|value| <&str>::try_from(value).ok()), Some("x11" | "wayland"))
        && boolean("Active") == Some(true)
        && boolean("LockedHint") == Some(false)
        // Older logind versions support LockedHint without publishing CanLock.
        && (!state.contains_key("CanLock") || boolean("CanLock") == Some(true))
}

fn ends_session(message: &Message, session: &ObjectPath<'_>) -> Result<bool> {
    let header = message.header();
    let path = header.path().context("missing signal path")?;
    let interface = header
        .interface()
        .context("missing signal interface")?
        .as_str();
    let member = header.member().context("missing signal name")?.as_str();
    if path.as_str() == MANAGER_PATH && interface == MANAGER && member == "SessionRemoved" {
        let body = message.body();
        let (_, removed): (&str, ObjectPath<'_>) = body.deserialize()?;
        return Ok(&removed == session);
    }
    if path != session {
        return Ok(false);
    }
    if interface == SESSION && member == "Lock" {
        return Ok(true);
    }
    let Some(change) = PropertiesChanged::from_message(message.clone()) else {
        return Ok(false);
    };
    let args = change.args()?;
    Ok(args.interface_name().as_str() == SESSION
        && ["LockedHint", "Active", "Type"].iter().any(|key| {
            args.changed_properties().contains_key(key)
                || args.invalidated_properties().contains(key)
        }))
}

#[cfg(test)]
mod tests;
