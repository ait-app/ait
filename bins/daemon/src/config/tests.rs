use super::*;

fn load(cli: Cli, env: impl Fn(&str) -> Option<OsString>) -> anyhow::Result<Config> {
    Config::load(
        cli,
        env,
        |token| {
            anyhow::ensure!(token.len() >= 32, "invalid test credential");
            Ok(())
        },
        |origin| {
            anyhow::ensure!(
                ["http://localhost:", "http://127.0.0.1:", "http://[::1]:"]
                    .iter()
                    .any(|prefix| origin.starts_with(prefix)),
                "invalid test origin"
            );
            Ok(())
        },
    )
}

const TOKEN: &str = "offline-config-test-token-longer-than-32";

#[test]
fn central_native_notifications_are_an_explicit_validated_migration_setting() {
    assert!(
        !load(Cli::parse_from(["server"]), environment)
            .unwrap()
            .hub_notifications
    );
    for (value, expected) in [("true", true), ("1", true), ("false", false), ("0", false)] {
        let config = load(Cli::parse_from(["server"]), |name| {
            if name == "AIT_SERVER_HUB_NOTIFICATIONS" {
                Some(value.into())
            } else {
                environment(name)
            }
        })
        .unwrap();
        assert_eq!(config.hub_notifications, expected);
    }
    assert!(parse_hub_notifications(Some(std::ffi::OsStr::new("invalid"))).is_err());
}

fn environment(name: &str) -> Option<OsString> {
    match name {
        "AIT_SERVER_TOKEN" => Some(TOKEN.into()),
        "HOME" => Some("/unused-home-for-config-test".into()),
        _ => None,
    }
}

#[test]
fn relative_data_directory_resolves_against_the_launch_directory() {
    let cli = Cli::parse_from(["server", "--data-dir", "relative/state"]);
    assert_eq!(
        data_directory(&cli, environment).unwrap(),
        std::env::current_dir().unwrap().join("relative/state")
    );
}

#[test]
fn blank_data_directory_variable_falls_back_to_the_default_under_home() {
    for blank in ["", " ", "\t\n"] {
        let cli = Cli::parse_from(["server"]);
        let directory = data_directory(&cli, |name| match name {
            "AIT_SERVER_DATA_DIR" => Some(blank.into()),
            _ => environment(name),
        });
        assert_eq!(
            directory.unwrap(),
            PathBuf::from("/unused-home-for-config-test/.ait"),
            "{blank:?}"
        );
    }
}

#[test]
fn blank_home_is_unavailable_instead_of_the_launch_directory() {
    for blank in ["", "  "] {
        let cli = Cli::parse_from(["server"]);
        let home = |name: &str| (name == "HOME").then(|| blank.into());
        assert!(data_directory(&cli, home).is_err(), "{blank:?}");
        let explicit = |name: &str| match name {
            "AIT_SERVER_DATA_DIR" => Some("/explicit-data".into()),
            _ => home(name),
        };
        assert_eq!(
            data_directory(&cli, explicit).unwrap(),
            PathBuf::from("/explicit-data")
        );
    }
}

#[test]
fn defaults_are_isolated_and_secrets_are_redacted() {
    let config = load(Cli::parse_from(["server"]), environment).unwrap();
    assert_eq!(
        config.data_dir,
        PathBuf::from("/unused-home-for-config-test/.ait")
    );
    assert_eq!(
        config.listen,
        "127.0.0.1:7316".parse::<SocketAddr>().unwrap()
    );
    assert!(config.web_origins.is_empty());
    assert!(config.mcp_socket.is_none());
    assert!(!format!("{config:?}").contains(TOKEN));
    assert!(load(Cli::parse_from(["server"]), |_| None).is_err());
}

