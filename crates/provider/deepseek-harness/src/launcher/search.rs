//! Find an installed DSH before each launch, so an upgraded or moved one needs no daemon restart.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use tokio::process::Command;

use provider_native::{configuration::executable, metadata_process};

use super::{CLI, DESKTOP_CLI, Installation, UNPACKED_CLI, desktop, npm, npm_config, path_cli};

/// Provider guidance longer than this is dropped by the catalog.
const MAX_REPORT: usize = 4096;
/// Desktop applications named in a report; a host normally has one.
const REPORTED_BUNDLES: usize = 8;

/// How long an unsuccessful search answers for others. It covers the checks of one provider
/// refresh, yet a launch soon after an app update finishes searches again.
const MISS_LIFETIME: Duration = Duration::from_secs(5);

/// The result of the last complete search.
#[derive(Debug, Default)]
pub(super) enum Found {
    #[default]
    Unsearched,
    Installed(Installation),
    Missing(Instant),
}

/// The host locations that may hold a DSH installation, and the one found last.
#[derive(Debug, Default)]
pub(crate) struct Search {
    /// Absolute directories of the daemon's PATH.
    pub(super) paths: Vec<PathBuf>,
    /// Installation directories of packaged desktop applications.
    pub(super) bundles: Vec<PathBuf>,
    /// Directories holding macOS `.app` bundles.
    pub(super) applications: Vec<PathBuf>,
    /// Whether to ask macOS Spotlight for an application outside `applications`.
    pub(super) spotlight: bool,
    pub(super) npm: OnceLock<npm_config::Configuration>,
    pub(super) current: Mutex<Found>,
    pub(super) stale: AtomicBool,
}

impl Search {
    /// Search the PATH of this process and the usual desktop locations of its platform.
    pub(super) fn host() -> Self {
        let paths = std::env::var_os("PATH")
            .as_deref()
            .map(std::env::split_paths)
            .into_iter()
            .flatten()
            .filter(|path| path.is_absolute())
            .collect();
        let mut search = Self {
            paths,
            ..Self::default()
        };
        if cfg!(target_os = "linux") {
            search.bundles = ["/opt/dsh-desktop-linux-bin", "/opt/deepseek-harness"]
                .map(PathBuf::from)
                .into();
        }
        if cfg!(target_os = "macos") {
            search.applications.push("/Applications".into());
            search.applications.extend(
                std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Applications")),
            );
            search.spotlight = true;
        }
        search
    }

    /// Return a runnable installation, or `None` when no location holds one.
    /// File and npm lookups run on the blocking pool.
    pub(super) async fn installation(self: &Arc<Self>) -> Option<Installation> {
        let search = Arc::clone(self);
        tokio::task::spawn_blocking(move || search.find())
            .await
            .ok()
            .flatten()
    }

    /// Search every location again at the next launch, in case a preferred DSH was installed
    /// while the last one still runs.
    pub(crate) fn refresh(&self) {
        self.stale.store(true, Ordering::Relaxed);
    }

    /// A CLI on PATH always wins. Otherwise the last installation is kept until it stops being
    /// runnable, as after an app update, or until [`Self::refresh`].
    pub(super) fn find(&self) -> Option<Installation> {
        if let Some(program) = path_cli(&self.paths) {
            return Some(Installation::cli(program));
        }
        // Holding the lock makes concurrent launches share one search.
        let mut current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        let refresh = self.stale.swap(false, Ordering::Relaxed);
        let known = !refresh
            && match &*current {
                Found::Unsearched => false,
                Found::Installed(installation) => installation.runnable(),
                Found::Missing(since) => since.elapsed() < MISS_LIFETIME,
            };
        if !known {
            *current = self
                .scan()
                .map_or_else(|| Found::Missing(Instant::now()), Found::Installed);
        }
        match &*current {
            Found::Installed(installation) => Some(installation.clone()),
            Found::Unsearched | Found::Missing(_) => None,
        }
    }

    fn scan(&self) -> Option<Installation> {
        let npm = self.npm();
        npm.and_then(|npm| path_cli(&[npm.prefix.join("bin")]))
            .map(Installation::cli)
            .or_else(|| self.bundles().iter().find_map(|bundle| desktop(bundle)))
            .or_else(|| self.spotlight().iter().find_map(|bundle| desktop(bundle)))
            .or_else(|| {
                npm.and_then(|npm| npm::cached_cli(&npm.cache))
                    .map(Installation::cli)
            })
    }

    /// npm's directories, asked once: they change far less often than DSH is installed.
    fn npm(&self) -> Option<&npm_config::Configuration> {
        if self.npm.get().is_none()
            && let Some(configuration) = npm_config::read(&self.paths)
        {
            // A concurrent reader that stored first asked the same npm.
            let _ = self.npm.set(configuration);
        }
        self.npm.get()
    }

    /// Directories that may be a desktop application, including the one behind a
    /// `deepseek-harness` command on PATH or in npm's global prefix.
    fn bundles(&self) -> Vec<PathBuf> {
        let prefix = self.npm.get().map(|npm| npm.prefix.join("bin"));
        let mut bundles: Vec<_> = self
            .paths
            .iter()
            .chain(&prefix)
            .filter_map(|path| path.join("deepseek-harness").canonicalize().ok())
            .filter_map(|program| program.parent().map(Path::to_path_buf))
            .chain(self.bundles.iter().cloned())
            .collect();
        for directory in &self.applications {
            applications(directory, &mut bundles);
        }
        bundles
    }

