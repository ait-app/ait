use super::super::tests::{bundle, file};
use super::*;
use crate::DeepSeekHarnessClient;
use provider_core::ports::agent_session::AgentClient;

/// The launcher DSH ships as `runtime/cli/bin/dsh`, copied unchanged from
/// `apps/desktop/cli/dsh` of dsh-v0.3.0-rc.5.
const LAUNCHER: &str = include_str!("tests/dsh-0.3.0-rc.5");

/// Build the macOS layout of DSH 0.2 and later: an ASAR archive, the public launcher and an
/// executable that prints how it was started. Returns the launcher.
fn archived(contents: &Path) -> PathBuf {
    let resources = contents.join("Resources");
    file(&resources.join("app.asar"), "archive", false);
    file(
        &resources.join("runtime/versions.json"),
        r#"{"schemaVersion":1,"node":"24.18.1","pnpm":"11.7.0"}"#,
        false,
    );
    file(
        &contents.join("Info.plist"),
        "<plist><dict>\n<key>CFBundleShortVersionString</key>\n\t<string>0.3.0-rc.5</string>\n</dict></plist>",
        false,
    );
    let program = "#!/bin/sh\necho \"node=$ELECTRON_RUN_AS_NODE\"\nfor argument in \"$@\"; do echo \"$argument\"; done\n";
    file(&contents.join("MacOS/DeepSeek Harness"), program, true);
    // The launcher reads the platform itself, and these tests also run on Linux.
    file(&contents.join("deepseek-harness"), program, true);
    let launcher = resources.join("runtime/cli/bin/dsh");
    file(&launcher, LAUNCHER, true);
    launcher
}

fn automatic(search: Search) -> DeepSeekHarnessClient {
    let mut client = DeepSeekHarnessClient::new("missing-dsh".into());
    client.search = Some(Arc::new(search));
    client
}

#[tokio::test]
async fn archived_mac_app_runs_through_its_public_launcher() {
    let root = tempfile::tempdir().unwrap();
    let contents = root.path().join("DeepSeek Harness.app/Contents");
    let launcher = archived(&contents);
    let client = automatic(Search {
        applications: vec![root.path().into()],
        ..Search::default()
    });

    assert!(client.is_available().await.unwrap());
    let mut command = client.command().await.unwrap();
    assert_eq!(command.as_std().get_program(), launcher);
    let output = command.args(["--profile", "a b"]).output().await.unwrap();

    assert!(output.status.success());
    let output = String::from_utf8(output.stdout).unwrap();
    assert!(output.starts_with("node=1\n--expose-internals\n"));
    assert!(output.ends_with("\n--profile\na b\n"));
}

#[test]
fn public_launcher_precedes_an_unpacked_cli_only_in_a_mac_app() {
    let root = tempfile::tempdir().unwrap();
    let mac = root.path().join("DeepSeek Harness.app/Contents");
    let (_, module) = bundle(&mac, true);
    assert_eq!(desktop(&mac).unwrap().desktop.unwrap().entrypoint, module);
    let launcher = archived(&mac);
    assert_eq!(desktop(&mac), Some(Installation::cli(launcher)));

    let linux = root.path().join("deepseek-harness-desktop");
    let launcher = linux.join("resources/runtime/cli/bin/dsh");
    file(&launcher, "#!/bin/sh\nexit 1\n", true);
    assert_eq!(desktop(&linux), Some(Installation::cli(launcher)));
    let (node, _) = bundle(&linux, false);
    assert_eq!(desktop(&linux).unwrap().program, node);
}

#[tokio::test]
async fn an_app_update_that_changes_the_layout_is_found_without_a_restart() {
    let root = tempfile::tempdir().unwrap();
    let bin = root.path().join("bin");
    let contents = root.path().join("DeepSeek Harness.app/Contents");
    let (program, _) = bundle(&contents, true);
    let client = automatic(Search {
        paths: vec![bin.clone()],
        applications: vec![root.path().into()],
        ..Search::default()
    });
    let started = async || {
        let command = client.command().await.unwrap();
        PathBuf::from(command.as_std().get_program())
    };
    assert_eq!(started().await, program);

    std::fs::remove_dir_all(&contents).unwrap();
    assert!(!client.is_available().await.unwrap());
    let launcher = archived(&contents);
    client.refresh_discovery_cache("/");
    assert!(client.is_available().await.unwrap());
    assert_eq!(started().await, launcher);

    // A session keeps what it started with; the next launch takes a CLI installed since.
    let session = client.pinned().await.unwrap().into_owned();
    let cli = bin.join("dsh");
    file(&cli, "#!/bin/sh\nexit 0\n", true);
    assert_eq!(started().await, cli);
    assert_eq!(session.program().unwrap(), launcher.to_str().unwrap());
}

