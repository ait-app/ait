use super::*;

fn at(value: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(value)
        .unwrap()
        .with_timezone(&Utc)
}

fn report() -> Value {
    json!({"status":"available","fetchedAt":"2030-01-01T12:00:00Z",
        "windows":[
            {"id":"third-party-5h","label":"5 hours","remainingPct":0,"resetsAt":"2030-01-01T15:00:00Z"},
            {"id":"third-party-weekly","label":"Weekly","remainingPct":50,"resetsAt":"2030-01-07T00:00:00Z"}],
        "pools":[{"id":"third-party","label":"Claude and GPT models","modelIds":["exact-model"],
            "mappingSource":"native-model-id","windowIds":["third-party-5h","third-party-weekly"]}]})
}

#[test]
fn model_health_requires_exact_native_mapping_and_every_window() {
    let report = report();
    let known = project(
        "provider",
        Some("exact-model"),
        "/repo",
        false,
        &report,
        at("2030-01-01T12:01:00Z"),
    );
    assert_eq!(known["mapping"]["status"], "known");
    assert_eq!(known["health"]["status"], "limited");
    assert_eq!(known["pools"][0]["windows"][0]["total"], 100);
    assert!(known["pools"][0]["windows"][0]["absoluteTotal"].is_null());
    assert_eq!(known["freshness"]["ageSeconds"], 60);
    let unknown = project(
        "provider",
        Some("exact-model-other"),
        "/repo",
        false,
        &report,
        at("2030-01-01T12:01:00Z"),
    );
    assert_eq!(unknown["mapping"]["status"], "unknown");
    assert_eq!(unknown["health"]["status"], "unknown");
    assert_eq!(unknown["pools"][0]["health"], "limited");
    assert_eq!(unknown["model"], "exact-model-other");

    let mut unmapped = report.clone();
    unmapped["pools"][0]["modelIds"] = json!([]);
    let unknown = project(
        "provider",
        Some("exact-model"),
        "/repo",
        true,
        &unmapped,
        at("2030-01-01T12:01:00Z"),
    );
    assert_eq!(unknown["scope"], "live_agent");
    assert_eq!(unknown["health"]["status"], "unknown");
}

#[test]
fn stale_failed_and_unavailable_reads_never_default_to_healthy() {
    let report = report();
    let stale = project(
        "provider",
        Some("exact-model"),
        "/repo",
        false,
        &report,
        at("2030-01-01T12:06:00Z"),
    );
    assert_eq!(stale["health"]["status"], "unknown");
    assert_eq!(stale["freshness"]["status"], "stale");
    for (status, expected) in [("error", "error"), ("unavailable", "unknown")] {
        let failed = project(
            "provider",
            Some("exact-model"),
            "/repo",
            false,
            &json!({"status":status,"nextRefreshAt":"2030-01-01T12:10:00Z"}),
            at("2030-01-01T12:01:00Z"),
        );
        assert_eq!(failed["health"]["status"], expected);
        assert_eq!(failed["freshness"]["status"], "unknown");
        assert!(failed["fetchedAt"].is_null());
        assert_eq!(failed["freshness"]["nextRefreshAt"], "2030-01-01T12:10:00Z");
    }
    let mut unmapped = report.clone();
    unmapped.as_object_mut().unwrap().remove("pools");
    let unknown = project(
        "provider",
        Some("exact-model"),
        "/repo",
        false,
        &unmapped,
        at("2030-01-01T12:01:00Z"),
    );
    assert_eq!(unknown["unmappedWindows"].as_array().unwrap().len(), 2);
    assert_eq!(unknown["pools"].as_array().unwrap().len(), 0);
    assert_eq!(unknown["health"]["status"], "unknown");
}

#[test]
fn consumption_rate_requires_two_matching_pool_and_reset_samples() {
    let mut prior = report();
    prior["windows"][0]["remainingPct"] = json!(100);
    let previous = json!({"fetchedAt":"2030-01-01T12:00:00Z","report":prior});
    let mut current = report();
    current["windows"][0]["remainingPct"] = json!(75);
    attach_rates(&mut current, Some(&previous), "2030-01-01T12:30:00Z");
    assert_eq!(current["windows"][0]["consumptionRate"]["perHour"], 50.0);
    assert_eq!(
        current["windows"][0]["consumptionRate"]["unit"],
        "percentage_points"
    );
    for case in ["first-sample", "reset", "refill", "other-pool", "same-time"] {
        let mut current = report();
        current["windows"][0]["remainingPct"] = json!(75);
        let mut previous = previous.clone();
        match case {
            "first-sample" => {}
            "reset" => current["windows"][0]["resetsAt"] = json!("2030-01-02T00:00:00Z"),
            "refill" => previous["report"]["windows"][0]["remainingPct"] = json!(50),
            "other-pool" => previous["report"]["pools"][0]["id"] = json!("different-account-pool"),
            "same-time" => previous["fetchedAt"] = json!("2030-01-01T12:30:00Z"),
            _ => unreachable!(),
        }
        attach_rates(
            &mut current,
            (case != "first-sample").then_some(&previous),
            "2030-01-01T12:30:00Z",
        );
        assert!(
            current["windows"][0]["consumptionRate"]["perHour"].is_null(),
            "{case}"
        );
    }
}
