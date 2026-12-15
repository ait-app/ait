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
        #[cfg(windows)]
        "C:\\private",
        #[cfg(windows)]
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
fn skips_unreadable_children_but_rejects_an_unreadable_start() -> Result<()> {
    use std::os::unix::fs::PermissionsExt as _;

    struct RestorePermissions<'a> {
        directory: &'a Path,
        original: fs::Permissions,
    }

    impl Drop for RestorePermissions<'_> {
        fn drop(&mut self) {
            let _ = fs::set_permissions(self.directory, self.original.clone());
        }
    }

    let root = tempfile::tempdir()?;
    let private = tempfile::tempdir()?;
    let workspace = Workspace::open(root.path(), private.path())?;
    let blocked = root.path().join("pgdata");
    fs::create_dir(&blocked)?;
    fs::write(root.path().join("main.rs"), "needle")?;
    // Restore access before TempDir cleanup, including on a skipped test or panic.
    let restore = RestorePermissions {
        directory: &blocked,
        original: fs::metadata(&blocked)?.permissions(),
    };
    fs::set_permissions(&blocked, fs::Permissions::from_mode(0o000))?;
    if fs::read_dir(&blocked).is_ok() {
        // Root and processes with DAC override can still open a mode-000 directory.
        return Ok(());
    }
    let cancel = CancellationToken::new();
    let find = |path| {
        let args = json!({"pattern":"*.rs","path":path});
        workspace.execute("find", args.as_object().expect("args"), &cancel)
    };
    assert!(find("pgdata").is_err());
    assert_eq!(
        find(".")?,
        json!({"path":".","matches":["main.rs"],"truncated":true})
    );
    assert_eq!(
        workspace.search("needle", &cancel)?,
        json!({
            "matches":[{"path":"main.rs","line":1,"text":"needle"}],"truncated":true
        })
    );
    drop(restore);
    root.close()?;
    Ok(())
}

#[cfg(unix)]
#[test]
fn unix_names_round_trip_through_browse_search_and_read() -> Result<()> {
    let root = tempfile::tempdir()?;
    let private = tempfile::tempdir()?;
    let workspace = Workspace::open(root.path(), private.path())?;
    let names = ["a:b.snap", "trailing.", "trailing ", r"back\slash"];
    for name in names {
        fs::write(root.path().join(name), "found")?;
        assert_eq!(workspace.read(Path::new(name))?, "found");
    }
    let cancel = CancellationToken::new();
    let args = json!({"pattern":"*"});
    let args = args.as_object().expect("args");
    let listed = workspace.execute("ls", args, &cancel)?;
    let found = workspace.execute("find", args, &cancel)?;
    let search = workspace.search("found", &cancel)?;
    let entries = listed["entries"].as_array().expect("entries");
    let matches = search["matches"].as_array().expect("matches");
    assert_eq!(listed["entries"], found["matches"]);
    for name in names {
        assert!(entries.contains(&json!(name)));
        assert!(matches.iter().any(|row| row["path"] == name));
    }
    Ok(())
}

// Some Unix filesystems (including APFS) reject invalid UTF-8 on creation.
#[cfg(target_os = "linux")]
#[test]
fn traversal_skips_invalid_utf8_without_aliasing_a_real_filename() -> Result<()> {
    use std::os::unix::ffi::OsStrExt as _;

    let root = tempfile::tempdir()?;
    let private = tempfile::tempdir()?;
    let workspace = Workspace::open(root.path(), private.path())?;
    let valid = "bad-\u{fffd}.txt";
    fs::write(root.path().join(valid), "found valid")?;
    let invalid = std::ffi::OsStr::from_bytes(b"bad-\xff.txt");
    fs::write(root.path().join(invalid), "found invalid")?;
    let cancel = CancellationToken::new();
    let args = json!({"pattern":"*.txt"});
    let args = args.as_object().expect("args");
    assert_eq!(
        workspace.execute("ls", args, &cancel)?["entries"],
        json!([valid])
    );
    assert_eq!(
        workspace.execute("find", args, &cancel)?["matches"],
        json!([valid])
    );
    assert_eq!(
        workspace.search("found", &cancel)?["matches"],
        json!([{"path":valid,"line":1,"text":"found valid"}])
    );
    assert_eq!(workspace.read(Path::new(valid))?, "found valid");
    assert!(workspace.read(Path::new(invalid)).is_err());
    Ok(())
}