#[test]
fn refresh_prefers_an_app_installed_after_an_npx_copy_and_a_miss_expires() {
    let root = tempfile::tempdir().unwrap();
    let copy = root.path().join("_npx/copy/node_modules/@deepseek-ai/dsh");
    let cached = copy.join("bin.js");
    let search = Search {
        applications: vec![root.path().into()],
        ..Search::default()
    };
    search
        .npm
        .set(npm_config::Configuration {
            prefix: root.path().join("no-prefix"),
            cache: root.path().into(),
        })
        .unwrap();
    assert_eq!(search.find(), None);
    file(
        &copy.join("package.json"),
        r#"{"name":"@deepseek-ai/dsh","bin":"bin.js"}"#,
        false,
    );
    file(&cached, "#!/bin/sh\nexit 0\n", true);
    assert_eq!(search.find(), None);
    *search.current.lock().unwrap() =
        Found::Missing(Instant::now().checked_sub(MISS_LIFETIME).unwrap());
    assert_eq!(search.find(), Some(Installation::cli(cached.clone())));

    let launcher = archived(&root.path().join("DeepSeek Harness.app/Contents"));
    assert_eq!(search.find(), Some(Installation::cli(cached)));
    search.refresh();
    assert_eq!(search.find(), Some(Installation::cli(launcher)));
}

#[test]
fn spotlight_output_names_application_contents() {
    assert_eq!(
        spotlight_bundles("/Volumes/Tools/DeepSeek Harness.app\nnot a path\n\n"),
        [PathBuf::from(
            "/Volumes/Tools/DeepSeek Harness.app/Contents"
        )]
    );
}

#[tokio::test]
async fn report_names_each_location_and_what_is_wrong_there() {
    let root = tempfile::tempdir().unwrap();
    let contents = root.path().join("DeepSeek Harness.app/Contents");
    let launcher = archived(&contents);
    std::fs::set_permissions(
        &launcher,
        std::os::unix::fs::PermissionsExt::from_mode(0o644),
    )
    .unwrap();
    std::fs::create_dir_all(root.path().join("Private Notes.app/Contents")).unwrap();
    let bin = root.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    std::os::unix::fs::symlink("gone", bin.join("dsh")).unwrap();
    let client = automatic(Search {
        paths: vec![bin.clone()],
        applications: vec![root.path().into()],
        ..Search::default()
    });

    let report = client.diagnostic().await.unwrap();

    assert_eq!(
        report,
        format!(
            "DeepSeek Harness was not found. Ait looked at:\n\
             - AIT_SERVER_DEEPSEEK_HARNESS_BIN: not set\n\
             - Launch command in the host's provider settings: not set\n\
             - dsh on PATH: {bin}/dsh is a broken link or not executable\n\
             - npm: not on PATH, or it did not answer\n\
             - {root}/DeepSeek Harness.app (0.3.0-rc.5):\n  \
               - runtime/cli/bin/dsh: not executable\n  \
               - app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js: missing",
            bin = bin.display(),
            root = root.path().display(),
        )
    );
}

#[test]
fn report_stays_within_the_catalog_bound() {
    let root = tempfile::tempdir().unwrap();
    for index in 0..REPORTED_BUNDLES {
        let name = format!("DeepSeek Harness {index} {}.app", "\u{6df1}".repeat(70));
        std::fs::create_dir_all(root.path().join(name).join("Contents")).unwrap();
    }
    // A long parent directory makes the listed applications exceed the bound.
    let long = root.path().join("x".repeat(200)).join("y".repeat(200));
    std::fs::create_dir_all(&long).unwrap();
    for entry in root.path().read_dir().unwrap().map(Result::unwrap) {
        if entry.path().extension().is_some() {
            std::fs::rename(entry.path(), long.join(entry.file_name())).unwrap();
        }
    }

    let report = Search {
        applications: vec![long],
        ..Search::default()
    }
    .describe();

    assert!(report.len() <= MAX_REPORT);
    assert!(report.len() > MAX_REPORT - 8);
}
