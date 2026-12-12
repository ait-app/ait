use std::fs;

use super::*;

#[test]
fn protects_private_paths_and_rejects_traversal() -> Result<()> {
    let home = tempfile::tempdir()?;
    let data = home.path().join("state");
    fs::create_dir(&data)?;
    fs::write(data.join("connections.json"), "private")?;
    let workspace = Workspace::open(home.path(), &data)?;
    for name in [
        "../outside",
        "/etc/passwd",
        "state/connections.json",
        "STATE/config",
        "a/../outside",
        ".git/config",
        ".ENV.local",
        "sub/.env",
        "C:\\private",
        "a:b",
    ] {
        assert!(workspace.check(Path::new(name)).is_err(), "{name}");
    }
    assert!(Workspace::open(&data, &data).is_err());
    let managed = data.join("worktrees").join("example");
    fs::create_dir_all(&managed)?;
    let workspace = Workspace::open(&managed, &data)?;
    workspace.write(Path::new("new.txt"), "hello", None)?;
    assert!(
        workspace
            .write(Path::new("new.txt"), "replace", None)
            .is_err()
    );
    assert_eq!(workspace.read(Path::new("new.txt"))?, "hello");
    assert!(
        workspace
            .write(
                Path::new("new.txt"),
                &"x".repeat(MAX_TEXT + 1),
                Some(&digest("hello"))
            )
            .is_err()
    );
    assert_eq!(fs::read_dir(&managed)?.count(), 1);
    Ok(())
}

#[cfg(unix)]
#[test]
fn neither_read_nor_write_through_directory_links() -> Result<()> {
    let root = tempfile::tempdir()?;
    let other = tempfile::tempdir()?;
    fs::write(other.path().join("private"), "old")?;
    std::os::unix::fs::symlink(other.path(), root.path().join("link"))?;
    let workspace = Workspace::open(root.path(), other.path())?;
    assert!(workspace.read(Path::new("link/private")).is_err());
    assert!(
        workspace
            .write(Path::new("link/private"), "new", Some(&digest("old")))
            .is_err()
    );
    assert!(workspace.write(Path::new("link/new"), "new", None).is_err());
    assert_eq!(fs::read_to_string(other.path().join("private"))?, "old");
    assert!(!other.path().join("new").exists());
    Ok(())
}

#[test]
fn browsing_is_sorted_relative_bounded_and_respects_private_paths() -> Result<()> {
    let home = tempfile::tempdir()?;
    let root = home.path();
    let private = root.join("state");
    for dir in ["state", "src/lib", ".git", "node_modules", "target"] {
        fs::create_dir_all(root.join(dir))?;
    }
    for file in [
        "state/private.rs",
        ".git/secret.rs",
        ".env.rs",
        ".gitignore",
        "z.rs",
        "src/b.rs",
        "src/a.rs",
        "src/lib/c.rs",
        "node_modules/d.rs",
        "target/e.rs",
    ] {
        fs::write(root.join(file), "")?;
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&private, root.join("alias"))?;
    let workspace = Workspace::open(root, &private)?;
    let cancel = CancellationToken::new();
    let browse =
        |tool, args: Value| workspace.execute(tool, args.as_object().expect("args"), &cancel);
    assert_eq!(
        browse("ls", json!({}))?,
        json!({
            "path":".", "entries":[".gitignore","node_modules/","src/","target/","z.rs"], "truncated":false
        })
    );
    assert_eq!(
        browse("ls", json!({"path":"./src","limit":2}))?,
        json!({
            "path":"./src", "entries":["a.rs","b.rs"], "truncated":true
        })
    );
    assert_eq!(
        browse("find", json!({"pattern":"*.rs"}))?["matches"],
        json!(["src/a.rs", "src/b.rs", "src/lib/c.rs", "z.rs"])
    );
    assert_eq!(
        browse("find", json!({"pattern":"src/**/*.rs","limit":2}))?,
        json!({"path":".","matches":["src/a.rs","src/b.rs"],"truncated":true})
    );
    assert_eq!(
        browse("find", json!({"path":"src","pattern":"**/c.?s"}))?["matches"],
        json!(["lib/c.rs"])
    );
    assert_eq!(
        browse("find", json!({"pattern":"lib"}))?["matches"],
        json!(["src/lib/"])
    );
    for path in [
        "..", "/tmp", "state", ".git", ".env.rs", "alias", "./../", "",
    ] {
        assert!(browse("ls", json!({"path":path})).is_err());
        assert!(browse("find", json!({"path":path,"pattern":"*"})).is_err());
    }
    for args in [
        json!({}),
        json!({"pattern":"["}),
        json!({"pattern":"../*"}),
        json!({"pattern":"*","limit":0}),
        json!({"pattern":"*","limit":5001}),
    ] {
        assert!(browse("find", args).is_err());
    }
    cancel.cancel();
    assert!(browse("ls", json!({})).is_err());
    Ok(())
}

#[test]
fn directory_results_stop_at_the_byte_budget_even_when_limit_is_higher() -> Result<()> {
    let root = tempfile::tempdir()?;
    let private = tempfile::tempdir()?;
    let workspace = Workspace::open(root.path(), private.path())?;
    let suffix = "x".repeat(96);
    for n in (0..400).rev() {
        fs::write(root.path().join(format!("{n:03}{suffix}")), "")?;
    }
    let result = workspace.execute("ls", &JsonObject::new(), &CancellationToken::new())?;
    assert_eq!(result["truncated"], true);
    let entries = result["entries"].as_array().expect("entries");
    assert_eq!(entries.len(), MAX_TEXT / 100);
    assert_eq!(entries[0], format!("000{suffix}"));
    assert_eq!(entries[entries.len() - 1], format!("326{suffix}"));
    Ok(())
}
