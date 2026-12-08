use super::*;

fn choice(value: &str, label: &str, checked: bool) -> Choice {
    Choice {
        value: value.to_owned(),
        label: label.to_owned(),
        checked,
        disabled: false,
    }
}

fn choices(field: &Field) -> &Choices {
    let Kind::Choice(choices) = &field.kind else {
        panic!("expected a choice field: {field:?}");
    };
    choices
}

fn text(field: &Field) -> &Text {
    let Kind::Text(text) = &field.kind else {
        panic!("expected a text field: {field:?}");
    };
    text
}

fn questions(fields: &[Field]) -> Vec<&str> {
    fields.iter().map(|field| field.question.as_str()).collect()
}

#[test]
fn reads_the_form_omp_19_sends_for_one_radio_question() {
    // Captured from OMP 19.2.1 `--mode rpc-ui` after the model called `ask`.
    let fields = read(
        "<form>\n<fieldset>\n<legend>Which colour do you prefer?</legend>\n<label><input \
         type=\"radio\" name=\"colour\" value=\"red\" checked> Red</label>\n<label><input \
         type=\"radio\" name=\"colour\" value=\"blue\"> Blue</label>\n</fieldset>\n</form>",
    );

    assert_eq!(
        fields,
        [Field {
            name: "colour".to_owned(),
            question: "Which colour do you prefer?".to_owned(),
            description: Vec::new(),
            required: false,
            kind: Kind::Choice(Choices {
                options: vec![choice("red", "Red", true), choice("blue", "Blue", false)],
                multi: false,
                select: false,
                other: true,
            }),
        }]
    );
}

#[test]
fn a_group_asks_the_text_before_it_and_shows_the_legend_as_description() {
    let fields = read(
        "<fieldset><legend>Setup</legend><p>Pick a database.</p>\
         <label><input type=radio name=db value=pg>Postgres</label>\
         <label><input type=radio name=db value=lite>SQLite</label>\
         <p>Pick a cache.</p><label><input type=radio name=cache value=r>Redis</label>\
         <label><input type=radio name=cache value=none>None</label></fieldset>",
    );

    assert_eq!(questions(&fields), ["Pick a database.", "Pick a cache."]);
    assert_eq!(fields[0].description, ["Setup"]);
    assert!(fields[1].description.is_empty());
}

#[test]
fn text_before_a_fieldset_describes_its_first_field_without_replacing_the_legend() {
    let fields = read(
        "<p>Set up the demo.</p><fieldset><legend>Colour?</legend>\
         <label><input type=radio name=c value=r>Red</label></fieldset>\
         <fieldset><p>Late note.</p></fieldset><input type=radio name=d value=x>",
    );

    assert_eq!(questions(&fields), ["Colour?", "x"]);
    assert_eq!(fields[0].description, ["Set up the demo."]);
    assert_eq!(fields[1].description, ["Late note."]);
}

#[test]
fn every_group_in_a_fieldset_without_text_asks_its_legend() {
    let fields = read(
        "<fieldset><legend>Choose</legend><input type=radio name=a value=1><input \
         type=radio name=a value=2><input type=checkbox name=b value=x></fieldset>",
    );

    assert_eq!(questions(&fields), ["Choose", "Choose"]);
    assert_eq!(choices(&fields[0]).options[0].label, "1");
}

#[test]
fn text_fields_use_their_label_for_label_aria_label_title_or_text_before_them() {
    let fields = read(
        r#"<label>Your name <input name=name></label>
        <label for=mail>E-mail</label><input id=mail name=mail type=email>
        <input name=city aria-label="  Home   city ">
        <input name=age title=Age type=number>
        <p>What should we call the project?</p><input name=project_title>
        <input name=fallback-name_here>"#,
    );

    assert_eq!(
        questions(&fields),
        [
            "Your name",
            "E-mail",
            "Home city",
            "Age",
            "What should we call the project?",
            "Fallback name here"
        ]
    );
    assert!(fields.iter().all(|field| field.description.is_empty()));
}

#[test]
fn a_label_naming_another_control_is_not_shown_as_text() {
    let fields = read(
        "<label for=a>First</label><label for=a>Second</label><input id=a name=a>\
         <label>Plain</label><input name=b>",
    );

    assert_eq!(questions(&fields), ["First", "Plain"]);
    assert_eq!(fields[0].description, ["Second"]);
}

#[test]
fn selects_default_to_their_first_enabled_option_unless_multiple() {
    let fields = read(
        "<label>Region <select name=region><option disabled>Pick</option>\
         <option value=eu>Europe<option>Asia</select></label>\
         <select name=tags multiple><option selected>a</option><option>b</option></select>",
    );

    let region = choices(&fields[0]);
    assert_eq!(fields[0].question, "Region");
    assert!(region.select && !region.multi && !region.other);
    assert_eq!(
        region
            .options
            .iter()
            .map(|option| (
                option.value.as_str(),
                option.label.as_str(),
                option.disabled
            ))
            .collect::<Vec<_>>(),
        [
            ("Pick", "Pick", true),
            ("eu", "Europe", false),
            ("Asia", "Asia", false)
        ]
    );
    assert_eq!(region.default_value(), Some("eu"));
    let tags = choices(&fields[1]);
    assert!(tags.multi && tags.array());
    assert_eq!(tags.default_value(), Some("a"));
}

