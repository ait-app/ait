//! Input worker for a locally approved, attended desktop session. IPC is stdin/stdout only.

#![cfg(any(target_os = "linux", target_os = "macos"))]

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub mod lock;
#[cfg(target_os = "macos")]
mod macos;
mod session;

use std::io::{self, Write};

use anyhow::{Context, Result, ensure};
use serde_json::json;
use tokio::io::BufReader;

use session::Bounds;

/// Serve one input session using the captured display's trusted local geometry in `arguments`.
/// The four decimal arguments are x, y, width, height in platform input coordinates.
/// Reports native readiness as one JSON line before consuming newline-delimited input events.
///
/// # Errors
/// Returns failures to initialize the native backend, consume stdin, or deliver native events.
pub async fn run(arguments: impl Iterator<Item = String>) -> Result<()> {
    let geometry = parse_geometry(arguments);
    #[cfg(target_os = "linux")]
    let backend = match geometry {
        Ok(bounds) => linux::open(bounds).await.map(|sink| (bounds, sink)),
        Err(error) => Err(error),
    };
    #[cfg(target_os = "macos")]
    let backend =
        geometry.and_then(|bounds| macos::MacInput::open(bounds).map(|sink| (bounds, sink)));
    let (bounds, sink) = match backend {
        Ok(value) => value,
        Err(error) => {
            writeln!(
                io::stdout().lock(),
                "{}",
                json!({"ready":false, "error":error.to_string()})
            )?;
            return Err(error);
        }
    };
    writeln!(io::stdout().lock(), "{}", json!({"ready":true}))?;
    session::serve(BufReader::new(tokio::io::stdin()), bounds, sink).await
}

fn parse_geometry(mut arguments: impl Iterator<Item = String>) -> Result<Bounds> {
    let mut next = || -> Result<i32> {
        arguments
            .next()
            .context("missing display bounds")?
            .parse()
            .context("invalid display bounds")
    };
    let bounds = Bounds {
        x: next()?,
        y: next()?,
        width: next()?,
        height: next()?,
    };
    ensure!(
        arguments.next().is_none() && bounds.width > 0 && bounds.height > 0,
        "invalid display bounds"
    );
    Ok(bounds)
}

#[cfg(test)]
mod tests;
