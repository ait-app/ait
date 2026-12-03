use super::*;

fn only(document: &Element) -> &Element {
    document.elements().next().unwrap()
}

#[test]
fn reads_nested_elements_attributes_and_text() {
    let document = parse(
        r#"<FORM id=f><Label FOR="a" title='T &amp; U'>Name <INPUT name=a required/></label></form>"#,
    );

    let form = only(&document);
    let label = only(form);
    assert_eq!(form.name, "form");
    assert_eq!(form.attribute("id"), Some("f"));
    assert_eq!(label.attribute("for"), Some("a"));
    assert_eq!(label.attribute("title"), Some("T & U"));
    assert_eq!(label.text(), "Name ");
    let input = only(label);
    assert_eq!(input.name, "input");
    assert!(input.has("required"));
    assert_eq!(input.attribute("required"), Some(""));
    assert!(input.children.is_empty());
}

#[test]
fn void_elements_take_no_children() {
    let document = parse("<p>a<br>b<input name=x>c</p>");

    let paragraph = only(&document);
    assert_eq!(paragraph.text(), "abc");
    assert_eq!(
        paragraph
            .elements()
            .map(|element| element.name.as_str())
            .collect::<Vec<_>>(),
        ["br", "input"]
    );
}

#[test]
fn unclosed_options_items_and_paragraphs_end_at_their_next_sibling() {
    let document =
        parse("<select><option>A<option value=b>B</select><ul><li>1<li>2</ul><p>x<div>y</div>");

    let names: Vec<_> = document
        .descendants()
        .into_iter()
        .map(|element| format!("{}:{}", element.name, element.text()))
        .collect();
    assert_eq!(
        names,
        [
            "select:AB",
            "option:A",
            "option:B",
            "ul:12",
            "li:1",
            "li:2",
            "p:x",
            "div:y"
        ]
    );
}

#[test]
fn table_rows_and_cells_close_without_end_tags() {
    let document = parse("<table><tr><td>a<td>b<tr><th>c</table>");

    let rows: Vec<_> = document
        .descendants()
        .into_iter()
        .filter(|element| element.name == "tr")
        .map(|row| row.elements().map(Element::text).collect::<Vec<_>>())
        .collect();
    assert_eq!(rows, [vec!["a", "b"], vec!["c"]]);
}

#[test]
fn raw_text_elements_keep_markup_and_textarea_decodes_entities() {
    let document = parse(
        "<script>if (a < b) { x = '</div>'; }</SCRIPT><textarea name=t>\n&lt;b&gt; <i>kept</i></Textarea>after",
    );

    let mut elements = document.elements();
    assert_eq!(
        elements.next().unwrap().text(),
        "if (a < b) { x = '</div>'; }"
    );
    assert_eq!(elements.next().unwrap().text(), "\n<b> <i>kept</i>");
    assert_eq!(
        document.children.last(),
        Some(&Node::Text("after".to_owned()))
    );
}

#[test]
fn comments_doctypes_stray_tags_and_unknown_end_tags_are_dropped() {
    let document =
        parse("<!DOCTYPE html><!-- <p>no</p> --><?x?>a < b </nope>c</ d><p>e</span>f</p>");

    assert_eq!(document.text(), "a < b c</ d>ef");
    assert_eq!(only(&document).text(), "ef");
}

#[test]
fn unterminated_markup_ends_the_document() {
    assert_eq!(parse("a<!-- open").text(), "a");
    assert_eq!(
        parse("a<p title=\"open").descendants()[0].attribute("title"),
        Some("open")
    );
    assert_eq!(parse("<textarea>open").text(), "open");
}

#[test]
fn repeated_attributes_keep_the_first_value() {
    let document = parse("<input name=a name=b value = 'v' / checked>");

    let input = only(&document);
    assert_eq!(input.attribute("name"), Some("a"));
    assert_eq!(input.attribute("value"), Some("v"));
    assert!(input.has("checked"));
}

#[test]
fn decodes_numeric_and_named_references_and_keeps_unknown_ones() {
    assert_eq!(
        decode("&lt;&#65;&#x42;&#X43;&nbsp;&rsquo;&unknown;&#0;&amp &"),
        "<ABC\u{a0}\u{2019}&unknown;&#0;&amp &"
    );
    assert!(matches!(decode("plain"), Cow::Borrowed("plain")));
}

#[test]
fn descendants_are_in_document_order() {
    let document = parse("<a><b><c></c></b><d></d></a><e></e>");

    let names: Vec<_> = document
        .descendants()
        .into_iter()
        .map(|element| element.name.as_str())
        .collect();
    assert_eq!(names, ["a", "b", "c", "d", "e"]);
}
