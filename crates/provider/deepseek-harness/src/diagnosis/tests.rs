use super::*;

#[test]
fn version_is_read_from_the_last_line() {
    let version = Version::parse("npm notice\n0.3.0-rc.5\n").unwrap();
    assert_eq!(version.text, "0.3.0-rc.5");
    assert_eq!(version.release, (0, 3));
    for output in [
        "",
        "\n",
        "dsh",
        "v0.3.0",
        "0",
        "0.3.0 beta",
        &"1.2".repeat(30),
    ] {
        assert_eq!(Version::parse(output), None, "{output}");
    }
}

#[test]
fn explanation_depends_on_the_supported_range() {
    let explained = |text| explain(Version::parse(text).as_ref(), "/bin/dsh", "web");
    let named =
        |text| format!("Ait could not read the models of DeepSeek Harness {text} (/bin/dsh). ");
    assert_eq!(
        explained("0.5.0-alpha.1"),
        named("0.5.0-alpha.1")
            + "It is newer than this Ait supports (0.2 to 0.4): update Ait, or install a \
               supported release."
    );
    assert_eq!(
        explained("0.1.7"),
        named("0.1.7")
            + "It is older than this Ait supports (0.2 to 0.4): update DeepSeek Harness."
    );
    for supported in ["0.2.0", "0.4.0-alpha.1"] {
        assert_eq!(
            explained(supported),
            named(supported) + "Run it with --profile web in a terminal to see its own error."
        );
    }
    assert!(explained("not a version").contains("did not report its version"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_host_that_exits_is_explained_by_its_version() {
    use crate::launcher::tests::file;
    use provider_core::ports::agent_session::AgentClient;

    let root = tempfile::tempdir().unwrap();
    let program = root.path().join("dsh");
    file(
        &program,
        "#!/bin/sh\n[ \"$1\" = --version ] || exit 1\necho 0.5.0-alpha.1\n",
        true,
    );
    let client = DeepSeekHarnessClient::new(program.clone());

    assert!(
        client
            .discover(root.path().to_str().unwrap())
            .await
            .is_err()
    );
    let message = client.discovery_failure().await.unwrap();

    assert!(message.contains("DeepSeek Harness 0.5.0-alpha.1"));
    assert!(message.contains(program.to_str().unwrap()));
}

#[cfg(unix)]
#[tokio::test]
async fn unavailable_programs_are_named_without_private_arguments() {
    use provider_core::ports::agent_session::AgentClient;

    let client = DeepSeekHarnessClient::new("/missing/dsh".into());
    assert_eq!(
        client.diagnostic().await.unwrap(),
        "DeepSeek Harness executable is unavailable: /missing/dsh \
         (AIT_SERVER_DEEPSEEK_HARNESS_BIN)"
    );
    let client =
        client.with_launch_command(|_| Some(vec!["/missing/npx".into(), "--token=private".into()]));
    let message = client.diagnostic().await.unwrap();
    assert!(message.contains("/missing/npx"));
    assert!(!message.contains("private"));
}

#[test]
fn an_unpacked_app_is_named_by_a_command_that_runs_it() {
    let root = tempfile::tempdir().unwrap();
    let contents = root.path().join("DeepSeek Harness.app/Contents");
    let (program, entrypoint) = crate::launcher::tests::bundle(&contents, true);
    let client = crate::launcher::tests::resolve(&[], &[contents], None);
    assert_eq!(
        client.program().unwrap(),
        format!(
            "ELECTRON_RUN_AS_NODE=1 \"{}\" \"{}\"",
            program.display(),
            entrypoint.display()
        )
    );
}
