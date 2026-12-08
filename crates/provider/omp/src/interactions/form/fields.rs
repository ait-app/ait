//! The answerable fields of an OMP `ask` form, read as OMP 19's `html-form/parse.ts` reads
//! them: radios and checkboxes group by name, a `select` defaults to its first enabled option,
//! hidden inputs and buttons are not fields, and a radio or checkbox group of two or more
//! options takes a typed "Other" answer unless an option is already labelled "Other".
//!
//! A field's question is its label, else the last text before it in its section, else its
//! fieldset legend, else its only option's label, else its name. A top-level fieldset starts a
//! section, as in OMP; other text, including text before the section, becomes the description.

use std::collections::{HashMap, HashSet};

use super::html::{self, Element, Node};

/// Elements whose content is not shown.
const SKIPPED: [&str; 11] = [
    "button", "head", "iframe", "link", "meta", "noscript", "script", "style", "svg", "template",
    "title",
];
/// Elements that start and end a text block.
const BLOCKS: [&str; 22] = [
    "address",
    "article",
    "aside",
    "blockquote",
    "caption",
    "dd",
    "details",
    "div",
    "dl",
    "dt",
    "figcaption",
    "figure",
    "footer",
    "header",
    "li",
    "main",
    "nav",
    "p",
    "section",
    "table",
    "td",
    "th",
];
/// Elements whose text is a heading block.
const HEADINGS: [&str; 8] = ["h1", "h2", "h3", "h4", "h5", "h6", "legend", "summary"];
const CONTROLS: [&str; 3] = ["input", "select", "textarea"];
/// Input types that carry no answer.
const BUTTONS: [&str; 6] = ["button", "file", "hidden", "image", "reset", "submit"];

/// One named field of the form.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Field {
    pub(super) name: String,
    pub(super) question: String,
    /// Text around the field, one block per entry.
    pub(super) description: Vec<String>,
    pub(super) required: bool,
    pub(super) kind: Kind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Kind {
    Choice(Choices),
    Text(Text),
}

/// A radio or checkbox group, or a `select`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Choices {
    pub(super) options: Vec<Choice>,
    /// Checkboxes or `select multiple`.
    pub(super) multi: bool,
    pub(super) select: bool,
    /// Whether a typed answer is accepted beside the options.
    pub(super) other: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Choice {
    pub(super) value: String,
    pub(super) label: String,
    /// Preselected by `checked` or `selected`.
    pub(super) checked: bool,
    pub(super) disabled: bool,
}

/// A text input or textarea.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Text {
    pub(super) multiline: bool,
    /// The prefilled value OMP submits when the field is left alone.
    pub(super) value: String,
    pub(super) placeholder: String,
}

impl Choices {
    /// Whether OMP expects an array: several checkboxes, or a multiple select with options.
    pub(super) fn array(&self) -> bool {
        self.multi && self.options.len() > 1
    }

    /// The value OMP submits for an untouched single choice: the first preselected enabled
    /// option, or a `select`'s first enabled option.
    pub(super) fn default_value(&self) -> Option<&str> {
        let enabled = || self.options.iter().filter(|choice| !choice.disabled);
        enabled()
            .find(|choice| choice.checked)
            .or_else(|| enabled().next().filter(|_| self.select && !self.multi))
            .map(|choice| choice.value.as_str())
    }
}

/// Read the fields of the first `<form>` in `html`, or of the whole document without one.
///
/// # Returns
///
/// Named fields in document order; unnamed controls cannot be answered and are skipped.
pub(super) fn read(html: &str) -> Vec<Field> {
    let document = html::parse(html);
    let descendants = document.descendants();
    let root = descendants
        .iter()
        .copied()
        .find(|element| element.name == "form")
        .unwrap_or(&document);
    let mut reader = Reader::new(root);
    reader.children(root);
    reader.finish()
}

/// Capitalised field name with `_` and `-` runs as spaces.
pub(super) fn humanize(name: &str) -> String {
    let words = name
        .split(['_', '-'])
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut characters = words.chars();
    characters.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(characters).collect()
    })
}

