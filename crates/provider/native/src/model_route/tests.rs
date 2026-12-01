use super::*;

#[test]
fn ids_split_at_the_first_slash_and_round_trip() {
    let id = join("openrouter", "anthropic/claude");

    assert_eq!(id, "openrouter/anthropic/claude");
    assert_eq!(
        split(&id).unwrap(),
        ["openrouter".to_owned(), "anthropic/claude".to_owned()]
    );
}

#[test]
fn stored_json_array_ids_stay_readable() {
    let stored = r#"["provider","model/variant"]"#;

    assert_eq!(
        split(stored).unwrap(),
        ["provider".to_owned(), "model/variant".to_owned()]
    );
    assert_eq!(canonical(stored).unwrap(), "provider/model/variant");
    assert_eq!(
        canonical("provider/model/variant").unwrap(),
        "provider/model/variant"
    );
}

#[test]
fn malformed_ids_are_refused() {
    for id in [
        "",
        "model",
        "/model",
        "provider/",
        " /model",
        r#"["one"]"#,
        r#"["","model"]"#,
        r#"["p","m","extra"]"#,
        r#"["p",1]"#,
        "[p/m",
    ] {
        assert_eq!(split(id), None, "{id}");
        assert_eq!(canonical(id), None, "{id}");
    }
}
