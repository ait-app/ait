//! Resolve CLI installations and desktop-bundled runtimes without opening the desktop UI.
mod npm;
mod npm_config;

use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio::process::Command;

use super::{DeepSeekHarnessClient, PROVIDER};
use provider_core::ports::agent_session::AgentSessionError;
use provider_native::configuration::executable;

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

#[derive(Debug, Clone)]
pub(super) struct Desktop {
    pub(super) entrypoint: PathBuf,
    electron: bool,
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

    // A Host and its later credential probes, or both passes of a summary, use one command
    // even if the setting changes between them.
    pub(super) fn pinned(&self) -> Result<Cow<'_, Self>, AgentSessionError> {
        let Launch::Live(read) = &self.launch else {
            return Ok(Cow::Borrowed(self));
        };
        let mut client = self.clone();
        client.launch = Launch::Fixed(read(PROVIDER).ok_or(AgentSessionError::Failed)?.into());
        Ok(Cow::Owned(client))
    }

    /// Prefer the installed CLI, then a desktop bundle, then an existing npx installation.
    /// Returns an unavailable `dsh` launcher when no installation can be resolved.
    #[must_use]
    pub fn installed() -> Self {
        let mut paths: Vec<_> = std::env::var_os("PATH")
            .as_deref()
            .map(std::env::split_paths)
            .into_iter()
            .flatten()
            .filter(|path| path.is_absolute())
            .collect();
        if let Some(program) = path_cli(&paths) {
            return Self::new(program);
        }
        let npm = npm_config::read(&paths);
        if let Some(configuration) = &npm {
            paths.push(configuration.prefix.join("bin"));
        }
        let mut bundles = Vec::new();
        for path in &paths {
            if let Ok(program) = path.join("deepseek-harness").canonicalize()
                && let Some(parent) = program.parent()
            {
                bundles.push(parent.to_path_buf());
            }
        }
        if cfg!(target_os = "linux") {
            bundles
                .extend(["/opt/dsh-desktop-linux-bin", "/opt/deepseek-harness"].map(PathBuf::from));
        }
        if cfg!(target_os = "macos") {
            applications(Path::new("/Applications"), &mut bundles);
            if let Some(home) = std::env::var_os("HOME") {
                applications(&PathBuf::from(home).join("Applications"), &mut bundles);
            }
        }
        resolve(
            &paths,
            &bundles,
            npm.as_ref()
                .map(|configuration| configuration.cache.as_path()),
        )
    }

    pub(super) fn command(&self) -> Result<Command, AgentSessionError> {
        let words = self.launch.words()?;
        if let Some((program, args)) = words.split_first() {
            let mut command = Command::new(program);
            command.args(args).envs(self.environment.entries());
            return Ok(command);
        }
        let mut command = Command::new(&self.program);
        command.envs(self.environment.entries());
        if let Some(desktop) = &self.desktop {
            command.arg(&desktop.entrypoint);
            if desktop.electron {
                command.env("ELECTRON_RUN_AS_NODE", "1");
            }
        }
        Ok(command)
    }
}

fn resolve(
    paths: &[PathBuf],
    bundles: &[PathBuf],
    npm_cache: Option<&Path>,
) -> DeepSeekHarnessClient {
    if let Some(program) = path_cli(paths) {
        return DeepSeekHarnessClient::new(program);
    }
    bundles
        .iter()
        .find_map(|bundle| desktop(bundle))
        .or_else(|| {
            npm_cache
                .and_then(npm::cached_cli)
                .map(DeepSeekHarnessClient::new)
        })
        .unwrap_or_else(|| DeepSeekHarnessClient::new("dsh".into()))
}

fn path_cli(paths: &[PathBuf]) -> Option<PathBuf> {
    let name = if cfg!(windows) { "dsh.exe" } else { "dsh" };
    paths
        .iter()
        .map(|path| path.join(name))
        .find(|path| executable(path))
}

fn applications(directory: &Path, bundles: &mut Vec<PathBuf>) {
    if let Ok(entries) = directory.read_dir() {
        bundles.extend(
            entries
                .take(256)
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .filter(|path| path.extension().is_some_and(|extension| extension == "app"))
                .map(|path| path.join("Contents")),
        );
    }
}

fn desktop(bundle: &Path) -> Option<DeepSeekHarnessClient> {
    let mac = bundle.file_name().is_some_and(|name| name == "Contents");
    let resources = bundle.join(if mac { "Resources" } else { "resources" });
    let package = resources.join("app/package.json");
    // Inspect only the known DSH desktop package, never an arbitrary Electron application.
    if package.metadata().ok()?.len() > 64 * 1024 {
        return None;
    }
    let identity: serde_json::Value = serde_json::from_slice(&std::fs::read(package).ok()?).ok()?;
    if identity["name"] != "@deepseek-ai/dsh-desktop" {
        return None;
    }
    let entrypoint = resources.join("app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js");
    if !entrypoint.is_file() {
        return None;
    }
    let node = resources.join("runtime/primary-runtime/dependencies/node/bin/node");
    let (program, electron) = if executable(&node) {
        (node, false)
    } else if mac {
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
    let mut client = DeepSeekHarnessClient::new(program);
    client.desktop = Some(Desktop {
        entrypoint,
        electron,
    });
    Some(client)
}

#[cfg(test)]
mod tests;
