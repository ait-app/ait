//! Resolve CLI installations and desktop-bundled runtimes without opening the desktop UI.
mod npm;
mod npm_config;
pub(super) mod search;

use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio::process::Command;

use super::{DeepSeekHarnessClient, PROVIDER};
use provider_core::ports::agent_session::AgentSessionError;
use provider_native::configuration::executable;

/// File name of the DSH CLI in a PATH directory.
const CLI: &str = if cfg!(windows) { "dsh.exe" } else { "dsh" };
/// DSH's documented terminal command inside its desktop application, shipped since 0.2.0.
const DESKTOP_CLI: &str = "runtime/cli/bin/dsh";
/// The CLI module of desktop packages whose application files are not in an ASAR archive.
const UNPACKED_CLI: &str = "app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js";

type ReadCommand = dyn Fn(&str) -> Option<Vec<String>> + Send + Sync;

#[derive(Clone)]
pub(super) enum Launch {
    Default,
    Live(Arc<ReadCommand>),
    Fixed(Arc<[String]>),
}

impl std::fmt::Debug for Launch {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // A custom command's arguments are private to the host.
        formatter.write_str(match self {
            Self::Default => "Default",
            Self::Live(_) => "Live",
            Self::Fixed(_) => "Fixed",
        })
    }
}

impl Launch {
    pub(super) fn words(&self) -> Result<Cow<'_, [String]>, AgentSessionError> {
        match self {
            Self::Default => Ok(Cow::Borrowed(&[])),
            Self::Live(read) => read(PROVIDER)
                .map(Cow::Owned)
                .ok_or(AgentSessionError::Failed),
            Self::Fixed(words) => Ok(Cow::Borrowed(words)),
        }
    }
}

/// A CLI module inside a desktop application, run by the application's own runtime.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Desktop {
    pub(super) entrypoint: PathBuf,
    electron: bool,
}

/// One DSH installation: a CLI to execute, or a desktop runtime with the CLI module it runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Installation {
    program: PathBuf,
    desktop: Option<Desktop>,
}

impl Installation {
    fn cli(program: PathBuf) -> Self {
        Self {
            program,
            desktop: None,
        }
    }

    fn runnable(&self) -> bool {
        runnable(&self.program, self.desktop.as_ref())
    }
}

fn runnable(program: &Path, desktop: Option<&Desktop>) -> bool {
    executable(program) && desktop.is_none_or(|desktop| desktop.entrypoint.is_file())
}

impl DeepSeekHarnessClient {
    /// Read the Host command before each launch. `read` takes the provider id and returns the
    /// program and literal arguments, an empty list for automatic discovery, or `None` on error.
    /// Returns a client sharing the same settings with its auxiliary generation clone.
    #[must_use]
    pub fn with_launch_command(
        mut self,
        read: impl Fn(&str) -> Option<Vec<String>> + Send + Sync + 'static,
    ) -> Self {
        self.launch = Launch::Live(Arc::new(read));
        self
    }

