use super::*;

fn native(html: &str) -> Value {
    json!({"type":"extension_ui_request","id":"form-1","method":"form","html":html})
}

fn card(html: &str) -> Value {
    request(&native(html), "form-1").unwrap().unwrap()
}

fn data(html: &str, answers: &Value) -> Result<Value, AgentSessionError> {
    answer("form-1", &native(html), answers.as_object().unwrap()).map(|reply| reply["data"].clone())
}

const COLOUR: &str = "<form><fieldset><legend>Which colour do you prefer?</legend>\
    <label><input type=radio name=colour value=red checked> Red</label>\
    <label><input type=radio name=colour value=blue> Blue</label></fieldset></form>";

#[test]
fn one_field_titles_the_card_with_its_question_and_marks_the_preselected_option() {
    assert_eq!(
        card(COLOUR),
        json!({"id":"form-1","provider":"omp","name":"ask","kind":"question",
            "title":"Which colour do you prefer?",
            "input":{"questions":[{"answerKey":"colour","header":"Colour",
                "question":"Which colour do you prefer?",
                "options":[{"label":"Red","description":"Recommended"},{"label":"Blue"}],
                "multiSelect":false,"allowOther":true,"answerFormat":"array","allowEmpty":true}]},
            "actions":[{"id":"allow","label":"Submit","behavior":"allow"},
                {"id":"deny","label":"Cancel","behavior":"deny"}],
            "metadata":{"extensionUiMethod":"form"}})
    );
}

