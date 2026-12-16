//! Each turn uses one fixed set of tools and approval rules.

use serde_json::{Value, json};

use super::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Mode {
    Review,
    Plan,
    AcceptEdits,
    Yolo,
}

impl Mode {
    pub(super) fn parse(id: Option<&str>) -> Result<Self, Error> {
        match id {
            None | Some("review") => Ok(Self::Review),
            // Older sessions stored the same read-only tool policy as "read-only".
            Some("plan" | "read-only") => Ok(Self::Plan),
            Some("acceptEdits") => Ok(Self::AcceptEdits),
            Some("yolo") => Ok(Self::Yolo),
            Some(_) => Err(Error::Rejected),
        }
    }

    pub(super) fn id(self) -> &'static str {
        match self {
            Self::Review => "review",
            Self::Plan => "plan",
            Self::AcceptEdits => "acceptEdits",
            Self::Yolo => "yolo",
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
            Mode::Review,
            "Review edits and commands",
            "Shield",
            "safe",
            "Approve each file change and Bash command on the host.",
        ),
        (
            Mode::Plan,
            "Plan Mode",
            "ShieldEllipsis",
            "planning",
            "Answer questions or propose a plan without editing files or running commands.",
        ),
        (
            Mode::AcceptEdits,
            "Auto-edit files",
            "ShieldPlus",
            "moderate",
            "Create and edit project files automatically. Approve each Bash command on the host.",
        ),
        (
            Mode::Yolo,
            "YOLO",
            "ShieldOff",
            "dangerous",
            "Skip approval for edits and Bash in this session. Commands run as the host user \
             with access outside the project and to the network.",
        ),
    ]
    .into_iter()
    .map(|(mode, label, icon, tier, description)| {
        json!({"id": mode.id(), "label": label, "icon": icon, "colorTier": tier,
            "description": description, "isDefault": mode == Mode::Review,
            "isUnattended": mode == Mode::Yolo})
    })
    .collect()
}
