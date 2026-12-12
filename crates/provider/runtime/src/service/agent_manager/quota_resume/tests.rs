use super::*;

#[test]
fn quota_resume_waits_for_all_exhausted_windows_on_this_product() {
    let applies = |window: &Value| {
        matches!(
            window["id"].as_str(),
            Some("five_hour" | "weekly" | "codex:primary" | "codex:secondary")
        )
    };
    let now = Utc::now();
    let later = now + chrono::TimeDelta::days(3);
    let mut report = json!({"status":"available","providerId":"claude","windows":[
        {"id":"five_hour","usedPct":100,"resetsAt":now + chrono::TimeDelta::hours(1)},
        {"id":"weekly","remainingPct":0,"resetsAt":later,"shortLabel":"wk"},
        {"id":"weekly_model_opus","usedPct":100,"resetsAt":later + chrono::TimeDelta::days(1)}
    ]});
    assert_eq!(
        exhausted(&report, now, applies),
        Some((Some(later), Some("wk".into())))
    );
    assert_eq!(exhausted(&report, later, applies), None);
    report["providerId"] = json!("codex");
    report["windows"] = json!([
        {"id":"review:primary","usedPct":100,"resetsAt":later},
        {"id":"codex:primary","usedPct":99,"resetsAt":later},
        {"id":"codex:secondary","usedPct":98,"resetsAt":"invalid"}
    ]);
    assert_eq!(exhausted(&report, now, applies), None);
    report["windows"][2]["usedPct"] = json!(100);
    assert_eq!(exhausted(&report, now, applies), Some((None, None)));
    report["windows"][1]["usedPct"] = json!(104);
    assert_eq!(exhausted(&report, now, applies), Some((Some(later), None)));
    report["status"] = json!("error");
    assert_eq!(exhausted(&report, now, applies), None);
}