#[test]
fn browser_origins_are_opt_in_validated_and_cli_overrides_file() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(
        directory.path().join("config.toml"),
        "web_origins = ['http://localhost:8081']",
    )
    .unwrap();
    let args = ["server", "--data-dir", directory.path().to_str().unwrap()];
    assert_eq!(
        load(Cli::parse_from(args), environment)
            .unwrap()
            .web_origins,
        ["http://localhost:8081"]
    );
    let cli = Cli::parse_from(args.into_iter().chain([
        "--web-origin",
        "http://127.0.0.1:8082",
        "--web-origin",
        "http://[::1]:8082",
    ]));
    assert_eq!(
        load(cli, environment).unwrap().web_origins,
        ["http://127.0.0.1:8082", "http://[::1]:8082"]
    );
    let cli = Cli::parse_from(args.into_iter().chain(["--web-origin", "http://evil.test"]));
    assert!(load(cli, environment).is_err());
}

#[test]
fn cli_overrides_environment_which_overrides_file() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(
        directory.path().join("config.toml"),
        "listen = '127.0.0.1:7001'\nlog_level = 'warn'\n",
    )
    .unwrap();
    let args = ["server", "--data-dir", directory.path().to_str().unwrap()];
    let file = load(Cli::parse_from(args), environment).unwrap();
    assert_eq!(file.listen.port(), 7001);
    assert_eq!(file.log_level, tracing::level_filters::LevelFilter::WARN);
    let env = |name: &str| match name {
        "AIT_SERVER_LISTEN" => Some("127.0.0.1:7002".into()),
        "AIT_SERVER_LOG_LEVEL" => Some("debug".into()),
        "AIT_SERVER_DATA_DIR" => Some(directory.path().as_os_str().to_owned()),
        _ => environment(name),
    };
    let config = load(Cli::parse_from(["server"]), env).unwrap();
    assert_eq!(config.listen.port(), 7002);
    assert_eq!(config.log_level, tracing::level_filters::LevelFilter::DEBUG);
    let args = [
        "server",
        "--data-dir",
        directory.path().to_str().unwrap(),
        "--listen",
        "[::1]:0",
        "--log-level",
        "error",
    ];
    let cli = load(Cli::parse_from(args), env).unwrap();
    assert_eq!(cli.listen, "[::1]:0".parse::<SocketAddr>().unwrap());
    assert_eq!(cli.log_level, tracing::level_filters::LevelFilter::ERROR);
}

#[test]
fn invalid_configuration_fails_without_creating_state() {
    let directory = tempfile::tempdir().unwrap();
    let missing = directory.path().join("not-created");
    for args in [
        vec!["server", "--config", missing.to_str().unwrap()],
        vec!["server", "--log-level", "invalid"],
    ] {
        assert!(load(Cli::parse_from(args), environment).is_err());
    }
    assert!(Cli::try_parse_from(["server", "--data-dir", ""]).is_err());
    assert!(!missing.exists());
    for contents in [
        "bad toml",
        "token = 'never-supported'",
        "listen = '127.0.0.1:65536'",
    ] {
        std::fs::write(directory.path().join("config.toml"), contents).unwrap();
        assert!(
            load(
                Cli::parse_from(["server", "--data-dir", directory.path().to_str().unwrap()]),
                environment
            )
            .is_err()
        );
    }
    std::fs::write(
        directory.path().join("config.toml"),
        format!("token = '{TOKEN}'"),
    )
    .unwrap();
    let error = load(
        Cli::parse_from(["server", "--data-dir", directory.path().to_str().unwrap()]),
        environment,
    )
    .unwrap_err();
    assert!(!format!("{error:#}").contains(TOKEN));
    assert!(
        load(Cli::parse_from(["server"]), |name| {
            if name == "AIT_SERVER_TOKEN" {
                Some("short".into())
            } else {
                environment(name)
            }
        })
        .is_err()
    );
    assert!(
        load(Cli::parse_from(["server"]), |name| {
            if name == "HOME" {
                None
            } else {
                environment(name)
            }
        })
        .is_err()
    );
    assert!(
        load(Cli::parse_from(["server"]), |name| {
            if name == "AIT_SERVER_LISTEN" {
                Some("invalid".into())
            } else {
                environment(name)
            }
        })
        .is_err()
    );
}

