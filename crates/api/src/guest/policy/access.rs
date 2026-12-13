//! Map wire names to component-owned actions before any resource lookup.
use std::collections::HashMap;
use std::sync::LazyLock;

use chrono::{Datelike, Local, Timelike};
use model::methods::{Action, MethodSpec};
use model::share::Permission;

use super::Session;

static METHODS: LazyLock<HashMap<&'static str, MethodSpec>> = LazyLock::new(|| {
    crate::capabilities::implemented_methods()
        .chain([MethodSpec::request("server.status.unsubscribe").read()])
        .map(|spec| (spec.name, spec))
        .collect()
});

pub(super) fn allows(session: &Session, method: &str) -> bool {
    let Some(&spec) = METHODS.get(method) else {
        return false;
    };
    if session.cancellation().is_cancelled() {
        return false;
    }
    let policies = &session.registration.policies;
    if session.visitor.permission == Permission::Operate
        && (policies.rules().is_empty() || spec.action == Action::Admin)
    {
        // Preserve the old scope policy for existing grants. Legacy node management
        // still goes through node::allows and never reaches owner-only RPCs.
        return true;
    }
    let now = Local::now();
    let time = authz::Time {
        night: !(8..22).contains(&now.hour()),
        weekend: now.weekday().number_from_monday() >= 6,
    };
    policies.allows(&session.visitor, spec, time)
}
