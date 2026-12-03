//! A tolerant reader for the HTML of an OMP `form` request: elements with lowercase names and
//! attributes, text with entities decoded, comments and doctypes dropped. Like a browser it
//! never fails; unknown end tags are ignored and an open `p`, `li`, `option`, table row or
//! cell closes where the next one starts.

use std::borrow::Cow;

/// Elements without content.
const VOID: [&str; 14] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
];
/// Elements whose content is text up to their end tag; the last two decode entities.
const RAW: [&str; 4] = ["script", "style", "textarea", "title"];
/// Block elements that close an open paragraph.
const BLOCKS: [&str; 27] = [
    "address",
    "article",
    "aside",
    "blockquote",
    "details",
    "div",
    "dl",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "main",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "table",
];

/// One parsed node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Node {
    Element(Element),
    Text(String),
}

/// An element with its attributes and children.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Element {
    pub(super) name: String,
    attributes: Vec<(String, String)>,
    pub(super) children: Vec<Node>,
}

impl Element {
    fn new(name: String, attributes: Vec<(String, String)>) -> Self {
        Self {
            name,
            attributes,
            children: Vec::new(),
        }
    }

    /// The value of attribute `name`, which callers spell in lowercase.
    pub(super) fn attribute(&self, name: &str) -> Option<&str> {
        self.attributes
            .iter()
            .find(|(attribute, _)| attribute == name)
            .map(|(_, value)| value.as_str())
    }

    /// Whether attribute `name` is present, as a boolean attribute such as `checked` is.
    pub(super) fn has(&self, name: &str) -> bool {
        self.attribute(name).is_some()
    }

    /// The child elements.
    pub(super) fn elements(&self) -> impl Iterator<Item = &Self> {
        self.children.iter().filter_map(|node| match node {
            Node::Element(element) => Some(element),
            Node::Text(_) => None,
        })
    }

    /// Every descendant element in document order.
    pub(super) fn descendants(&self) -> Vec<&Self> {
        let mut found = Vec::new();
        let mut stack: Vec<&Self> = self.elements().collect();
        stack.reverse();
        while let Some(element) = stack.pop() {
            found.push(element);
            let start = stack.len();
            stack.extend(element.elements());
            stack[start..].reverse();
        }
        found
    }

    /// Concatenated text of every descendant, as the DOM's `textContent` is.
    pub(super) fn text(&self) -> String {
        let mut text = String::new();
        self.collect_text(&mut text);
        text
    }

    fn collect_text(&self, text: &mut String) {
        for node in &self.children {
            match node {
                Node::Text(data) => text.push_str(data),
                Node::Element(element) => element.collect_text(text),
            }
        }
    }
}

/// Parse `html` into a document element named `#document`.
pub(super) fn parse(html: &str) -> Element {
    let mut tree = Tree {
        stack: vec![Element::new("#document".to_owned(), Vec::new())],
    };
    let mut rest = html;
    while !rest.is_empty() {
        let Some(start) = rest.find('<') else {
            tree.text(&decode(rest));
            break;
        };
        tree.text(&decode(&rest[..start]));
        rest = tree.markup(&rest[start..]);
    }
    tree.finish()
}

/// Open elements, the document first.
struct Tree {
    stack: Vec<Element>,
}

impl Tree {
    /// Read the markup at the start of `rest`, which begins with `<`, and return what follows.
    fn markup<'a>(&mut self, rest: &'a str) -> &'a str {
        if let Some(comment) = rest.strip_prefix("<!--") {
            return comment.find("-->").map_or("", |end| &comment[end + 3..]);
        }
        if rest.starts_with("<!") || rest.starts_with("<?") {
            return after_close(rest);
        }
        if let Some(end_tag) = rest.strip_prefix("</") {
            let (name, _) = name(end_tag);
            if name.is_empty() {
                self.text("</");
                return end_tag;
            }
            self.close(&name);
            return after_close(end_tag);
        }
        let (name, after_name) = name(&rest[1..]);
        if name.is_empty() {
            self.text("<");
            return &rest[1..];
        }
        let (attributes, self_closing, after_tag) = attributes(after_name);
        let void = self_closing || VOID.contains(&name.as_str());
        let raw = RAW.into_iter().find(|raw| *raw == name);
        self.open(Element::new(name, attributes));
        if void {
            self.pop();
            return after_tag;
        }
        let Some(raw) = raw else {
            return after_tag;
        };
        let (content, after_content) = raw_text(after_tag, raw);
        let content = if matches!(raw, "textarea" | "title") {
            decode(content)
        } else {
            Cow::Borrowed(content)
        };
        self.text(&content);
        self.pop();
        after_content
    }

    fn open(&mut self, element: Element) {
        while self.stack.len() > 1 && closes(&self.stack[self.stack.len() - 1].name, &element.name)
        {
            self.pop();
        }
        self.stack.push(element);
    }

    /// Close the innermost open element named `name` and every element inside it.
    fn close(&mut self, name: &str) {
        if let Some(open) = self.stack.iter().rposition(|element| element.name == name)
            && open > 0
        {
            while self.stack.len() > open {
                self.pop();
            }
        }
    }

    fn pop(&mut self) {
        if self.stack.len() > 1
            && let Some(element) = self.stack.pop()
        {
            self.current().children.push(Node::Element(element));
        }
    }

    fn current(&mut self) -> &mut Element {
        let last = self.stack.len() - 1;
        &mut self.stack[last]
    }

    fn text(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let children = &mut self.current().children;
        if let Some(Node::Text(previous)) = children.last_mut() {
            previous.push_str(text);
        } else {
            children.push(Node::Text(text.to_owned()));
        }
    }

    fn finish(mut self) -> Element {
        while self.stack.len() > 1 {
            self.pop();
        }
        self.stack
            .pop()
            .unwrap_or_else(|| Element::new(String::new(), Vec::new()))
    }
}