struct Reader<'a> {
    /// Labels naming a control through `for`, by control id.
    labels: HashMap<&'a str, &'a Element>,
    fields: Vec<Field>,
    /// Radio and checkbox groups by checkbox-ness and name, as field indexes.
    groups: HashMap<(bool, &'a str), usize>,
    /// Text since the last block boundary.
    inline: String,
    /// Text blocks since the last field in the current section.
    blocks: Vec<String>,
    /// Text since the last field that is from an earlier section: description only.
    carried: Vec<String>,
    /// Legend of the open top-level fieldset, and whether a field showed it yet.
    legend: Option<(String, bool)>,
    fieldsets: usize,
}

impl<'a> Reader<'a> {
    fn new(root: &'a Element) -> Self {
        let descendants = root.descendants();
        let ids: HashSet<&str> = descendants
            .iter()
            .filter(|element| CONTROLS.contains(&element.name.as_str()))
            .filter_map(|element| element.attribute("id"))
            .collect();
        let mut labels = HashMap::new();
        for label in descendants.iter().filter(|element| element.name == "label") {
            if let Some(id) = label.attribute("for").filter(|id| ids.contains(id)) {
                labels.entry(id).or_insert(*label);
            }
        }
        Self {
            labels,
            fields: Vec::new(),
            groups: HashMap::new(),
            inline: String::new(),
            blocks: Vec::new(),
            carried: Vec::new(),
            legend: None,
            fieldsets: 0,
        }
    }

    fn children(&mut self, element: &'a Element) {
        for node in &element.children {
            match node {
                Node::Text(text) => collapse_into(&mut self.inline, text),
                Node::Element(child) => self.element(child),
            }
        }
    }

    fn element(&mut self, element: &'a Element) {
        let name = element.name.as_str();
        match name {
            _ if SKIPPED.contains(&name) => {}
            "br" => self.inline.push('\n'),
            "hr" | "img" => self.flush(),
            "input" | "select" | "textarea" => self.control(element, None),
            "label" => self.label(element),
            "fieldset" => self.fieldset(element),
            "ul" | "ol" => self.list(element, name == "ol"),
            "pre" => {
                self.flush();
                let text = element.text();
                self.block(
                    text.strip_prefix('\n')
                        .unwrap_or(&text)
                        .trim_end()
                        .to_owned(),
                );
            }
            _ if HEADINGS.contains(&name) || BLOCKS.contains(&name) => {
                self.flush();
                self.children(element);
                self.flush();
            }
            _ => self.children(element),
        }
    }

    /// End the current text block.
    fn flush(&mut self) {
        let text = tidy(&std::mem::take(&mut self.inline));
        self.block(text);
    }

    fn block(&mut self, text: String) {
        if !text.is_empty() {
            self.blocks.push(text);
        }
    }

    /// A label names the controls inside it; one that names a control by `for` is that
    /// control's label and shows no text of its own.
    fn label(&mut self, label: &'a Element) {
        if label
            .attribute("for")
            .and_then(|id| self.labels.get(id))
            .is_some_and(|named| std::ptr::eq(*named, label))
        {
            return;
        }
        let controls: Vec<&Element> = label
            .descendants()
            .into_iter()
            .filter(|element| CONTROLS.contains(&element.name.as_str()))
            .collect();
        if controls.is_empty() {
            self.children(label);
            return;
        }
        self.flush();
        let text = inline_text(label);
        for control in controls {
            self.control(control, Some(text.clone()));
        }
    }

    fn fieldset(&mut self, fieldset: &'a Element) {
        self.flush();
        let legend = fieldset.elements().find(|element| element.name == "legend");
        if self.fieldsets == 0 {
            self.close_section();
            self.legend = legend
                .map(inline_text)
                .filter(|text| !text.is_empty())
                .map(|text| (text, false));
        } else if let Some(legend) = legend {
            self.element(legend);
        }
        self.fieldsets += 1;
        for node in &fieldset.children {
            match node {
                Node::Element(child)
                    if legend.is_some_and(|legend| std::ptr::eq(legend, child)) => {}
                Node::Element(child) => self.element(child),
                Node::Text(text) => collapse_into(&mut self.inline, text),
            }
        }
        self.flush();
        self.fieldsets -= 1;
        if self.fieldsets == 0 {
            self.close_section();
        }
    }