    /// Settle what this launch runs: the configured command, or the installation found now.
    ///
    /// A Host and its later credential probes, or both passes of a summary, share the returned
    /// client, so they run one DSH even if the setting or the installation changes between them.
    /// When nothing is installed the client keeps its default program, which fails to start.
    pub(super) async fn pinned(&self) -> Result<Cow<'_, Self>, AgentSessionError> {
        if self.search.is_none() && !matches!(self.launch, Launch::Live(_)) {
            return Ok(Cow::Borrowed(self));
        }
        let words = self.launch.words()?;
        let mut client = self.clone();
        client.search = None;
        if words.is_empty()
            && let Some(search) = &self.search
            && let Some(found) = search.installation().await
        {
            client.program = found.program;
            client.desktop = found.desktop;
        }
        client.launch = Launch::Fixed(words.into());
        Ok(Cow::Owned(client))
    }

    /// Prefer the installed CLI, then a desktop application, then an existing npx installation.
    /// Nothing is searched here: each launch looks again, so installing, upgrading or moving
    /// DSH takes effect without restarting the daemon.
    #[must_use]
    pub fn installed() -> Self {
        let mut client = Self::new("dsh".into());
        client.search = Some(Arc::new(search::Search::host()));
        client
    }

    pub(super) async fn command(&self) -> Result<Command, AgentSessionError> {
        let client = self.pinned().await?;
        let words = client.launch.words()?;
        if let Some((program, args)) = words.split_first() {
            let mut command = Command::new(program);
            command.args(args).envs(client.environment.entries());
            return Ok(command);
        }
        let mut command = Command::new(&client.program);
        command.envs(client.environment.entries());
        if let Some(desktop) = &client.desktop {
            command.arg(&desktop.entrypoint);
            if desktop.electron {
                command.env("ELECTRON_RUN_AS_NODE", "1");
            }
        }
        Ok(command)
    }

    /// What to type in a terminal to run the same DSH, without a custom command's private
    /// arguments.
    pub(super) fn program(&self) -> Result<String, AgentSessionError> {
        if let Some(program) = self.launch.words()?.first() {
            return Ok(program.clone());
        }
        let program = self.program.display();
        Ok(match &self.desktop {
            Some(desktop) => format!(
                "{}\"{program}\" \"{}\"",
                if desktop.electron {
                    "ELECTRON_RUN_AS_NODE=1 "
                } else {
                    ""
                },
                desktop.entrypoint.display()
            ),
            None => program.to_string(),
        })
    }

    /// Whether a client returned by [`Self::pinned`] names files that exist and can run.
    pub(super) fn runnable(&self) -> Result<bool, AgentSessionError> {
        Ok(match self.launch.words()?.first() {
            Some(program) => executable(program.as_ref()),
            None => runnable(&self.program, self.desktop.as_ref()),
        })
    }
}

fn path_cli(paths: &[PathBuf]) -> Option<PathBuf> {
    paths
        .iter()
        .map(|path| path.join(CLI))
        .find(|path| executable(path))
}

fn resources(bundle: &Path) -> PathBuf {
    bundle.join(if bundle.ends_with("Contents") {
        "Resources"
    } else {
        "resources"
    })
}

/// Resolve the CLI of the desktop application in `bundle`, or `None` for anything else.
fn desktop(bundle: &Path) -> Option<Installation> {
    let command = || {
        let program = resources(bundle).join(DESKTOP_CLI);
        executable(&program).then(|| Installation::cli(program))
    };
    if bundle.ends_with("Contents") {
        command().or_else(|| unpacked(bundle))
    } else {
        // Unofficial Linux packages of DSH before 0.3 can carry a command that only runs on
        // macOS, next to an unpacked CLI that works. Official packages are never unpacked.
        unpacked(bundle).or_else(command)
    }
}

/// Resolve the CLI module and runtime of a desktop package without an ASAR archive.
fn unpacked(bundle: &Path) -> Option<Installation> {
    let resources = resources(bundle);
    let package = resources.join("app/package.json");
    // Inspect only the known DSH desktop package, never an arbitrary Electron application.
    if package.metadata().ok()?.len() > 64 * 1024 {
        return None;
    }
    let identity: serde_json::Value = serde_json::from_slice(&std::fs::read(package).ok()?).ok()?;
    if identity["name"] != "@deepseek-ai/dsh-desktop" {
        return None;
    }
    let entrypoint = resources.join(UNPACKED_CLI);
    if !entrypoint.is_file() {
        return None;
    }
    let node = resources.join("runtime/primary-runtime/dependencies/node/bin/node");
    let (program, electron) = if executable(&node) {
        (node, false)
    } else if bundle.ends_with("Contents") {
        // Packaged macOS apps have one main executable; do not guess among several binaries.
        let mut executables = bundle
            .join("MacOS")
            .read_dir()
            .ok()?
            .take(16)
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| executable(path));
        let program = executables.next()?;
        if executables.next().is_some() {
            return None;
        }
        (program, true)
    } else {
        return None;
    };
    Some(Installation {
        program,
        desktop: Some(Desktop {
            entrypoint,
            electron,
        }),
    })
}

#[cfg(test)]
pub(crate) mod tests;