#[test]
fn several_fields_get_unique_answer_keys_and_a_counted_title() {
    let request = card(
        "<p>Intro</p><label>Name <input name=n required></label>\
         <label>Notes<textarea name=n placeholder=More>Draft</textarea></label>\
         <select name=pick required><option>A</option><option>A</option></select>\
         <input type=checkbox name=c value=x>",
    );

    assert_eq!(request["title"], "Answer 4 questions");
    let questions = request["input"]["questions"].as_array().unwrap();
    assert_eq!(
        questions
            .iter()
            .map(|question| question["answerKey"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["n", "n#2", "pick", "c"]
    );
    assert_eq!(questions[0]["description"], "Intro");
    assert_eq!(questions[0]["allowEmpty"], false);
    assert!(questions[0].get("placeholder").is_none());
    assert_eq!(questions[1]["multiline"], true);
    assert_eq!(questions[1]["placeholder"], "Draft");
    assert_eq!(questions[1]["allowEmpty"], true);
    assert_eq!(
        questions[2]["options"],
        json!([{"label":"A"},{"label":"A (A)"}])
    );
    assert_eq!(questions[2]["allowEmpty"], true);
    assert_eq!(questions[3]["multiSelect"], true);
    assert_eq!(questions[3]["allowOther"], false);
}

#[test]
fn a_form_without_named_fields_has_no_card_and_a_request_without_html_fails() {
    assert_eq!(request(&native("<p>Thanks</p>"), "form-1").unwrap(), None);
    assert_eq!(
        request(&json!({"id":"form-1","method":"form"}), "form-1"),
        Err(AgentSessionError::Failed)
    );
}

#[test]
fn choices_answer_with_option_values_and_typed_text() {
    assert_eq!(
        data(COLOUR, &json!({"colour":["Blue"]})).unwrap(),
        json!({"colour":"blue"})
    );
    assert_eq!(
        data(COLOUR, &json!({"colour":["  Green  "]})).unwrap(),
        json!({"colour":"Green"})
    );
    assert_eq!(
        data(COLOUR, &json!({"colour":"Red"})).unwrap(),
        json!({"colour":"red"})
    );
}

#[test]
fn an_unanswered_single_choice_keeps_the_preset_and_one_without_a_preset_is_omitted() {
    assert_eq!(
        data(COLOUR, &json!({"colour":[]})).unwrap(),
        json!({"colour":"red"})
    );
    assert_eq!(data(COLOUR, &json!({})).unwrap(), json!({"colour":"red"}));
    assert_eq!(
        data(
            "<select name=s><option value=1>One</option><option>Two</option></select>\
             <input type=radio name=r value=a><input type=radio name=r value=b>",
            &json!({})
        )
        .unwrap(),
        json!({"s":"1"})
    );
}

#[test]
fn checkbox_groups_and_multiple_selects_answer_arrays() {
    let html = "<label><input type=checkbox name=f value=auth checked>Auth</label>\
        <label><input type=checkbox name=f value=search>Search</label>\
        <select name=m multiple><option value=x>X</option><option value=y>Y</option></select>";

    assert_eq!(
        data(html, &json!({"f":["Search","Auth","Billing"],"m":["Y"]})).unwrap(),
        json!({"f":["search","auth","Billing"],"m":["y"]})
    );
    assert_eq!(
        data(html, &json!({"f":[],"m":[]})).unwrap(),
        json!({"f":[],"m":[]})
    );
}

#[test]
fn a_single_checkbox_answers_its_value_or_nothing() {
    let html = "<label><input type=checkbox name=ok checked>I agree</label>";

    assert_eq!(card(html)["input"]["questions"][0]["allowEmpty"], true);
    assert_eq!(
        data(html, &json!({"ok":["I agree"]})).unwrap(),
        json!({"ok":"on"})
    );
    assert_eq!(data(html, &json!({"ok":[]})).unwrap(), json!({}));
}

#[test]
fn text_answers_keep_the_prefill_when_left_empty() {
    let html = "<input name=a value=preset><textarea name=b></textarea>";

    assert_eq!(
        data(html, &json!({"a":[""],"b":["line 1\nline 2"]})).unwrap(),
        json!({"a":"preset","b":"line 1\nline 2"})
    );
    assert_eq!(
        data(html, &json!({"a":["typed"]})).unwrap(),
        json!({"a":"typed","b":""})
    );
}

#[test]
fn a_repeated_name_submits_the_first_answer() {
    assert_eq!(
        data(
            "<input name=n><input name=n>",
            &json!({"n":["first"],"n#2":["second"]})
        )
        .unwrap(),
        json!({"n":"first"})
    );
}

#[test]
fn disabled_options_are_not_shown_or_accepted() {
    let html = "<select name=s><option disabled>Old</option><option>New</option></select>";

    assert_eq!(
        card(html)["input"]["questions"][0]["options"],
        json!([{"label":"New"}])
    );
    assert_eq!(
        data(html, &json!({"s":["Old"]})),
        Err(AgentSessionError::Rejected)
    );
}

#[test]
fn malformed_answers_are_rejected() {
    let other_free = "<select name=s><option>A</option><option>B</option></select>";
    let rejected = [
        (COLOUR, json!({"unknown":["Red"]})),
        (COLOUR, json!({"colour":[1]})),
        (COLOUR, json!({"colour":{"label":"Red"}})),
        (COLOUR, json!({"colour":["Red","Blue"]})),
        (COLOUR, json!({"colour":["Red","Green"]})),
        (COLOUR, json!({"colour":["Green","Teal"]})),
        (COLOUR, json!({"colour":["   "]})),
        (COLOUR, json!({"colour":["bad\u{0}"]})),
        (COLOUR, json!({"colour":["x".repeat(65537)]})),
        (COLOUR, json!({"colour":vec!["Red"; 129]})),
        (other_free, json!({"s":["C"]})),
        (other_free, json!({"s":["A","A"]})),
        ("<input name=t>", json!({"t":["a","b"]})),
    ];

    for (html, answers) in rejected {
        assert_eq!(
            data(html, &answers),
            Err(AgentSessionError::Rejected),
            "{answers}"
        );
    }
    assert_eq!(
        answer("form-1", &json!({"method":"form"}), &Map::new()),
        Err(AgentSessionError::Rejected)
    );
}

#[test]
fn the_reply_names_the_request() {
    assert_eq!(
        answer(
            "form-9",
            &native(COLOUR),
            json!({"colour":["Blue"]}).as_object().unwrap()
        )
        .unwrap(),
        json!({"type":"extension_ui_response","id":"form-9","data":{"colour":"blue"}})
    );
}

#[test]
fn every_truncation_of_a_form_reads_without_panicking() {
    let html = "<form><p>Ünïcødé &amp; &#x1F600; &bogus</p><fieldset><legend>Wählen?</legend>\
        <label for=a>Name</label><input id=a name='n' value=\"ä\"><textarea name=t>x</TEXTAREA>\
        <select name=s multiple><option selected>é<option value=v>Ω</select>\
        <label><input type=radio name=r value=1 checked>Ein</label><!-- c --><script>a<b</script>\
        <ul><li>一<li>二</ul><table><tr><td>x<td><input type=checkbox name=c></table></fieldset></form>";

    for (end, _) in html.char_indices() {
        let card = request(&native(&html[..end]), "form-1").unwrap();
        if let Some(card) = card {
            let keys = card["input"]["questions"].as_array().unwrap().len();
            assert!(keys > 0);
            answer("form-1", &native(&html[..end]), &Map::new()).unwrap();
        }
    }
    assert_eq!(
        card(html)["input"]["questions"].as_array().unwrap().len(),
        5
    );
}
