use serde_json::{Value, json};

use super::*;

/// A catalog that declares its unattended mode, as the Claude adapter does.
fn claude(id: &str, mode: Option<&str>) -> Value {
    json!({"id":id,"provider":"claude","currentModeId":mode,"availableModes":[
        {"id":"default","colorTier":"safe"},
        {"id":"plan","colorTier":"planning"},
        {"id":"acceptEdits","colorTier":"moderate"},
        {"id":"auto","colorTier":"moderate","isDefault":true},
        {"id":"bypassPermissions","colorTier":"dangerous","isUnattended":true},
    ]})
}

/// A second classified catalog, as the Codex adapter declares it.
fn codex(id: &str, mode: Option<&str>) -> Value {
    json!({"id":id,"provider":"codex","currentModeId":mode,"availableModes":[
        {"id":"auto","colorTier":"moderate","isDefault":true},
        {"id":"full-access","colorTier":"dangerous","isUnattended":true},
    ]})
}

/// A catalog mirrored from native mode names, which labels every mode alike.
fn mirrored(id: &str, mode: Option<&str>) -> Value {
    json!({"id":id,"provider":"minimax","currentModeId":mode,"availableModes":[
        {"id":"default","colorTier":"moderate"},
        {"id":"bypassPermissions","colorTier":"moderate"},
    ]})
}

#[test]
fn standing_orders_the_modes_of_a_classified_catalog() {
    let agent = claude("a", None);
    let tier = |mode| standing(&agent, mode).unwrap();
    assert!(tier("plan") < tier("default"));
    assert!(tier("default") < tier("acceptEdits"));
    assert_eq!(tier("acceptEdits"), tier("auto"));
    assert!(tier("auto") < tier("bypassPermissions"));
    assert_eq!(tier("bypassPermissions"), Standing::Unattended);
    assert_eq!(standing(&agent, "unlisted"), None);
}

#[test]
fn standing_is_unknown_without_a_declared_unattended_mode_or_tier() {
    let agent = mirrored("a", None);
    assert_eq!(standing(&agent, "default"), None);
    assert_eq!(standing(&agent, "bypassPermissions"), None);
    // Pi and other adapters without modes publish an empty catalog, or none.
    assert_eq!(standing(&json!({"availableModes":[]}), "default"), None);
    assert_eq!(standing(&json!({}), "default"), None);
    let untiered = json!({"availableModes":[
        {"id":"custom"},{"id":"odd","colorTier":"rainbow"},{"id":"full","isUnattended":true}]});
    assert_eq!(standing(&untiered, "custom"), None);
    assert_eq!(standing(&untiered, "odd"), None);
    assert_eq!(standing(&untiered, "full"), Some(Standing::Unattended));
}

#[test]
fn only_a_declared_unattended_current_mode_is_unattended() {
    assert!(unattended(&claude("a", Some("bypassPermissions"))));
    assert!(unattended(&codex("a", Some("full-access"))));
    assert!(!unattended(&claude("a", Some("auto"))));
    // An unset mode runs at a native default this Host cannot vouch for.
    assert!(!unattended(&claude("a", None)));
    assert!(!unattended(&mirrored("a", Some("bypassPermissions"))));
}

#[test]
fn a_mode_within_the_callers_own_or_not_above_the_targets_is_admitted() {
    let caller = claude("parent", Some("acceptEdits"));
    let child = claude("child", Some("default"));
    // The caller's own mode, its equal tier and everything below.
    for mode in ["acceptEdits", "auto", "default", "plan"] {
        assert!(within(&caller, &child, mode), "{mode}");
    }
    assert!(!within(&caller, &child, "bypassPermissions"));
    assert!(!within(&caller, &child, "unlisted"));

    // Lowering, or keeping, a target that already stands above the caller raises nothing.
    let lowly = claude("parent", Some("plan"));
    let raised = claude("child", Some("bypassPermissions"));
    for mode in ["bypassPermissions", "auto", "default", "plan"] {
        assert!(within(&lowly, &raised, mode), "{mode}");
    }
    assert!(!within(&lowly, &child, "acceptEdits"));
    assert!(within(&lowly, &child, "plan"));
}

#[test]
fn self_changes_follow_the_same_ceiling() {
    let own = claude("self", Some("default"));
    assert!(within(&own, &own, "default"));
    assert!(within(&own, &own, "plan"));
    for mode in ["acceptEdits", "auto", "bypassPermissions"] {
        assert!(!within(&own, &own, mode), "{mode}");
    }
}

#[test]
fn modes_of_another_provider_are_compared_only_with_the_targets_present_mode() {
    let caller = claude("parent", Some("auto"));
    let child = codex("child", Some("auto"));
    assert!(within(&caller, &child, "auto"));
    assert!(!within(&caller, &child, "full-access"));
    // The same mode name on another provider is not the caller's own mode.
    let twin = mirrored("child", Some("default"));
    assert!(!within(
        &claude("parent", Some("bypassPermissions")),
        &twin,
        "bypassPermissions"
    ));
    let lowered = codex("child", Some("full-access"));
    assert!(within(&caller, &lowered, "auto"));
}

#[test]
fn modes_that_cannot_be_compared_are_admitted_only_unchanged_or_as_the_callers_own() {
    let caller = mirrored("parent", Some("default"));
    let child = mirrored("child", Some("default"));
    assert!(within(&caller, &child, "default"));
    assert!(!within(&caller, &child, "bypassPermissions"));
    let loose = mirrored("parent", Some("bypassPermissions"));
    assert!(within(&loose, &child, "bypassPermissions"));
    // A caller without a stored mode vouches for nothing but the target's present mode.
    let unset = claude("parent", None);
    let claude_child = claude("child", Some("default"));
    assert!(within(&unset, &claude_child, "default"));
    assert!(within(&unset, &claude_child, "plan"));
    assert!(!within(&unset, &claude_child, "auto"));
    let fresh = claude("child", None);
    assert!(!within(&unset, &fresh, "plan"));
}

#[test]
fn a_request_of_the_callers_own_session_is_not_answered_by_it() {
    let caller = claude("self", Some("default"));
    let other = claude("other", Some("default"));
    let answer = json!({"agentId":"x","requestId":"r","response":{"behavior":"allow"}});
    assert_eq!(
        own_request(&caller, &caller, &answer),
        Err(Failure::Refused(OWN_REQUEST))
    );
    // A request the caller raised as a native child is answered through its owner's writer.
    let mut delegated = answer.clone();
    delegated["requestingAgentId"] = json!("self");
    assert_eq!(
        own_request(&caller, &other, &delegated),
        Err(Failure::Refused(OWN_REQUEST))
    );
    assert_eq!(own_request(&caller, &other, &answer), Ok(()));
    delegated["requestingAgentId"] = json!("grandchild");
    assert_eq!(own_request(&caller, &other, &delegated), Ok(()));
}
