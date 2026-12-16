//! Each turn uses one fixed set of tools and approval rules.

use serde_json::{Value, json};

use super::Error;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Mode {
    Review,
    ReadOnly,
    Plan,
    AcceptEdits,
    Yolo,
}

impl Mode {
    pub(super) fn parse(id: Option<&str>) -> Result<Self, Error> {
        match id {
            None | Some("review") => Ok(Self::Review),
            Some("read-only") => Ok(Self::ReadOnly),
            Some("plan") => Ok(Self::Plan),
            Some("acceptEdits") => Ok(Self::AcceptEdits),
            Some("yolo") => Ok(Self::Yolo),
            Some(_) => Err(Error::Rejected),
        }
    }

    pub(super) fn allows_edits(self) -> bool {
        matches!(self, Self::Review | Self::AcceptEdits | Self::Yolo)
    }

    pub(super) fn auto_approves(self, name: &str) -> bool {
        match name {
            "edit_file" | "write_file" => matches!(self, Self::AcceptEdits | Self::Yolo),
            "bash" => self == Self::Yolo,
            _ => false,
        }
    }
}

pub(super) fn modes() -> Vec<Value> {
    [
        (
            "review",
            "Review edits and commands",
            "Shield",
            "safe",
            "Approve each file change and Bash command on the host.",
        ),
        (
            "read-only",
            "Read only",
            "Eye",
            "safe",
            "List, find, read and search project files without running commands.",
        ),
        (
            "plan",
            "Plan Mode",
            "ShieldEllipsis",
            "planning",
            "Explore the project and propose a plan without editing files or running commands.",
        ),
        (
            "acceptEdits",
            "Accept File Edits",
            "ShieldPlus",
            "moderate",
            "Create and edit project files automatically. Approve each Bash command on the host.",
        ),
        (
            "yolo",
            "YOLO",
            "ShieldOff",
            "dangerous",
            "Skip approval for edits and Bash. Commands run as the host user with access outside the project and to the network.",
        ),
    ]
    .into_iter()
    .map(|(id, label, icon, tier, description)| {
        json!({"id": id, "label": label, "icon": icon, "colorTier": tier,
            "description": description, "isDefault": id == "review", "isUnattended": id == "yolo"})
    })
    .collect()
}
