//! Capability groups reference each other only through `ports` and `protocol`, and the
//! Workspace runtime cache reaches them only above their `local` adapters.

use async_trait as _;
use std::path::{Path, PathBuf};

// Cargo passes the complete package dependency set to this integration test.
use base64 as _;
use bytes as _;
use chrono as _;
use criterion as _;
use domain as _;
use filesystem as _;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use git_layerfs as _;
use http as _;
use http_body_util as _;
#[cfg(unix)]
use libc as _;
use memchr as _;
use model as _;
#[cfg(target_os = "macos")]
use notify as _;
use octocrab as _;
use persistence as _;
use secrecy as _;
use serde as _;
use serde_json as _;
use sha2 as _;
use tempfile as _;
use thiserror as _;
use tokio as _;
use tokio_util as _;
use tower as _;
use tracing as _;
use two_face as _;
use uuid as _;

const GROUPS: [&str; 3] = ["files", "forge", "git"];
const SHARED_LAYERS: [&str; 2] = ["ports", "protocol"];
/// Top-level modules that compose ports but receive concrete adapters from the composition root.
const PORT_ONLY_MODULES: [&str; 1] = ["workspace_runtime"];

/// Return every boundary violation in `source`, owned by the module path `relative`.
fn violations(relative: &Path, source: &str) -> Vec<String> {
    let owner = relative
        .components()
        .next()
        .and_then(|component| component.as_os_str().to_str())
        .map_or("", |name| name.trim_end_matches(".rs"));
    let test_code = relative
        .components()
        .any(|component| component.as_os_str() == "tests")
        || relative.file_name().is_some_and(|name| name == "tests.rs");
    let mut found = Vec::new();
    for (target, layers) in references(source) {
        if owner == "support" && target != "support" {
            found.push(format!("{}: support -> {target}", relative.display()));
        }
        if PORT_ONLY_MODULES.contains(&owner) && GROUPS.contains(&target) && !test_code {
            for layer in layers.iter().filter(|layer| *layer == "local") {
                found.push(format!(
                    "{}: {owner} -> {target}::{layer}",
                    relative.display()
                ));
            }
        }
        if !GROUPS.contains(&owner) || !GROUPS.contains(&target) || owner == target || test_code {
            continue;
        }
        for layer in layers {
            if !SHARED_LAYERS.contains(&layer.as_str()) {
                found.push(format!(
                    "{}: {owner} -> {target}::{layer}",
                    relative.display()
                ));
            }
        }
    }
    found
}

/// Collect `crate::<module>` references with the layers selected below each one.
fn references(source: &str) -> Vec<(&str, Vec<String>)> {
    let mut found = Vec::new();
    for (index, _) in source.match_indices("crate::") {
        let rest = &source[index + "crate::".len()..];
        let module_end = rest
            .find(|character: char| !(character.is_ascii_lowercase() || character == '_'))
            .unwrap_or(rest.len());
        let module = &rest[..module_end];
        let after = &rest[module_end..];
        let layers = if let Some(selected) = after.strip_prefix("::{") {
            let end = selected.find('}').unwrap_or(selected.len());
            selected[..end]
                .split(',')
                .filter_map(|item| item.trim().split("::").next())
                .filter(|layer| !layer.is_empty())
                .map(str::to_owned)
                .collect()
        } else if let Some(path) = after.strip_prefix("::") {
            let end = path
                .find(|character: char| !(character.is_ascii_lowercase() || character == '_'))
                .unwrap_or(path.len());
            vec![path[..end].to_owned()]
        } else {
            Vec::new()
        };
        found.push((module, layers));
    }
    found
}

fn sources(directory: &Path, pending: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(directory).expect("readable source directory") {
        let path = entry.expect("readable source entry").path();
        if path.is_dir() {
            sources(&path, pending);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            pending.push(path);
        }
    }
}

#[test]
fn production_groups_use_only_shared_ports_and_protocols_of_other_groups() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    sources(&root, &mut files);
    let found: Vec<_> = files
        .iter()
        .flat_map(|path| {
            let source = std::fs::read_to_string(path).expect("readable source");
            violations(path.strip_prefix(&root).expect("source below src"), &source)
        })
        .collect();
    assert!(found.is_empty(), "module boundary violations: {found:#?}");
    for group in GROUPS {
        assert!(
            root.join(group).is_dir(),
            "missing capability group {group}"
        );
    }
}

#[test]
fn guard_rejects_concrete_cross_group_layers_and_support_dependencies() {
    let worktrees = Path::new("git/local/worktrees.rs");
    assert!(
        violations(
            worktrees,
            "use crate::forge::ports::X;\nuse crate::files::protocol::files::Y;"
        )
        .is_empty()
    );
    assert_eq!(
        violations(worktrees, "use crate::forge::local::forge::LocalForge;"),
        ["git/local/worktrees.rs: git -> forge::local"]
    );
    assert_eq!(
        violations(
            Path::new("files/rpc/files.rs"),
            "use crate::git::{ports::checkout::A, service::checkout::B};"
        ),
        ["files/rpc/files.rs: files -> git::service"]
    );
    for layer in ["service", "rpc", "connection", "local"] {
        let source = format!("crate::files::{layer}::files::Files");
        assert_eq!(
            violations(Path::new("forge/service/forge.rs"), &source),
            [format!("forge/service/forge.rs: forge -> files::{layer}")]
        );
    }
    assert!(violations(worktrees, "crate::git::local::checkout::X").is_empty());
    assert!(
        violations(
            Path::new("git/local/worktrees/tests.rs"),
            "crate::forge::local::forge::LocalForge::new()"
        )
        .is_empty()
    );
    for module in ["dispatch", "installation"] {
        assert!(
            violations(
                Path::new(&format!("{module}.rs")),
                "crate::git::local::checkout::LocalCheckout"
            )
            .is_empty()
        );
    }
    let runtime = Path::new("workspace_runtime/status.rs");
    assert!(
        violations(
            runtime,
            "use crate::git::{ports::summary::X, service::git_fetch::Y};\nuse crate::forge::service::F;"
        )
        .is_empty()
    );
    assert_eq!(
        violations(
            runtime,
            "use crate::git::local::checkout::LocalCheckout;\nuse crate::forge::{local::forge::L, ports::P};"
        ),
        [
            "workspace_runtime/status.rs: workspace_runtime -> git::local",
            "workspace_runtime/status.rs: workspace_runtime -> forge::local"
        ]
    );
    assert!(
        violations(
            Path::new("workspace_runtime/tests.rs"),
            "crate::git::local::checkout::LocalCheckout::new(root)"
        )
        .is_empty()
    );
    assert_eq!(
        violations(
            Path::new("support/budget.rs"),
            "crate::files::ports::X; crate::dispatch::State; crate::support::error::E"
        ),
        [
            "support/budget.rs: support -> files",
            "support/budget.rs: support -> dispatch"
        ]
    );
}
