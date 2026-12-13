//! Cedar policies for already admitted guests. Resource resolution stays in the API.
use std::sync::LazyLock;

use cedar_policy::{
    Authorizer, Context, Decision, Entities, EntityUid, PolicySet, Request, Schema, ValidationMode,
    Validator,
};
use model::methods::{Action, MethodSpec};
use model::share::{ClientKind, Permission, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

/// Who a rule targets. Group membership is proven by the admitted group grant.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Subject {
    /// All admitted guests.
    Everyone,
    /// One account.
    User(Uuid),
    /// Guests admitted through this group.
    Group(Uuid),
    /// A verified installation.
    Device(Uuid),
    /// Family of a verified installation.
    Kind(ClientKind),
}

/// Additional operations the owner can authorize or restrict.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    /// All reads.
    Read,
    /// All mutations.
    Write,
    /// Watching and controlling terminals.
    Terminal,
    /// File changes.
    Files,
    /// Downloading files or exports.
    Download,
    /// Resolving permission requests.
    Approve,
}

/// Time in the Host's local time zone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum When {
    /// Always applies.
    Always,
    /// From 22:00 until 08:00.
    Night,
    /// Saturday and Sunday.
    Weekend,
}

/// One owner-defined rule. It cannot grant admission or bypass scope and ownership checks.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rule {
    /// An account, a group or every guest.
    pub subject: Subject,
    /// Action group.
    pub operation: Operation,
    /// Limit to one accepted share. None covers all admitted shares.
    pub share_id: Option<Uuid>,
    /// Time constraint.
    pub when: When,
    /// False compiles to a Cedar forbid, which always wins.
    pub allow: bool,
}

/// Time attributes sampled by the Host, never supplied by a client.
#[derive(Debug, Clone, Copy, Default)]
pub struct Time {
    /// Whether it is night on the Host.
    pub night: bool,
    /// Whether it is the weekend on the Host.
    pub weekend: bool,
}

/// A bounded collection of validated, precompiled guest policies.
#[derive(Debug)]
pub struct Policies {
    rules: Vec<Rule>,
    policies: PolicySet,
}

/// A rejected rules update leaves the previous policy in force.
#[derive(Debug, thiserror::Error)]
#[error("invalid sharing rules")]
pub struct InvalidRules;

static SCHEMA: LazyLock<Schema> = LazyLock::new(|| {
    r"
    entity User;
    entity Share;
    action read, write appliesTo {
        principal: [User], resource: [Share],
        context: { granted: Bool, group: String, device: String, kind: String, night: Bool, weekend: Bool,
                   terminal: Bool, files: Bool, download: Bool, approve: Bool }
    };
"
    .parse()
    .expect("built-in share schema")
});

impl Rule {
    fn cedar(&self) -> String {
        let match_device = |field: &str, value: &str| {
            let matches = format!("context.{field} == \"{value}\"");
            if self.allow {
                matches
            } else {
                // Legacy clients must not bypass a device denial by omitting proof.
                format!("({matches} || context.device == \"\")")
            }
        };
        let subject = match self.subject {
            Subject::Device(id) => match_device("device", &id.to_string()),
            Subject::Kind(kind) => match_device(
                "kind",
                match kind {
                    ClientKind::Web => "web",
                    ClientKind::Desktop => "desktop",
                    ClientKind::Mobile => "mobile",
                },
            ),
            Subject::Everyone => "true".to_owned(),
            Subject::User(id) => format!("principal == User::\"{id}\""),
            Subject::Group(id) => format!("context.group == \"{id}\""),
        };
        let target = self.share_id.map_or_else(
            || "true".to_owned(),
            |id| format!("resource == Share::\"{id}\""),
        );
        let when = match self.when {
            When::Always => "true",
            When::Night => "context.night",
            When::Weekend => "context.weekend",
        };
        let operation = match self.operation {
            Operation::Read => "action == Action::\"read\"",
            Operation::Write => "action == Action::\"write\"",
            Operation::Terminal => "context.terminal",
            Operation::Files => "context.files",
            Operation::Download => "context.download",
            Operation::Approve => "context.approve",
        };
        let effect = if self.allow { "permit" } else { "forbid" };
        format!(
            "{effect}(principal,action,resource) when {{ {subject} && {target} && {when} && {operation} }};"
        )
    }
}

impl Default for Policies {
    fn default() -> Self {
        Self::compile(Vec::new()).expect("built-in guest policy")
    }
}

impl Policies {
    /// Compile a complete owner update before installing it.
    ///
    /// # Errors
    /// Returns an error on excess rules, a syntax error or a schema violation.
    pub fn compile(rules: Vec<Rule>) -> Result<Self, InvalidRules> {
        if rules.len() > 64 {
            return Err(InvalidRules);
        }
        let mut source =
            String::from("permit(principal,action,resource) when { context.granted };");
        for rule in &rules {
            source.push_str(&rule.cedar());
        }
        let policies = source.parse().map_err(|_| InvalidRules)?;
        let validation = Validator::new(SCHEMA.clone()).validate(&policies, ValidationMode::Strict);
        if !validation.validation_passed() {
            return Err(InvalidRules);
        }
        Ok(Self { rules, policies })
    }

    /// Return the stored owner configuration for persistence and editing.
    #[must_use]
    pub fn rules(&self) -> &[Rule] {
        &self.rules
    }

    /// Evaluate a method for an admitted visitor at Host time. Errors fail closed.
    #[must_use]
    pub fn allows(&self, visitor: &Visitor, method: MethodSpec, time: Time) -> bool {
        self.decide(visitor, method, time).unwrap_or(false)
    }

    fn decide(&self, visitor: &Visitor, method: MethodSpec, time: Time) -> Option<bool> {
        let (action, granted) = match method.action {
            Action::Admin => return Some(false),
            Action::Connect => return Some(true),
            Action::Read => ("read", visitor.permission != Permission::Write),
            Action::Write => ("write", visitor.permission != Permission::Read),
        };
        let name = method.name;
        let context = Context::from_json_value(json!({
            "granted": granted,
            "device": visitor.client.as_ref().map(|client|client.node_id.to_string()).unwrap_or_default(),
            "kind":visitor.client.as_ref().map_or_else(||json!(""), |client|json!(client.kind)),
            "group": visitor.group_id.map(|id| id.to_string()).unwrap_or_default(),
            "terminal": name.starts_with("terminal.") || name == "agent.items.close.request",
            "files": method.action == Action::Write && (name.starts_with("fs.") || name.starts_with("checkout.")),
            "download": matches!(name, "fs.file.download_token.request" | "agent.timeline.export.request"),
            "approve": name == "agent.permission.resolve.request",
            "night": time.night,
            "weekend": time.weekend,
        }), None).ok()?;
        let principal: EntityUid = format!("User::\"{}\"", visitor.user_id).parse().ok()?;
        let resource = format!("Share::\"{}\"", visitor.share_id).parse().ok()?;
        let action = format!("Action::\"{action}\"").parse().ok()?;
        let request = Request::new(principal, action, resource, context, Some(&SCHEMA)).ok()?;
        let result = Authorizer::new().is_authorized(&request, &self.policies, &Entities::empty());
        Some(result.decision() == Decision::Allow && result.diagnostics().errors().next().is_none())
    }
}

#[cfg(test)]
mod tests;