#[test]
fn supports_explicit_network_listeners_without_changing_loopback_default() {
    for listen in ["0.0.0.0:7316", "[::]:0", "192.168.1.2:7316"] {
        let config = load(Cli::parse_from(["server", "--listen", listen]), environment).unwrap();
        assert_eq!(config.listen, listen.parse::<SocketAddr>().unwrap());
    }
}

#[test]
fn host_validation_runs_before_file_io_and_uses_the_resolved_origins() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("config.toml");
    std::fs::write(&path, "invalid toml").unwrap();
    let args = ["daemon", "--config", path.to_str().unwrap()];
    let error = Config::load(
        Cli::parse_from(args),
        environment,
        |token| {
            assert_eq!(token, TOKEN);
            anyhow::bail!("host rejected credential")
        },
        |_| panic!("origin validation must not run after a rejected credential"),
    )
    .unwrap_err();
    assert_eq!(error.to_string(), "host rejected credential");

    std::fs::write(&path, "web_origins = ['http://localhost:8081']").unwrap();
    let origins = std::cell::RefCell::new(Vec::new());
    let config = Config::load(
        Cli::parse_from(
            args.into_iter()
                .chain(["--web-origin", "http://127.0.0.1:8082"]),
        ),
        environment,
        |_| Ok(()),
        |origin| {
            origins.borrow_mut().push(origin.to_owned());
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(*origins.borrow(), config.web_origins);
    assert_eq!(config.web_origins, ["http://127.0.0.1:8082"]);
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn publication_is_default_and_headless_flag_is_removed() {
    assert!(Cli::try_parse_from(["daemon", "run", "--headless"]).is_err());
    let configuration = load(
        Cli::parse_from(["daemon", "run", "--listen", "127.0.0.1:0"]),
        environment,
    )
    .unwrap();
    assert_eq!(configuration.listen.port(), 0);
    let root = tempfile::tempdir().unwrap();
    std::fs::write(
        root.path().join("config.toml"),
        "center = 'https://elsewhere.test/api'",
    )
    .unwrap();
    assert!(
        load(
            Cli::parse_from(["daemon", "run", "--data-dir", root.path().to_str().unwrap()]),
            environment
        )
        .is_err()
    );
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn startup_restores_local_token_and_environment_override_does_not_replace_it() {
    use secrecy::ExposeSecret;
    let directory = tempfile::tempdir().unwrap();
    let args = [
        "daemon",
        "--data-dir",
        directory.path().to_str().unwrap(),
        "run",
    ];
    let generated = load(Cli::parse_from(args), |_| None).unwrap();
    let restored = load(Cli::parse_from(args), |_| None).unwrap();
    assert_eq!(
        generated.token.expose_secret(),
        restored.token.expose_secret()
    );
    let overridden = load(Cli::parse_from(args), environment).unwrap();
    assert_eq!(overridden.token.expose_secret(), TOKEN);
    assert_eq!(
        load(Cli::parse_from(args), |_| None)
            .unwrap()
            .token
            .expose_secret(),
        generated.token.expose_secret()
    );
    assert!(
        load(Cli::parse_from(args), |name| (name == "AIT_SERVER_TOKEN")
            .then(|| "".into()))
        .is_err()
    );
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn invalid_startup_configuration_does_not_create_credentials() {
    let directory = tempfile::tempdir().unwrap();
    let data = directory.path().join("missing");
    let args = ["daemon", "--data-dir", data.to_str().unwrap(), "run"];
    for extra in [
        ["--log-level", "invalid-level"],
        ["--config", "/missing/ait-config.toml"],
        ["--web-origin", "invalid-origin"],
    ] {
        assert!(load(Cli::parse_from(args.into_iter().chain(extra)), |_| None).is_err());
        assert!(!data.exists());
    }
    assert!(
        load(Cli::parse_from(args), |name| (name == "AIT_SERVER_LISTEN")
            .then(|| "invalid".into()))
        .is_err()
    );
    assert!(!data.exists());
    std::fs::create_dir(&data).unwrap();
    std::fs::write(data.join("config.toml"), "not valid toml").unwrap();
    assert!(load(Cli::parse_from(args), |_| None).is_err());
    assert!(!data.join("local-api.token").exists());
}

#[test]
fn omp_acp_is_not_a_daemon_subcommand() {
    assert!(Cli::try_parse_from(["daemon", "omp-acp"]).is_err());
}

#[cfg(unix)]
#[test]
fn mcp_socket_cli_overrides_environment_and_file() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(
        directory.path().join("config.toml"),
        "mcp_socket = '/tmp/file.sock'",
    )
    .unwrap();
    let args = ["daemon", "--data-dir", directory.path().to_str().unwrap()];
    assert_eq!(
        load(Cli::parse_from(args), environment).unwrap().mcp_socket,
        Some(PathBuf::from("/tmp/file.sock"))
    );
    let env = |name: &str| {
        if name == "AIT_SERVER_MCP_SOCKET" {
            Some("/tmp/env.sock".into())
        } else {
            environment(name)
        }
    };
    assert_eq!(
        load(Cli::parse_from(args), env).unwrap().mcp_socket,
        Some(PathBuf::from("/tmp/env.sock"))
    );
    assert_eq!(
        load(
            Cli::parse_from(args.into_iter().chain(["--mcp-socket", "/tmp/cli.sock"])),
            env
        )
        .unwrap()
        .mcp_socket,
        Some(PathBuf::from("/tmp/cli.sock"))
    );
}

#[test]
fn mcp_socket_invalid_paths_are_rejected_before_creating_credentials() {
    let directory = tempfile::tempdir().unwrap();
    let data = directory.path().join("missing");
    let args = ["daemon", "--data-dir", data.to_str().unwrap()];
    for path in ["", "relative.sock", "/"] {
        if let Ok(cli) = Cli::try_parse_from(args.into_iter().chain(["--mcp-socket", path])) {
            assert!(load(cli, |_| None).is_err());
        }
        assert!(!data.exists());
        assert!(
            load(Cli::parse_from(args), |name| (name
                == "AIT_SERVER_MCP_SOCKET")
                .then(|| path.into()))
            .is_err()
        );
        assert!(!data.exists());
    }
    #[cfg(not(unix))]
    assert!(
        load(
            Cli::parse_from(args.into_iter().chain(["--mcp-socket", "/tmp/mcp.sock"])),
            |_| None
        )
        .is_err()
    );
}

#[test]
fn startup_guard_runs_before_local_credentials_are_created() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("absent");
    let reserved = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = reserved.local_addr().unwrap().to_string();
    let cli = Cli::parse_from([
        "daemon",
        "--data-dir",
        directory.to_str().unwrap(),
        "--listen",
        &address,
    ]);
    let result = Config::load_guarded(
        cli,
        |_| None,
        |_| Ok(()),
        |_| Ok(()),
        crate::host::Startup::bind,
    );
    assert!(result.is_err());
    assert!(!directory.exists());

    let instance = crate::instance::InstanceLease::acquire(&directory).unwrap();
    let cli = Cli::parse_from([
        "daemon",
        "--data-dir",
        directory.to_str().unwrap(),
        "--listen",
        "127.0.0.1:0",
    ]);
    let result = Config::load_guarded(
        cli,
        |_| None,
        |_| Ok(()),
        |_| Ok(()),
        crate::host::Startup::bind,
    );
    assert!(result.is_err());
    assert!(!directory.join("local-api.token").exists());
    drop(instance);
}