    /// Keep the section's unused text, and a legend no field showed, as description only.
    fn close_section(&mut self) {
        self.carried.append(&mut self.blocks);
        if let Some((legend, false)) = self.legend.take() {
            self.carried.push(legend);
        }
    }

    fn list(&mut self, list: &'a Element, ordered: bool) {
        self.flush();
        if list
            .descendants()
            .iter()
            .any(|element| CONTROLS.contains(&element.name.as_str()))
        {
            self.children(list);
            self.flush();
            return;
        }
        let items = list
            .elements()
            .filter(|element| element.name == "li")
            .map(inline_text)
            .filter(|text| !text.is_empty());
        for (index, item) in items.enumerate() {
            let marker = if ordered {
                format!("{}.", index + 1)
            } else {
                "-".to_owned()
            };
            self.blocks.push(format!("{marker} {item}"));
        }
    }

    fn control(&mut self, control: &'a Element, label: Option<String>) {
        self.flush();
        let Some(name) = control.attribute("name").filter(|name| !name.is_empty()) else {
            return;
        };
        let label = label
            .filter(|label| !label.is_empty())
            .or_else(|| self.named_label(control));
        let required = control.has("required");
        let text = |multiline, value: String| {
            Kind::Text(Text {
                multiline,
                value,
                placeholder: control
                    .attribute("placeholder")
                    .unwrap_or_default()
                    .to_owned(),
            })
        };
        match control.name.as_str() {
            "select" => self.add(name, label, required, Kind::Choice(select(control))),
            "textarea" => {
                let value = control.text();
                let value = value
                    .strip_prefix("\r\n")
                    .or_else(|| value.strip_prefix('\n'))
                    .unwrap_or(&value)
                    .to_owned();
                self.add(name, label, required, text(true, value));
            }
            _ => {
                let kind = control
                    .attribute("type")
                    .unwrap_or("text")
                    .to_ascii_lowercase();
                match kind.as_str() {
                    _ if BUTTONS.contains(&kind.as_str()) => {}
                    "radio" | "checkbox" => {
                        self.option(control, name, kind == "checkbox", label, required);
                    }
                    _ => {
                        let value = control.attribute("value").unwrap_or_default().to_owned();
                        self.add(name, label, required, text(false, value));
                    }
                }
            }
        }
    }

    /// The text of a control's `for` label, `aria-label` or `title`.
    fn named_label(&self, control: &Element) -> Option<String> {
        control
            .attribute("id")
            .and_then(|id| self.labels.get(id))
            .map(|label| inline_text(label))
            .or_else(|| {
                control
                    .attribute("aria-label")
                    .or_else(|| control.attribute("title"))
                    .map(|text| {
                        let mut collapsed = String::new();
                        collapse_into(&mut collapsed, text);
                        tidy(&collapsed)
                    })
            })
            .filter(|text| !text.is_empty())
    }

    /// Add a radio or checkbox to its group, starting the group at its first option.
    fn option(
        &mut self,
        control: &Element,
        name: &'a str,
        checkbox: bool,
        label: Option<String>,
        required: bool,
    ) {
        let value = control.attribute("value");
        let choice = Choice {
            label: label.unwrap_or_else(|| value.unwrap_or(name).to_owned()),
            value: value.unwrap_or("on").to_owned(),
            checked: control.has("checked"),
            disabled: control.has("disabled"),
        };
        if let Some(&index) = self.groups.get(&(checkbox, name)) {
            let field = &mut self.fields[index];
            field.description.append(&mut self.carried);
            field.description.append(&mut self.blocks);
            field.required |= required;
            if let Kind::Choice(choices) = &mut field.kind {
                choices.options.push(choice);
            }
            return;
        }
        let choices = Choices {
            options: vec![choice],
            multi: checkbox,
            select: false,
            other: false,
        };
        self.add(name, None, required, Kind::Choice(choices));
        self.groups.insert((checkbox, name), self.fields.len() - 1);
    }

