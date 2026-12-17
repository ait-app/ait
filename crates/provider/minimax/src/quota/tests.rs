use super::*;

fn status(quota: Value) -> Value {
    let mut native = json!({"managedTokenPresent":true,"tokenPlanQuotaState":"available"});
    native["tokenPlanQuota"] = quota;
    native
}

#[test]
fn native_percentages_are_remaining_and_zero_is_a_real_observation() {
    let mut native = status(json!({
        "fiveHour":{"remainingPercent":0,"resetAtMs":1_800_000_000_123_i64},
        "weekly":{"remainingPercent":100}
    }));
    native["credits"] = json!(0);
    let report = project(&native).unwrap();
    let five = &report["windows"][0];
    assert_eq!(five["id"], "five_hour");
    assert_eq!(five["summary"], true);
    assert_eq!(five["remainingPct"], 0.0);
    assert_eq!(five["usedPct"], 100.0);
    assert_eq!(five["tone"], "danger");
    assert_eq!(five["resetsAt"], "2027-01-15T08:00:00.123Z");
    let week = &report["windows"][1];
    assert_eq!(week["summary"], false);
    assert_eq!(week["usedPct"], 0.0);
    assert_eq!(week["tone"], "ok");
    assert!(week["resetsAt"].is_null());
    assert_eq!(report["balances"][0]["remaining"], 0.0);
}

#[test]
fn unknown_or_unlimited_windows_do_not_turn_into_full_or_empty_meters() {
    let mut native = status(json!({
        "fiveHour":{"unlimited":true,"remainingPercent":0},
        "weekly":{"unlimited":true}
    }));
    native["tier"] = json!("bad\nlabel");
    native["credits"] = json!("NaN");
    let report = project(&native).unwrap();
    assert!(report["planLabel"].is_null());
    assert_eq!(report["balances"], json!([]));
    assert_eq!(report["windows"], json!([]));
    assert_eq!(report["details"][0]["value"], "Unlimited");
    for remaining in [json!(-1), json!(101), json!("90%"), Value::Null] {
        let native = status(json!({"weekly":{"remainingPercent":remaining}}));
        assert_eq!(project(&native), Err(AgentSessionError::Failed));
    }
}

#[test]
fn signed_out_and_unsubscribed_are_hidden_but_temporary_failures_remain_visible() {
    for native in [
        json!({"managedTokenPresent":false,"tokenPlanQuotaState":"unavailable"}),
        json!({"managedTokenPresent":true,"tokenPlanQuotaState":"not-subscribed"}),
    ] {
        assert_eq!(project(&native), Err(AgentSessionError::Unavailable));
    }
    let failure = json!({"managedTokenPresent":true,"tokenPlanQuotaState":"unavailable"});
    assert_eq!(project(&failure), Err(AgentSessionError::Failed));
}
