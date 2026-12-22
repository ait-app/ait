//! Cedar policies for guest admission and access. Resource resolution stays in the API.
use std::sync::LazyLock;

use cedar_policy::{
    Authorizer, Context, Decision, Entities, EntityUid, PolicySet, Request, Schema, ValidationMode,
    Validator,
};
use model::methods::{Action, GuestTarget, MethodSpec};
use model::share::{ClientKind, CustomAccess, ShareRole, Visitor};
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
    action admit, read, write, connect, admin appliesTo {
        principal: [User], resource: [Share],
        context: { role: String,
                   custom: { files: String, download: Bool, agents: String, control: String,
                             create: Bool, approve: Bool, terminal: String, git: String },
                   scope: String, target: String, otherCreator: Bool,
                   group: String, device: String, kind: String, night: Bool, weekend: Bool,
                   revoked: Bool, requiredDevice: String, exactAgent: Bool }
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
            Operation::Terminal => {
                r#"["Terminal", "TerminalDrive", "TerminalFilter", "TerminalCreate", "ItemsClose"].contains(context.target)"#
            }
            // Preserve existing file restrictions on checkout mutations. A file permit,
            // however, cannot grant a push or other Git capability.
            Operation::Files if !self.allow => {
                r#"action == Action::"write" && ["File", "Edit", "Git", "GitPush", "GitRemote"].contains(context.target)"#
            }
            Operation::Files => {
                r#"action == Action::"write" && ["File", "Edit"].contains(context.target)"#
            }
            Operation::Download => r#"["Download", "AgentDownload"].contains(context.target)"#,
            Operation::Approve => r#"context.target == "Approve""#,
        };
        // Custom is an explicit ceiling. Only restrictions apply to custom grants.
        let (effect, guard) = if self.allow {
            ("permit", r#"context.role != "custom" && "#)
        } else {
            ("forbid", "")
        };
        format!(
            "{effect}(principal,action,resource) when {{ {guard}{subject} && {target} && {when} && {operation} }};"
        )
    }
}

impl Default for Policies {
    fn default() -> Self {
        Self::compile(Vec::new()).expect("built-in guest policy")
    }
}

/// Facts available at the current stage of a method invocation.
#[derive(Clone, Copy, Debug)]
pub enum Resource<'a> {
    /// Capability discovery or initial check before looking up a resource.
    Method,
    /// Exact identifier supplied for a single-Agent request.
    Agent(&'a str),
    /// Whether the resolved object belongs to this visitor and grant.
    CreatedByVisitor(bool),
}

/// Host facts for checks that cannot be made at capability discovery.
#[derive(Clone, Copy, Default)]
struct Facts {
    other_creator: bool,
    different_agent: bool,
    required_device: Option<Uuid>,
    revoked: bool,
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
        let mut source = String::from(include_str!("guest.cedar"));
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

    /// Check an accepted grant against revocations and verified device restrictions.
    /// The role comes from the Host setting, never the relay assertion.
    #[must_use]
    pub fn admits(
        &self,
        visitor: &Visitor,
        role: ShareRole,
        required_device: Option<Uuid>,
        revoked: bool,
    ) -> bool {
        self.decide(
            visitor,
            role,
            ("admit", GuestTarget::Handshake),
            Time::default(),
            Facts {
                required_device,
                revoked,
                ..Facts::default()
            },
        )
        .unwrap_or(false)
    }

    /// Whether this session uses the whole-Host management projection.
    #[must_use]
    pub fn manages_host(&self, visitor: &Visitor) -> bool {
        self.decide(
            visitor,
            visitor.permission,
            ("admin", GuestTarget::HostOperator),
            Time::default(),
            Facts::default(),
        )
        .unwrap_or(false)
    }

    /// Evaluate a method and its resolved resource at Host time. Errors fail closed.
    #[must_use]
    pub fn allows(
        &self,
        visitor: &Visitor,
        method: MethodSpec,
        time: Time,
        resource: Resource<'_>,
    ) -> bool {
        let facts = Facts {
            other_creator: matches!(resource, Resource::CreatedByVisitor(false)),
            different_agent: matches!(resource, Resource::Agent(id) if visitor.resource_key != id),
            ..Facts::default()
        };
        let action = match method.action {
            Action::Admin => "admin",
            Action::Connect => "connect",
            Action::Read => "read",
            Action::Write => "write",
        };
        self.decide(
            visitor,
            visitor.permission,
            (action, method.target),
            time,
            facts,
        )
        .unwrap_or(false)
    }

    fn decide(
        &self,
        visitor: &Visitor,
        role: ShareRole,
        (action, target): (&str, GuestTarget),
        time: Time,
        facts: Facts,
    ) -> Option<bool> {
        let custom = match role {
            ShareRole::Custom(access) => access,
            _ => CustomAccess::default(),
        };
        let context = Context::from_json_value(json!({
            "role": role.name(),
            "custom": custom,
            "scope": visitor.resource_kind,
            "target": target,
            "otherCreator": facts.other_creator,
            "revoked": facts.revoked,
            "requiredDevice": facts.required_device.map(|id| id.to_string()).unwrap_or_default(),
            "exactAgent": !facts.different_agent,
            "device": visitor.client.as_ref().map(|client|client.node_id.to_string()).unwrap_or_default(),
            "kind":visitor.client.as_ref().map_or_else(||json!(""), |client|json!(client.kind)),
            "group": visitor.group_id.map(|id| id.to_string()).unwrap_or_default(),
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
