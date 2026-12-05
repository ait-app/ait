use std::ffi::OsStr;

use tokio::process::Command;

use super::{WORKSPACE_ID_VARIABLE, export};

/// The variable's entry in `command`, whose value is `None` when the variable is removed.
fn exported(command: &Command) -> Option<(&OsStr, Option<&OsStr>)> {
    command
        .as_std()
        .get_envs()
        .find(|(key, _)| *key == WORKSPACE_ID_VARIABLE)
}

#[test]
fn workspace_identity_overrides_an_earlier_value() {
    let mut command = Command::new("agent");
    command.env(WORKSPACE_ID_VARIABLE, "wks_spoofed");

    export(&mut command, Some("wks_00000000000000a1"));

    assert_eq!(
        exported(&command).and_then(|(_, value)| value),
        Some(OsStr::new("wks_00000000000000a1"))
    );
}

#[test]
fn agent_outside_a_workspace_inherits_no_identity() {
    let mut command = Command::new("agent");

    export(&mut command, None);

    assert_eq!(
        exported(&command),
        Some((OsStr::new(WORKSPACE_ID_VARIABLE), None))
    );
}
