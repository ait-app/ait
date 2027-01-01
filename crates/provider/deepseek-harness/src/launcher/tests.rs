use super::search::Search;
use super::*;
use provider_core::ports::agent_session::AgentClient;

/// A client fixed to `installation`.
fn client(installation: Installation) -> DeepSeekHarnessClient {
    let mut client = DeepSeekHarnessClient::new(installation.program);
    client.desktop = installation.desktop;
    client
}

/// The client that a search of only these locations settles on, or the unavailable default.
pub(crate) fn resolve(
    paths: &[PathBuf],
    bundles: &[PathBuf],
    npm_cache: Option<&Path>,
) -> DeepSeekHarnessClient {
    let search = Search {
        paths: paths.into(),
        bundles: bundles.into(),
        ..Search::default()
    };
    if let Some(cache) = npm_cache {
        search
            .npm
            .set(npm_config::Configuration {
                prefix: cache.join("no-prefix"),
                cache: cache.into(),
            })
            .unwrap();
    }
    search
        .find()
        .map_or_else(|| DeepSeekHarnessClient::new("dsh".into()), client)
}

#[tokio::test]
async fn launch_command_replaces_the_entire_bundle_and_reset_restores_it() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("Contents");
    let (program, entrypoint) = bundle(&root, true);
    let command = Arc::new(std::sync::Mutex::new(Some(vec![
        "npx".to_owned(),
        "@deepseek-ai/dsh".to_owned(),
    ])));
    let settings = command.clone();
    let client = client(desktop(&root).unwrap()).with_launch_command(move |id| {
        assert_eq!(id, "deepseek-harness");
        settings.lock().unwrap().clone()
    });
    assert!(client.supports_launch_command());
    let mut npx = client.command().await.unwrap();
    npx.args(["--profile", "web"]);
    assert_eq!(npx.as_std().get_program(), "npx");
    assert_eq!(
        npx.as_std().get_args().collect::<Vec<_>>(),
        ["@deepseek-ai/dsh", "--profile", "web"]
    );
    assert!(
        npx.as_std()
            .get_envs()
            .all(|(key, _)| key != "ELECTRON_RUN_AS_NODE")
    );

    *command.lock().unwrap() = Some(vec!["dsh".to_owned()]);
    let direct = client.command().await.unwrap();
    assert_eq!(direct.as_std().get_program(), "dsh");
    assert_eq!(direct.as_std().get_args().count(), 0);
    *command.lock().unwrap() = Some(vec![temp.path().join("missing").display().to_string()]);
    assert!(!client.is_available().await.unwrap());
    *command.lock().unwrap() = None;
    assert!(client.command().await.is_err());
    assert!(client.is_available().await.is_err());
    *command.lock().unwrap() = Some(Vec::new());
    assert!(client.is_available().await.unwrap());
    let default = client.command().await.unwrap();
    assert_eq!(default.as_std().get_program(), program);
    assert_eq!(
        default.as_std().get_args().next(),
        Some(entrypoint.as_os_str())
    );
}

/// Create `path` with `contents`, marking it executable when `runnable` is true.
/// Panics if the temporary fixture cannot be written.
pub(crate) fn file(path: &Path, contents: &str, runnable: bool) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, contents).unwrap();
    #[cfg(unix)]
    if runnable {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let _ = runnable;
}

/// Build a desktop fixture at `root`, using a macOS layout when `mac` is true.
/// Returns the runtime and CLI paths; panics if the temporary fixture cannot be written.
pub(crate) fn bundle(root: &Path, mac: bool) -> (PathBuf, PathBuf) {
    let resources = root.join(if mac { "Resources" } else { "resources" });
    file(
        &resources.join("app/package.json"),
        r#"{"name":"@deepseek-ai/dsh-desktop"}"#,
        false,
    );
    let entrypoint = resources.join("app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js");
    file(&entrypoint, "// bundled CLI", false);
    let program = if mac {
        root.join("MacOS/DeepSeek Harness")
    } else {
        resources.join("runtime/primary-runtime/dependencies/node/bin/node")
    };
    file(&program, "#!/bin/sh\nexit 0\n", true);
    (program, entrypoint)
}

#[tokio::test]
async fn desktop_runtime_is_available_without_a_path_cli() {
    let temp = tempfile::tempdir().unwrap();
    let (program, entrypoint) = bundle(temp.path(), false);
    let client = resolve(&[], &[temp.path().into()], None);
    assert_eq!(client.program, program);
    assert!(client.is_available().await.unwrap());
    let mut command = client.command().await.unwrap();
    command.arg("--version");
    assert_eq!(
        command.as_std().get_args().collect::<Vec<_>>(),
        vec![entrypoint.as_os_str(), std::ffi::OsStr::new("--version")]
    );
    std::fs::remove_file(entrypoint).unwrap();
    assert!(!client.is_available().await.unwrap());
}

#[tokio::test]
async fn path_cli_precedes_desktop_and_explicit_programs_remain_unchanged() {
    let temp = tempfile::tempdir().unwrap();
    bundle(temp.path(), false);
    let bin = temp.path().join("bin");
    let cli = bin.join(if cfg!(windows) { "dsh.exe" } else { "dsh" });
    file(&cli, "#!/bin/sh\nexit 0\n", true);
    let client = resolve(&[bin], &[temp.path().into()], None);
    assert_eq!(client.program, cli);
    assert!(client.desktop.is_none());
    let explicit = DeepSeekHarnessClient::new("custom-dsh".into());
    assert_eq!(
        explicit.command().await.unwrap().as_std().get_program(),
        "custom-dsh"
    );
    assert_eq!(
        explicit
            .command()
            .await
            .unwrap()
            .as_std()
            .get_args()
            .count(),
        0
    );
}