#[cfg(unix)]
#[test]
fn new_files_follow_the_host_umask_and_edits_preserve_permissions() -> Result<()> {
    use std::os::unix::fs::PermissionsExt as _;

    let root = tempfile::tempdir()?;
    let private = tempfile::tempdir()?;
    let workspace = Workspace::open(root.path(), private.path())?;
    let path = Path::new("index.html");
    let file = root.path().join(path);
    let reference = root.path().join("reference");
    fs::write(&reference, "control")?;
    workspace.write(path, "first", None)?;
    assert_eq!(
        fs::metadata(&file)?.permissions().mode(),
        fs::metadata(reference)?.permissions().mode()
    );
    fs::set_permissions(&file, fs::Permissions::from_mode(0o750))?;
    workspace.write(path, "second", Some(&digest("first")))?;
    assert_eq!(fs::metadata(&file)?.permissions().mode() & 0o777, 0o750);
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

#[test]
fn pages_preserve_unicode_and_crlf_and_hash_the_whole_file() -> Result<()> {
    let root = tempfile::tempdir()?;
    let private = tempfile::tempdir()?;
    let workspace = Workspace::open(root.path(), private.path())?;
    let contents = format!("first\r\n{}\r\nlast", "文".repeat(12_000));
    fs::write(root.path().join("large"), &contents)?;
    let page = |args: Value| workspace.page(Path::new("large"), args.as_object().expect("args"));
    let first = page(json!({}))?;
    assert_eq!(first["text"], "first\r\n");
    assert_eq!(first["nextOffset"], 2);
    let second = page(json!({"offset":first["nextOffset"], "limit":1}))?;
    assert_eq!(second["nextOffset"], 2);
    assert_eq!(second["nextColumn"], 10_923);
    let third = page(json!({"offset":2, "column":second["nextColumn"], "limit":1}))?;
    assert_eq!(third["nextOffset"], 3);
    let last = page(json!({"offset":third["nextOffset"]}))?;
    assert_eq!(last["truncated"], false);
    assert!(last.get("nextOffset").is_none());
    let mut combined = String::new();
    for chunk in [first, second, third, last] {
        let text = chunk["text"].as_str().expect("text");
        assert!(text.len() <= MAX_TEXT);
        assert_eq!(chunk["revision"], digest(&contents));
        combined.push_str(text);
    }
    assert_eq!(combined, contents);
    for args in [
        json!({"offset":0}),
        json!({"limit":0}),
        json!({"offset":4}),
        json!({"column":0}),
        json!({"column":99}),
        json!({"limit":1.5}),
    ] {
        assert!(page(args).is_err());
    }
    fs::write(root.path().join("large"), "")?;
    assert_eq!(page(json!({}))?["text"], "");
    fs::write(root.path().join("large"), b"file\0content")?;
    assert!(page(json!({})).is_err());
    fs::File::create(root.path().join("large"))?.set_len(files::MAX_FILE as u64 + 1)?;
    assert!(page(json!({})).is_err());
    Ok(())
}

#[test]
fn partial_edits_require_an_exact_unique_match_and_a_current_revision() -> Result<()> {
    let root = tempfile::tempdir()?;
    let private = tempfile::tempdir()?;
    let workspace = Workspace::open(root.path(), private.path())?;
    let before = "aaa\r\nabc\r\n文文文\r\nabc";
    let file = root.path().join("file");
    fs::write(&file, before)?;
    let edit = |mut args: Value| {
        args["expectedRevision"] = json!(digest(before));
        args["path"] = json!("file");
        workspace.execute(
            "edit_file",
            args.as_object().expect("args"),
            &CancellationToken::new(),
        )
    };
    for invalid in [
        json!({"oldText":"", "newText":"replace"}),
        json!({"oldText":"aa", "newText":"replace"}),
        json!({"oldText":"文文", "newText":"replace"}),
        json!({"oldText":"abc", "newText":"replace"}),
        json!({"oldText":"missing", "newText":"replace"}),
        json!({"oldText":"aaa", "newText":"aaa"}),
        json!({"oldText":"aaa", "newText":"replace", "text":"whole"}),
        json!({"oldText":"aaa"}),
        json!({"newText":"extra"}),
        json!({"oldText":"aaa", "newText":"x".repeat(MAX_TEXT+1)}),
    ] {
        assert!(edit(invalid).is_err());
        assert_eq!(fs::read_to_string(&file)?, before);
    }
    let deletion = edit(json!({"oldText":"文文文\r\n", "newText":""}))?;
    assert_eq!(deletion["revision"], digest("aaa\r\nabc\r\nabc"));
    assert!(edit(json!({"oldText":"aaa", "newText":"after"})).is_err());
    assert_eq!(fs::read_to_string(&file)?, "aaa\r\nabc\r\nabc");
    assert_eq!(fs::read_dir(root.path())?.count(), 1);
    Ok(())
}

#[test]
fn large_files_support_search_but_not_accidental_whole_file_replacement() -> Result<()> {
    let root = tempfile::tempdir()?;
    let private = tempfile::tempdir()?;
    let workspace = Workspace::open(root.path(), private.path())?;
    let contents = format!("{}\nneedle", "x".repeat(MAX_TEXT + 1));
    fs::write(root.path().join("large"), &contents)?;
    let result = workspace.search("needle", &CancellationToken::new())?;
    assert_eq!(result["matches"][0]["line"], 2);
    assert!(
        workspace
            .write(Path::new("large"), "short", Some(&digest(&contents)))
            .is_err()
    );
    assert_eq!(fs::read_to_string(root.path().join("large"))?, contents);
    Ok(())
}

#[test]
fn project_guidance_is_bounded_and_never_follows_links() -> Result<()> {
    let root = tempfile::tempdir()?;
    let private = tempfile::tempdir()?;
    let workspace = Workspace::open(root.path(), private.path())?;
    let file = root.path().join("AGENTS.md");
    assert!(workspace.guidance(1024).is_none());
    fs::write(&file, " \n\t")?;
    assert!(workspace.guidance(1024).is_none());
    fs::write(&file, [0xff, 0xfe])?;
    assert!(workspace.guidance(1024).is_none());
    fs::write(&file, "项目".repeat(MAX_TEXT))?;
    let text = workspace.guidance(1024).expect("bounded guidance");
    assert!(text.starts_with("项目") && text.contains("truncated") && text.len() < 512);
    #[cfg(unix)]
    {
        fs::remove_file(&file)?;
        let external = private.path().join("private");
        fs::write(&external, "Do not include")?;
        std::os::unix::fs::symlink(external, &file)?;
        assert!(workspace.guidance(1024).is_none());
    }
    Ok(())
}
