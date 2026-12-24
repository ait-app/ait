//! Removing one server without the comments written above it.
//!
//! `toml_edit` keeps the comments preceding a table with that table, although they usually
//! describe the file or a commented-out block, so they are handed to whatever follows.

use toml_edit::{DocumentMut, Item, Table};

use super::SERVERS;

/// Delete the server `name`, keeping the comments that precede it.
pub(super) fn remove(document: &mut DocumentMut, name: &str) {
    let Some(servers) = document.get(SERVERS).and_then(Item::as_table_like) else {
        return;
    };
    let Some(item) = servers.get(name) else {
        return;
    };
    let header = first_header(item);
    let (comments, position, next_key) = if let Some((position, comments)) = header {
        (comments, Some(position), None)
    } else {
        let comments = servers
            .key(name)
            .and_then(|key| key.leaf_decor().prefix())
            .and_then(|prefix| prefix.as_str())
            .unwrap_or_default()
            .to_owned();
        let next_key = servers
            .iter()
            .skip_while(|(key, _)| *key != name)
            .skip(1)
            .find(|(_, item)| item.is_value())
            .map(|(key, _)| key.to_owned());
        let position = document
            .get(SERVERS)
            .and_then(Item::as_table)
            .and_then(Table::position);
        (comments, position, next_key)
    };
    if let Some(servers) = document.get_mut(SERVERS).and_then(Item::as_table_like_mut) {
        servers.remove(name);
    }
    if !comments.contains('#') {
        return;
    }
    if let Some(mut key) = next_key.as_deref().and_then(|next| {
        document
            .get_mut(SERVERS)
            .and_then(Item::as_table_like_mut)?
            .key_mut(next)
    }) {
        let decor = key.leaf_decor_mut();
        let joined = join(&comments, decor.prefix().and_then(|prefix| prefix.as_str()));
        decor.set_prefix(joined);
        return;
    }
    let following = position.and_then(|position| {
        let mut following: Option<isize> = None;
        each_header(document.as_table_mut(), &mut |table| {
            if let Some(other) = table.position().filter(|other| *other > position) {
                following = Some(following.map_or(other, |best| best.min(other)));
            }
        });
        following
    });
    if let Some(following) = following {
        each_header(document.as_table_mut(), &mut |table| {
            if table.position() == Some(following) {
                let decor = table.decor_mut();
                let joined = join(&comments, decor.prefix().and_then(|prefix| prefix.as_str()));
                decor.set_prefix(joined);
            }
        });
    } else {
        let joined = join(&comments, document.trailing().as_str());
        document.set_trailing(joined);
    }
}

/// `comments` followed by `rest`, without doubling the blank line between them.
fn join(comments: &str, rest: Option<&str>) -> String {
    let rest = rest.unwrap_or_default();
    let rest = if comments.ends_with("\n\n") {
        rest.strip_prefix('\n').unwrap_or(rest)
    } else {
        rest
    };
    format!("{comments}{rest}")
}

/// The position and preceding text of the first `[header]` that declares `item`.
fn first_header(item: &Item) -> Option<(isize, String)> {
    let table = item.as_table()?;
    if !table.is_implicit() && !table.is_dotted() {
        let prefix = table.decor().prefix().and_then(|prefix| prefix.as_str());
        return Some((table.position()?, prefix.unwrap_or_default().to_owned()));
    }
    table
        .iter()
        .filter_map(|(_, child)| first_header(child))
        .min_by_key(|(position, _)| *position)
}

/// Visit every table written with its own header.
fn each_header(table: &mut Table, visit: &mut dyn FnMut(&mut Table)) {
    for (_, item) in table.iter_mut() {
        match item {
            Item::Table(child) => {
                if !child.is_implicit() && !child.is_dotted() {
                    visit(child);
                }
                each_header(child, visit);
            }
            Item::ArrayOfTables(array) => {
                for child in array.iter_mut() {
                    visit(child);
                    each_header(child, visit);
                }
            }
            Item::None | Item::Value(_) => {}
        }
    }
}