    /// Add a field, taking its question and description from the text read since the last one.
    fn add(&mut self, name: &str, label: Option<String>, required: bool, kind: Kind) {
        let mut description = std::mem::take(&mut self.carried);
        let mut blocks = std::mem::take(&mut self.blocks);
        let mut question = label.or_else(|| blocks.pop());
        if let Some((legend, shown)) = &mut self.legend {
            if question.is_none() {
                question = Some(legend.clone());
                *shown = true;
            } else if !*shown {
                description.push(legend.clone());
                *shown = true;
            }
        }
        description.append(&mut blocks);
        self.fields.push(Field {
            name: name.to_owned(),
            question: question.unwrap_or_default(),
            description,
            required,
            kind,
        });
    }

    fn finish(mut self) -> Vec<Field> {
        self.flush();
        self.close_section();
        if let Some(last) = self.fields.last_mut() {
            last.description.append(&mut self.carried);
        }
        for field in &mut self.fields {
            if let Kind::Choice(choices) = &mut field.kind {
                choices.other = !choices.select
                    && choices.options.len() > 1
                    && !choices
                        .options
                        .iter()
                        .any(|choice| starts_with_other(&choice.label));
            }
            if field.question.is_empty() {
                field.question = match &field.kind {
                    Kind::Choice(choices) if choices.options.len() == 1 => {
                        choices.options[0].label.clone()
                    }
                    Kind::Choice(_) | Kind::Text(_) => humanize(&field.name),
                };
            }
        }
        self.fields
    }
}

/// A `select`'s options: label from its text, value from `value` or the label.
fn select(control: &Element) -> Choices {
    let options = control
        .descendants()
        .into_iter()
        .filter(|element| element.name == "option")
        .map(|option| {
            let label = inline_text(option);
            Choice {
                value: option
                    .attribute("value")
                    .map_or_else(|| label.clone(), str::to_owned),
                label,
                checked: option.has("selected"),
                disabled: option.has("disabled"),
            }
        })
        .collect();
    Choices {
        options,
        multi: control.has("multiple"),
        select: true,
        other: false,
    }
}

/// Whether an option label starts with the word "other", case-insensitively.
fn starts_with_other(label: &str) -> bool {
    let label = label.trim_start();
    label
        .get(..5)
        .is_some_and(|word| word.eq_ignore_ascii_case("other"))
        && !label[5..]
            .starts_with(|character: char| character.is_alphanumeric() || character == '_')
}

/// The shown text of an element without its controls: images by their `alt`, blocks
/// separated by spaces.
fn inline_text(element: &Element) -> String {
    let mut text = String::new();
    append_inline(element, &mut text);
    tidy(&text)
}

fn append_inline(element: &Element, text: &mut String) {
    for node in &element.children {
        match node {
            Node::Text(data) => collapse_into(text, data),
            Node::Element(child) => match child.name.as_str() {
                name if SKIPPED.contains(&name) || CONTROLS.contains(&name) => {}
                "br" => text.push('\n'),
                "img" => collapse_into(text, child.attribute("alt").unwrap_or_default()),
                name => {
                    let block = BLOCKS.contains(&name) || HEADINGS.contains(&name);
                    if block {
                        collapse_into(text, " ");
                    }
                    append_inline(child, text);
                    if block {
                        collapse_into(text, " ");
                    }
                }
            },
        }
    }
}

/// Append `text` with every whitespace run as one space.
fn collapse_into(buffer: &mut String, text: &str) {
    for character in text.chars() {
        if !character.is_whitespace() {
            buffer.push(character);
        } else if !buffer.is_empty() && !buffer.ends_with([' ', '\n']) {
            buffer.push(' ');
        }
    }
}

/// Trim every line and the whole text.
fn tidy(text: &str) -> String {
    if !text.contains('\n') {
        return text.trim().to_owned();
    }
    text.split('\n')
        .map(str::trim)
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_owned()
}

#[cfg(test)]
mod tests;
