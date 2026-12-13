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

/// Arbitrary guest strings, unknown methods and request parameters must never enter the log.
pub(crate) fn record_denial(session: &Session, state: &crate::Shared, method: &str) {
    if let Some(spec) = METHODS.get(method) {
        state.shares.record_denial(&session.author, spec.name);
    }
}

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
    policies.allows(&session.visitor, spec, time_at(Local::now().naive_local()))
}

pub(super) fn time_at(now: chrono::NaiveDateTime) -> authz::Time {
    authz::Time {
        night: !(8..22).contains(&now.hour()),
        weekend: now.weekday().number_from_monday() >= 6,
    }
}

/// Disconnect time-limited sessions at a policy transition. Existing subscriptions
/// must be reauthorized even when no further inbound requests arrive.
pub(crate) async fn time_boundary(session: Option<&Session>) {
    let Some(session) = session else {
        return std::future::pending().await;
    };
    let applies = |when| {
        session.registration.policies.rules().iter().any(|rule| {
            rule.when == when
                && rule
                    .share_id
                    .is_none_or(|id| id == session.visitor.share_id)
        })
    };
    let night = applies(authz::When::Night);
    let weekend = applies(authz::When::Weekend);
    if !night && !weekend {
        return std::future::pending().await;
    }
    let mut now = Local::now();
    let initial = time_at(now.naive_local());
    loop {
        // Recompute local civil time after each minute tick, including across DST.
        let wait =
            60_000 - u64::from(now.second()) * 1_000 - u64::from(now.timestamp_subsec_millis());
        tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
        now = Local::now();
        let next = time_at(now.naive_local());
        if (night && next.night != initial.night) || (weekend && next.weekend != initial.weekend) {
            return;
        }
    }
}
