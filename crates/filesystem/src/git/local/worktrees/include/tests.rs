use super::*;

fn patterns(text: &str) -> Patterns {
    Patterns::parse(text).expect("patterns select something")
}

#[test]
fn bare_names_match_at_any_depth_and_paths_from_the_root() {
    let patterns = patterns("# local secrets\n.env\n/config/local.toml\n\n");

    assert!(patterns.includes(".env", false));
    assert!(patterns.includes("apps/web/.env", false));
    assert!(patterns.includes("config/local.toml", false));
    assert!(!patterns.includes("apps/config/local.toml", false));
    assert!(!patterns.includes(".env.example", false));
}

#[test]
fn later_negation_wins_but_cannot_reinclude_below_a_selected_directory() {
    let patterns = patterns(".env*\n!.env.example\nsecrets/\n!secrets/public.txt\n");

    assert!(patterns.includes(".env.local", false));
    assert!(!patterns.includes(".env.example", false));
    assert!(patterns.includes("secrets/public.txt", false));
}

#[test]
fn directory_rules_match_only_directories() {
    let patterns = patterns("cache/\n");

    assert!(patterns.includes("cache", true));
    assert!(!patterns.includes("cache", false));
    assert!(patterns.includes("cache/data.bin", false));
}

#[test]
fn double_star_spans_directories() {
    let patterns = patterns("**/fixtures/*.key\nlogs/**/today.log\n");

    assert!(patterns.includes("fixtures/a.key", false));
    assert!(patterns.includes("a/b/fixtures/a.key", false));
    assert!(patterns.includes("logs/today.log", false));
    assert!(patterns.includes("logs/x/y/today.log", false));
    assert!(!patterns.includes("a/fixtures/b/a.key", false));
}

#[test]
fn globs_support_classes_and_escapes() {
    let patterns = patterns("file[0-9].txt\nnot[!a]\n\\#literal\n\\!bang\nstar\\*\n");

    assert!(patterns.includes("file7.txt", false));
    assert!(!patterns.includes("filex.txt", false));
    assert!(patterns.includes("notb", false));
    assert!(!patterns.includes("nota", false));
    assert!(patterns.includes("#literal", false));
    assert!(patterns.includes("!bang", false));
    assert!(patterns.includes("star*", false));
    assert!(!patterns.includes("starry", false));
}

#[test]
fn trailing_spaces_are_trimmed_unless_escaped() {
    let patterns = patterns("plain  \nspaced\\ \r\n");

    assert!(patterns.includes("plain", false));
    assert!(patterns.includes("spaced ", false));
}

#[test]
fn only_negations_or_comments_select_nothing() {
    assert!(Patterns::parse("# nothing\n!.env\n\n").is_none());
}

#[test]
fn ignored_directories_are_searched_only_when_a_path_rule_enters_them() {
    let rules = patterns(".env\nnode_modules/.cache/token\n");

    assert!(rules.may_select_inside("node_modules"));
    assert!(rules.may_select_inside("node_modules/.cache"));
    assert!(!rules.may_select_inside("node_modules/react"));
    assert!(!rules.may_select_inside("build"));
    assert!(patterns("**/generated.key\n").may_select_inside("build"));
    assert!(!patterns("!x/y\n.env\n").may_select_inside("x"));
}