/// Whether opening `opening` implies the end of the open element `open`.
fn closes(open: &str, opening: &str) -> bool {
    match opening {
        "option" => open == "option",
        "optgroup" => matches!(open, "option" | "optgroup"),
        "li" => open == "li",
        "dt" | "dd" => matches!(open, "dt" | "dd"),
        "tr" => matches!(open, "tr" | "td" | "th"),
        "td" | "th" => matches!(open, "td" | "th"),
        _ => open == "p" && BLOCKS.contains(&opening),
    }
}

/// A lowercase tag name at the start of `text`, and the text after it.
fn name(text: &str) -> (String, &str) {
    if !text.starts_with(|character: char| character.is_ascii_alphabetic()) {
        return (String::new(), text);
    }
    let end = text
        .find(|character: char| !(character.is_ascii_alphanumeric() || "-:_".contains(character)))
        .unwrap_or(text.len());
    (text[..end].to_ascii_lowercase(), &text[end..])
}

/// Attributes up to the end of a start tag, whether it ended with `/>`, and the text after it.
fn attributes(mut text: &str) -> (Vec<(String, String)>, bool, &str) {
    let mut attributes: Vec<(String, String)> = Vec::new();
    loop {
        text = text.trim_start();
        if text.is_empty() {
            return (attributes, false, text);
        }
        if let Some(after) = text.strip_prefix('>') {
            return (attributes, false, after);
        }
        if let Some(after) = text.strip_prefix("/>") {
            return (attributes, true, after);
        }
        let end = text
            .find(|character: char| character.is_whitespace() || "=>/".contains(character))
            .unwrap_or(text.len());
        if end == 0 {
            text = &text[1..];
            continue;
        }
        let name = text[..end].to_ascii_lowercase();
        text = text[end..].trim_start();
        let value = match text.strip_prefix('=') {
            Some(after) => {
                let (value, after_value) = attribute_value(after.trim_start());
                text = after_value;
                decode(value).into_owned()
            }
            None => String::new(),
        };
        if !attributes.iter().any(|(existing, _)| *existing == name) {
            attributes.push((name, value));
        }
    }
}

/// A quoted or unquoted attribute value, and the text after it.
fn attribute_value(text: &str) -> (&str, &str) {
    if let Some(quote) = text
        .chars()
        .next()
        .filter(|quote| matches!(quote, '"' | '\''))
    {
        let inner = &text[1..];
        return inner
            .find(quote)
            .map_or((inner, ""), |end| (&inner[..end], &inner[end + 1..]));
    }
    let end = text
        .find(|character: char| character.is_whitespace() || character == '>')
        .unwrap_or(text.len());
    (&text[..end], &text[end..])
}

/// Text after the next `>`, or nothing.
fn after_close(text: &str) -> &str {
    text.find('>').map_or("", |end| &text[end + 1..])
}

/// The content of a raw-text element up to its end tag, matched case-insensitively, and the
/// text after that tag.
fn raw_text<'a>(text: &'a str, name: &str) -> (&'a str, &'a str) {
    let mut from = 0;
    while let Some(offset) = text[from..].find("</") {
        let start = from + offset;
        let candidate = &text[start + 2..];
        if candidate
            .get(..name.len())
            .is_some_and(|tag| tag.eq_ignore_ascii_case(name))
            && !candidate[name.len()..]
                .starts_with(|character: char| character.is_ascii_alphanumeric())
        {
            return (&text[..start], after_close(candidate));
        }
        from = start + 2;
    }
    (text, "")
}

/// Decode character references: numeric ones and the named ones models write.
pub(super) fn decode(text: &str) -> Cow<'_, str> {
    if !text.contains('&') {
        return Cow::Borrowed(text);
    }
    let mut decoded = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        decoded.push_str(&rest[..start]);
        rest = &rest[start..];
        let reference = rest[1..]
            .find(';')
            .filter(|end| *end <= 32)
            .and_then(|end| character(&rest[1..=end]).map(|character| (character, end + 2)));
        let (character, length) = reference.unwrap_or(('&', 1));
        decoded.push(character);
        rest = &rest[length..];
    }
    decoded.push_str(rest);
    Cow::Owned(decoded)
}

/// The character a reference names, given its text between `&` and `;`.
fn character(reference: &str) -> Option<char> {
    if let Some(number) = reference.strip_prefix('#') {
        let code = match number.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16).ok()?,
            None => number.parse().ok()?,
        };
        return char::from_u32(code).filter(|character| *character != '\0');
    }
    Some(match reference {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => '\u{a0}',
        "ndash" => '\u{2013}',
        "mdash" => '\u{2014}',
        "hellip" => '\u{2026}',
        "lsquo" => '\u{2018}',
        "rsquo" => '\u{2019}',
        "ldquo" => '\u{201c}',
        "rdquo" => '\u{201d}',
        "middot" => '\u{b7}',
        "bull" => '\u{2022}',
        "times" => '\u{d7}',
        "larr" => '\u{2190}',
        "rarr" => '\u{2192}',
        "deg" => '\u{b0}',
        "copy" => '\u{a9}',
        _ => return None,
    })
}

#[cfg(test)]
mod tests;
