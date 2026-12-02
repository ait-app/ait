mod wayland;
mod x11;

use anyhow::{Context, Result};

use super::session::{Action, Bounds, NativeInput};

enum LinuxInput {
    Wayland(wayland::PortalInput),
    X11(Box<x11::X11Input>),
}

pub(super) async fn open(bounds: Bounds) -> Result<impl NativeInput> {
    if std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var("XDG_SESSION_TYPE").is_ok_and(|kind| kind.eq_ignore_ascii_case("wayland"))
    {
        let input = wayland::PortalInput::open(bounds)
            .await
            .context("desktop control requires portal permission for the captured monitor")?;
        Ok(LinuxInput::Wayland(input))
    } else {
        Ok(LinuxInput::X11(Box::new(
            x11::X11Input::open(bounds).context("connect to the X11 desktop with XTEST")?,
        )))
    }
}

impl NativeInput for LinuxInput {
    async fn send(&mut self, action: Action) -> Result<()> {
        match self {
            Self::Wayland(input) => input.send(action).await,
            Self::X11(input) => input.send(action),
        }
    }
}