#[cfg(unix)]
#[tokio::test]
async fn npm_global_symlink_is_available_and_precedes_desktop() {
    let temp = tempfile::tempdir().unwrap();
    bundle(temp.path(), false);
    let prefix = temp.path().join("npm prefix");
    let bin = prefix.join("bin");
    let entrypoint = prefix.join("lib/node_modules/@deepseek-ai/dsh/lib/bin.js");
    file(
        &entrypoint,
        "#!/bin/sh\n[ \"$#\" -eq 1 ] && [ \"$1\" = --version ] || exit 1\nprintf 'npm-cli-fixture\\n'\n",
        true,
    );
    std::fs::create_dir_all(&bin).unwrap();
    let cli = bin.join("dsh");
    std::os::unix::fs::symlink("../lib/node_modules/@deepseek-ai/dsh/lib/bin.js", &cli).unwrap();
    let client = resolve(&[bin], &[temp.path().into()], None);

    assert_eq!(client.program, cli);
    assert!(client.desktop.is_none());
    assert!(client.is_available().await.unwrap());
    let output = client
        .command()
        .await
        .unwrap()
        .arg("--version")
        .output()
        .await
        .unwrap();
    assert!(output.status.success());
    assert_eq!(output.stdout, b"npm-cli-fixture\n");

    std::fs::remove_file(entrypoint).unwrap();
    assert!(!client.is_available().await.unwrap());
    assert!(
        resolve(&[prefix.join("bin")], &[temp.path().into()], None)
            .desktop
            .is_some()
    );
}

#[test]
fn incomplete_or_unrelated_desktop_bundles_are_skipped() {
    let temp = tempfile::tempdir().unwrap();
    assert!(desktop(temp.path()).is_none());
    let (node, _) = bundle(temp.path(), false);
    std::fs::remove_file(node).unwrap();
    assert!(desktop(temp.path()).is_none());
    bundle(temp.path(), false);
    file(
        &temp.path().join("resources/app/package.json"),
        r#"{"name":"other-app"}"#,
        false,
    );
    assert!(desktop(temp.path()).is_none());
    assert_eq!(
        resolve(&[], &[temp.path().into()], None).program,
        Path::new("dsh")
    );
}

#[tokio::test]
async fn mac_bundle_uses_electron_as_node_and_preserves_paths_with_spaces() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("DeepSeek Harness.app/Contents");
    let (program, entrypoint) = bundle(&root, true);
    let search = Search {
        applications: vec![temp.path().into()],
        ..Search::default()
    };
    let client = client(search.find().unwrap());
    assert_eq!(client.program, program);
    let command = client.command().await.unwrap();
    assert_eq!(
        command.as_std().get_args().next(),
        Some(entrypoint.as_os_str())
    );
    assert!(
        command
            .as_std()
            .get_envs()
            .any(|(key, value)| key == "ELECTRON_RUN_AS_NODE"
                && value == Some(std::ffi::OsStr::new("1")))
    );
    file(
        &root.join("MacOS/another-binary"),
        "#!/bin/sh\nexit 0\n",
        true,
    );
    assert!(desktop(&root).is_none());
}

#[tokio::test]
#[ignore = "requires an installed DSH CLI or desktop bundle; does not open a session"]
async fn installed_launcher_runs_native_cli_without_a_wrapper() {
    let client = DeepSeekHarnessClient::installed();
    assert!(client.is_available().await.unwrap());
    let output = client
        .command()
        .await
        .unwrap()
        .arg("--version")
        .output()
        .await
        .unwrap();
    assert!(output.status.success());
    assert_ne!(output.stdout, [] as [u8; 0]);
}

#[tokio::test]
#[ignore = "requires an installed DSH CLI or desktop bundle; temporary profile, no model request"]
async fn installed_launcher_discovers_models_without_a_session() {
    check_discovery(DeepSeekHarnessClient::installed()).await;
}

#[tokio::test]
#[ignore = "requires dsh and npx; npm may download DSH, temporary profile, no model request"]
async fn installed_launch_commands_discover_models_after_live_changes() {
    use model::storage::daemon_config::DaemonConfigStore;
    use persistence::storage::daemon_config::FileDaemonConfigStore;

    let root = tempfile::tempdir().unwrap();
    let store = FileDaemonConfigStore::with_defaults(root.path().join("config.json"));
    let reader = store.clone();
    let client = DeepSeekHarnessClient::new(root.path().join("missing"))
        .with_launch_command(move |id| reader.provider_launch_command(id).ok());
    for command in ["dsh", "npx @deepseek-ai/dsh"] {
        store
            .patch(&serde_json::json!({
                "providers": {"deepseek-harness": {"launchCommand": command}}
            }))
            .unwrap();
        check_discovery(client.clone()).await;
    }
}

async fn check_discovery(mut client: DeepSeekHarnessClient) {
    let directory = tempfile::tempdir().unwrap();
    client.environment = std::collections::BTreeMap::from([
        ("DSH_HOME".into(), directory.path().to_str().unwrap().into()),
        // Make models visible without a real credential or a model request.
        ("DEEPSEEK_API_KEY".into(), "ait-discovery-fixture".into()),
    ])
    .try_into()
    .unwrap();

    assert!(client.is_available().await.unwrap());
    let details = client
        .discover(directory.path().to_str().unwrap())
        .await
        .unwrap();

    assert_ne!(details.models, [] as [serde_json::Value; 0]);
    assert_ne!(details.modes, [] as [serde_json::Value; 0]);
    assert!(!directory.path().join("sessions").exists());
}
