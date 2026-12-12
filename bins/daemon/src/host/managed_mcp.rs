//! Host facilities for session-only third-party MCP servers.

mod import;
mod probe;

use std::path::Path;

use provider::ports::managed_mcp::{Candidate, Host};
use reqwest::Url;
use serde_json::Value;

#[derive(Debug)]
pub(super) struct Local;

#[async_trait::async_trait]
impl Host for Local {
    fn scan(&self) -> (Vec<Candidate>, Vec<String>) {
        let scan = import::scan();
        (scan.candidates, scan.issues)
    }

    fn endpoint(&self, config: &Value) -> Option<String> {
        let fields = config.as_object()?;
        match config["type"].as_str()? {
            "stdio" => {
                if !fields
                    .keys()
                    .all(|k| matches!(k.as_str(), "type" | "command" | "args" | "env"))
                    || !pairs(config.get("env"), false)
                    || config.get("args").is_some_and(|args| {
                        !args.as_array().is_some_and(|args| {
                            args.len() <= 1024
                                && args.iter().all(|arg| arg.as_str().is_some_and(text))
                        })
                    })
                {
                    return None;
                }
                let command = Path::new(config["command"].as_str().filter(|s| identifier(s))?);
                if !command.is_absolute() && command.components().count() != 1 {
                    return None;
                }
                Some(command.file_name()?.to_str()?.to_owned())
            }
            "http" => {
                if !fields
                    .keys()
                    .all(|k| matches!(k.as_str(), "type" | "url" | "headers"))
                    || !pairs(config.get("headers"), true)
                    || probe::headers(config).is_err()
                {
                    return None;
                }
                let raw = config["url"].as_str().filter(|s| identifier(s))?;
                let url = Url::parse(raw).ok()?;
                if !(raw.starts_with("https://") || raw.starts_with("http://"))
                    || raw.chars().any(char::is_whitespace)
                    || !url.username().is_empty()
                    || url.password().is_some()
                    || url.fragment().is_some()
                {
                    return None;
                }
                Some(url.host_str()?.to_owned())
            }
            _ => None,
        }
    }

    fn executable(&self, command: &str) -> Option<String> {
        let path = Path::new(command);
        if path.is_absolute() {
            return runnable(path).then(|| command.to_owned());
        }
        // Ignore relative PATH entries. A checkout must not be able to supply its own npx.
        std::env::split_paths(&std::env::var_os("PATH")?)
            .filter(|root| root.is_absolute())
            .map(|root| root.join(path))
            .find_map(|candidate| {
                #[cfg(windows)]
                let candidate = candidate.with_extension("exe");
                runnable(&candidate)
                    .then(|| candidate.into_os_string().into_string().ok())
                    .flatten()
            })
    }

    async fn test(&self, config: &Value) -> Result<usize, &'static str> {
        probe::test(config).await
    }
}

fn runnable(path: &Path) -> bool {
    let Ok(meta) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    meta.is_file()
}

fn identifier(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 256 && !value.chars().any(char::is_control)
}

fn text(value: &str) -> bool {
    value.len() <= 65_536 && !value.contains('\0')
}

fn pairs(field: Option<&Value>, headers: bool) -> bool {
    let Some(field) = field else { return true };
    let Some(map) = field.as_object() else {
        return false;
    };
    map.len() <= 64
        && map.iter().all(|(key, value)| {
            let Some(value) = value.as_str() else {
                return false;
            };
            if !identifier(key) || !text(value) {
                return false;
            }
            headers || !key.contains('=')
        })
}

#[cfg(test)]
mod tests;
