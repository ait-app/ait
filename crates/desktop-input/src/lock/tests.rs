use zbus::zvariant::{Str, Value};

use super::*;

const CURRENT: &str = "/org/freedesktop/login1/session/_32";
const OTHER: &str = "/org/freedesktop/login1/session/_33";

#[test]
fn snapshot_requires_an_active_unlocked_graphical_session() {
    let mut state = HashMap::from([
        ("Active".into(), true.into()),
        ("LockedHint".into(), false.into()),
        ("Type".into(), Str::from("x11").into()),
    ]);
    assert!(can_share(&state));
    state.insert("Type".into(), Str::from("wayland").into());
    assert!(can_share(&state));
    for (key, value) in [
        ("Type", Str::from("tty").into()),
        ("Active", false.into()),
        ("LockedHint", true.into()),
        ("CanLock", false.into()),
    ] {
        let before = state.insert(key.into(), value);
        assert!(!can_share(&state));
        if let Some(previous) = before {
            state.insert(key.into(), previous);
        }
    }
    state.remove("CanLock");
    state.remove("LockedHint");
    assert!(!can_share(&state));
}

#[test]
fn only_the_captured_session_can_be_revoked() -> Result<()> {
    let session = ObjectPath::try_from(CURRENT)?;
    for (path, expected) in [(CURRENT, true), (OTHER, false)] {
        let lock = Message::signal(path, SESSION, "Lock")?.build(&())?;
        assert_eq!(ends_session(&lock, &session)?, expected);
        let removed = Message::signal(MANAGER_PATH, MANAGER, "SessionRemoved")?
            .build(&("test", ObjectPath::try_from(path)?))?;
        assert_eq!(ends_session(&removed, &session)?, expected);
    }
    Ok(())
}

#[test]
fn changes_and_invalidations_revoke_even_if_the_session_has_already_unlocked() -> Result<()> {
    let session = ObjectPath::try_from(CURRENT)?;
    for (key, expected) in [("Active", true), ("LockedHint", true), ("IdleHint", false)] {
        let signal = || {
            Message::signal(
                CURRENT,
                "org.freedesktop.DBus.Properties",
                "PropertiesChanged",
            )
        };
        let changed = HashMap::from([(key, Value::Bool(false))]);
        let empty: Vec<&str> = Vec::new();
        let message = signal()?.build(&(SESSION, changed, empty))?;
        assert_eq!(ends_session(&message, &session)?, expected);
        let no_values: HashMap<&str, Value<'_>> = HashMap::new();
        let message = signal()?.build(&(SESSION, no_values, vec![key]))?;
        assert_eq!(ends_session(&message, &session)?, expected);
    }
    Ok(())
}