#[test]
fn checkbox_groups_take_other_unless_an_option_is_labelled_other() {
    let fields = read(
        "<p>Features?</p><label><input type=checkbox name=f value=a checked>Auth</label>\
         <label><input type=checkbox name=f value=o>Other: describe</label>\
         <p>Agree?</p><label><input type=checkbox name=ok>I agree</label>\
         <p>Size?</p><label><input type=radio name=s value=s>Otherwise small</label>\
         <label><input type=radio name=s value=l>Large</label>",
    );

    let features = choices(&fields[0]);
    assert!(features.multi && features.array() && !features.other);
    let agree = choices(&fields[1]);
    assert!(agree.multi && !agree.array() && !agree.other);
    assert_eq!(agree.options, [choice("on", "I agree", false)]);
    assert!(choices(&fields[2]).other);
    assert_eq!(choices(&fields[2]).default_value(), None);
}

#[test]
fn a_lone_checkbox_without_text_asks_its_option_label() {
    let fields = read("<label><input type=checkbox name=ok>Send a copy</label>");

    assert_eq!(questions(&fields), ["Send a copy"]);
}

#[test]
fn hidden_buttons_and_unnamed_controls_are_not_fields() {
    let fields = read(
        "<input type=hidden name=token value=t><input type=submit name=go>\
         <button name=b>Go</button><input type=file name=f><input placeholder=unnamed>\
         <textarea name=notes placeholder=\"Anything else?\">\nline one\nline two</textarea>",
    );

    assert_eq!(fields.len(), 1);
    assert_eq!(
        text(&fields[0]),
        &Text {
            multiline: true,
            value: "line one\nline two".to_owned(),
            placeholder: "Anything else?".to_owned(),
        }
    );
    assert_eq!(fields[0].question, "Notes");
}

#[test]
fn context_blocks_become_descriptions_and_trailing_text_joins_the_last_field() {
    let fields = read(
        "<h2>Plan   review</h2><ul><li>First <b>step</b></li><li>Second</li></ul>\
         <ol><li>One</li></ol><pre>\n  code\n    block  \n</pre><p>a<br>b</p>\
         <label>Verdict <input name=v value=ok></label><p>Thanks!</p><hr><img alt=x>",
    );

    assert_eq!(
        fields[0].description,
        [
            "Plan review",
            "- First step",
            "- Second",
            "1. One",
            "  code\n    block",
            "a\nb",
            "Thanks!"
        ]
    );
    assert_eq!(text(&fields[0]).value, "ok");
    assert!(!fields[0].required);
}

#[test]
fn text_between_options_describes_their_group() {
    let fields = read(
        "<p>Mode?</p><label><input type=radio name=m value=a>Fast</label><p>Skips checks.</p>\
         <label><input type=radio name=m value=b required>Safe</label>",
    );

    assert_eq!(fields[0].description, ["Skips checks."]);
    assert!(fields[0].required);
    assert_eq!(choices(&fields[0]).options.len(), 2);
}

#[test]
fn nested_fieldset_legends_and_lists_with_controls_are_read_in_place() {
    let fields = read(
        "<fieldset><legend>Outer</legend><fieldset><legend>Inner</legend>\
         <ul><li><label><input type=checkbox name=c value=1>One</label></li>\
         <li><label><input type=checkbox name=c value=2>Two</label></li></ul>\
         </fieldset></fieldset><fieldset><legend>Unused</legend></fieldset>\
         <label>After <input name=after></label>",
    );

    assert_eq!(questions(&fields), ["Inner", "After"]);
    assert_eq!(fields[0].description, ["Outer"]);
    assert_eq!(fields[1].description, ["Unused"]);
}

#[test]
fn controls_in_table_cells_use_their_labels() {
    let fields = read(
        "<table><tr><th>Option</th><th>Pick</th></tr>\
         <tr><td>Speed</td><td><label><input type=radio name=p value=s>Fast</label></td></tr>\
         <tr><td>Cost</td><td><label><input type=radio name=p value=c>Cheap</label></td></tr>\
         </table>",
    );

    assert_eq!(fields[0].question, "Speed");
    assert_eq!(fields[0].description, ["Option", "Pick", "Cost"]);
    assert_eq!(
        choices(&fields[0])
            .options
            .iter()
            .map(|option| option.label.as_str())
            .collect::<Vec<_>>(),
        ["Fast", "Cheap"]
    );
}

#[test]
fn only_the_first_form_is_read_and_a_document_without_one_is_read_whole() {
    assert_eq!(
        questions(&read(
            "<p>Before</p><input name=a><form><input name=b></form><form><input name=c></form>"
        )),
        ["B"]
    );
    assert_eq!(questions(&read("<input name=a>")), ["A"]);
    assert!(read("<p>Nothing to ask</p>").is_empty());
}

#[test]
fn labels_skip_scripts_svg_and_controls_and_read_image_alt_text() {
    let fields = read(
        "<label><svg><title>icon</title></svg><img alt=\"Flag:\"> <b>France</b>\
         <script>x</script><input type=radio name=c value=fr></label>\
         <label><div>Ger</div>many<input type=radio name=c value=de></label>",
    );

    assert_eq!(
        choices(&fields[0])
            .options
            .iter()
            .map(|option| option.label.as_str())
            .collect::<Vec<_>>(),
        ["Flag: France", "Ger many"]
    );
}

#[test]
fn humanize_capitalises_and_spaces_names() {
    assert_eq!(humanize("db_engine--choice"), "Db engine choice");
    assert_eq!(humanize("élan"), "Élan");
    assert_eq!(humanize("__"), "");
}

#[test]
fn other_must_be_a_whole_leading_word() {
    assert!(starts_with_other("  OTHER"));
    assert!(starts_with_other("Other (describe)"));
    assert!(!starts_with_other("Otherwise"));
    assert!(!starts_with_other("other_thing"));
    assert!(!starts_with_other("Oth"));
}
