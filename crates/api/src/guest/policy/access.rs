//! Evaluate registered methods against the Host's current guest policy.
use authz::Resource;
use chrono::{Datelike, Local, Timelike};
use model::methods::{InboundKind, MethodSpec};

use super::Session;
use crate::connection::validation::lookup;

/// Arbitrary guest strings, unknown methods and request parameters must never enter the log.
pub(crate) fn record_denial(session: &Session, state: &crate::Shared, method: &str) {
    if let Some(metadata) = lookup(method) {
        state
            .shares
            .record_denial(&session.author, metadata.spec.name);
    }
}

pub(super) fn authorize(
    session: &Session,
    method: &str,
    resource: Resource<'_>,
) -> Option<MethodSpec> {
    if session.cancellation().is_cancelled() {
        return None;
    }
    evaluate(
        &session.registration.policies,
        &session.visitor,
        method,
        resource,
    )
}

/// Resolve a registered method and apply the current Host clock at each authorization.
pub(super) fn evaluate(
    policies: &authz::Policies,
    visitor: &model::share::Visitor,
    method: &str,
    resource: Resource<'_>,
) -> Option<MethodSpec> {
    let spec = lookup(method)?.spec;
    let now = time_at(Local::now().naive_local());
    policies
        .allows(visitor, spec, now, resource)
        .then_some(spec)
}

/// A connection list is readable. Other actions also start work or change the catalog.
pub(super) fn request(
    session: &Session,
    request: &model::Request,
    resource: Resource<'_>,
) -> Option<MethodSpec> {
    let spec = authorize(session, request.method.as_str(), resource)?;
    if spec.kind != InboundKind::Request {
        return None;
    }
    if spec.name == "provider.connection.request" && request.params["action"]["type"] != "list" {
        let now = time_at(Local::now().naive_local());
        if !session.registration.policies.allows(
            &session.visitor,
            spec.write(spec.target),
            now,
            resource,
        ) {
            return None;
        }
    }
    Some(spec)
}

/// Check both authorization and the inbound envelope direction.
pub(crate) fn accepts(session: &Session, method: &str, kind: InboundKind) -> bool {
    authorize(session, method, Resource::Method).is_some_and(|spec| spec.kind == kind)
}

pub(super) fn resource(session: &Session, method: &str, created: bool) -> bool {
    authorize(session, method, Resource::CreatedByVisitor(created)).is_some()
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