    fn spotlight(&self) -> Vec<PathBuf> {
        if !self.spotlight {
            return Vec::new();
        }
        npm_config::wait(async {
            let mut command = Command::new("/usr/bin/mdfind");
            command.arg("kMDItemCFBundleIdentifier == 'com.deepseek.dsh'");
            tokio::time::timeout(
                Duration::from_secs(3),
                metadata_process::output(&mut command),
            )
            .await
            .ok()?
            .ok()
        })
        .map_or_else(Vec::new, |output| spotlight_bundles(&output))
    }

    /// Describe every searched location and why it holds no usable DSH, within the catalog's
    /// bound for provider guidance.
    pub(crate) async fn report(self: &Arc<Self>) -> String {
        let search = Arc::clone(self);
        tokio::task::spawn_blocking(move || search.describe())
            .await
            .unwrap_or_else(|_| "DeepSeek Harness executable is unavailable".to_owned())
    }

    pub(super) fn describe(&self) -> String {
        let mut report = String::from(
            "DeepSeek Harness was not found. Ait looked at:\n\
             - AIT_SERVER_DEEPSEEK_HARNESS_BIN: not set\n\
             - Launch command in the host's provider settings: not set\n",
        );
        let broken = self
            .paths
            .iter()
            .map(|path| path.join(CLI))
            .find(|program| program.symlink_metadata().is_ok());
        // Writing to a String cannot fail.
        let _ = match broken {
            Some(program) => writeln!(
                report,
                "- dsh on PATH: {} is a broken link or not executable",
                program.display()
            ),
            None => writeln!(report, "- dsh on PATH: not found"),
        };
        // Only Unix hosts ask npm for its directories.
        if cfg!(unix) {
            let _ = match self.npm() {
                Some(npm) => writeln!(
                    report,
                    "- npm: no dsh in {} and no npx copy in {}",
                    npm.prefix.join("bin").display(),
                    npm.cache.display()
                ),
                None => writeln!(report, "- npm: not on PATH, or it did not answer"),
            };
        }
        let mut bundles = self.bundles();
        bundles.extend(self.spotlight());
        bundles.retain(|bundle| is_harness(bundle));
        // Spotlight also lists what the directories do.
        bundles.sort_unstable();
        bundles.dedup();
        if bundles.is_empty() {
            report.push_str("- DeepSeek Harness app: not installed\n");
        }
        for bundle in bundles.iter().take(REPORTED_BUNDLES) {
            describe_bundle(&mut report, bundle);
        }
        report.truncate(report.floor_char_boundary(MAX_REPORT));
        report.truncate(report.trim_end().len());
        report
    }
}

/// Add the `Contents` directory of each application in `directory` to `bundles`.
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

/// Read the application paths of `mdfind` output, one per line.
pub(super) fn spotlight_bundles(output: &str) -> Vec<PathBuf> {
    output
        .lines()
        .map(Path::new)
        .filter(|path| path.is_absolute())
        .take(REPORTED_BUNDLES)
        .map(|path| path.join("Contents"))
        .collect()
}

/// Whether to name `bundle` in a report: other applications on the host are not its business.
fn is_harness(bundle: &Path) -> bool {
    let named = |path: &Path| {
        path.file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                let name = name.to_ascii_lowercase();
                name.contains("deepseek") || name.contains("dsh")
            })
    };
    bundle.is_dir() && (named(bundle) || bundle.parent().is_some_and(named))
}

fn describe_bundle(report: &mut String, bundle: &Path) {
    let mac = bundle.ends_with("Contents");
    let application = if mac {
        bundle.parent().unwrap_or(bundle)
    } else {
        bundle
    };
    let _ = write!(report, "- {}", application.display());
    if let Some(version) = bundle_version(bundle) {
        let _ = write!(report, " ({version})");
    }
    report.push_str(":\n");
    let resources = super::resources(bundle);
    for entry in [DESKTOP_CLI, UNPACKED_CLI] {
        let path = resources.join(entry);
        let state = if !path.is_file() {
            "missing"
        } else if entry == DESKTOP_CLI && !executable(&path) {
            "not executable"
        } else {
            "present, but the app's own runtime is missing or not recognized"
        };
        let _ = writeln!(report, "  - {entry}: {state}");
    }
}

/// Read the version macOS shows for an application from its XML `Info.plist`.
fn bundle_version(bundle: &Path) -> Option<String> {
    let path = bundle.join("Info.plist");
    if path.metadata().ok()?.len() > 256 * 1024 {
        return None;
    }
    let properties = std::fs::read_to_string(path).ok()?;
    let (_, value) = properties.split_once("<key>CFBundleShortVersionString</key>")?;
    let (version, _) = value
        .trim_start()
        .strip_prefix("<string>")?
        .split_once("</string>")?;
    (version.len() <= 64 && !version.contains(char::is_control)).then(|| version.to_owned())
}

#[cfg(all(test, unix))]
mod tests;
