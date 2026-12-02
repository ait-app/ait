use anyhow::{Result, ensure};
use ashpd::desktop::{
    CreateSessionOptions, Session,
    remote_desktop::{
        DeviceType, KeyState, NotifyKeyboardKeycodeOptions, NotifyPointerAxisOptions,
        NotifyPointerButtonOptions, NotifyPointerMotionAbsoluteOptions, RemoteDesktop,
        SelectDevicesOptions, StartOptions,
    },
    screencast::{Screencast, SelectSourcesOptions, SourceType},
};

use crate::session::{Action, Bounds, Press};

pub(super) struct PortalInput {
    portal: RemoteDesktop,
    session: Session<RemoteDesktop>,
    stream_id: u32,
}

impl PortalInput {
    pub(super) async fn open(bounds: Bounds) -> Result<Self> {
        let portal = RemoteDesktop::new().await?;
        let cast = Screencast::new().await?;
        let session = portal
            .create_session(CreateSessionOptions::default())
            .await?;
        let devices = DeviceType::Keyboard | DeviceType::Pointer;
        portal
            .select_devices(
                &session,
                SelectDevicesOptions::default().set_devices(devices),
            )
            .await?
            .response()?;
        cast.select_sources(
            &session,
            SelectSourcesOptions::default().set_sources(Some(SourceType::Monitor.into())),
        )
        .await?
        .response()?;
        let response = portal
            .start(&session, None, StartOptions::default())
            .await?
            .response()?;
        ensure!(
            response.devices().contains(devices),
            "keyboard and pointer access were not granted"
        );
        let [stream] = response.streams() else {
            anyhow::bail!("select one monitor for desktop control")
        };
        ensure!(
            matches_capture(
                bounds,
                stream.source_type(),
                stream.position(),
                stream.size()
            ),
            "portal selection differs from the captured monitor"
        );
        let stream_id = stream.pipe_wire_node_id();
        Ok(Self {
            portal,
            session,
            stream_id,
        })
    }

    pub(super) async fn send(&self, action: Action) -> Result<()> {
        match action {
            Action::Move(x, y) => {
                self.portal
                    .notify_pointer_motion_absolute(
                        &self.session,
                        self.stream_id,
                        x,
                        y,
                        NotifyPointerMotionAbsoluteOptions::default(),
                    )
                    .await?;
            }
            Action::Switch(Press::Key(code), down) => {
                self.portal
                    .notify_keyboard_keycode(
                        &self.session,
                        i32::from(code),
                        state(down),
                        NotifyKeyboardKeycodeOptions::default(),
                    )
                    .await?;
            }
            Action::Switch(Press::Button(button), down) => {
                // DOM left/middle/right correspond to Linux BTN_LEFT/BTN_MIDDLE/BTN_RIGHT.
                let code = [0x110, 0x112, 0x111][usize::from(button)];
                self.portal
                    .notify_pointer_button(
                        &self.session,
                        code,
                        state(down),
                        NotifyPointerButtonOptions::default(),
                    )
                    .await?;
            }
            Action::Scroll(dx, dy) => {
                self.portal
                    .notify_pointer_axis(&self.session, dx, dy, NotifyPointerAxisOptions::default())
                    .await?;
                self.portal
                    .notify_pointer_axis(
                        &self.session,
                        0.0,
                        0.0,
                        NotifyPointerAxisOptions::default().set_finish(true),
                    )
                    .await?;
            }
        }
        Ok(())
    }
}

fn state(down: bool) -> KeyState {
    if down {
        KeyState::Pressed
    } else {
        KeyState::Released
    }
}

// Older portals omit source_type. SelectSources requested only physical monitors.
fn matches_capture(
    bounds: Bounds,
    source_type: Option<SourceType>,
    position: Option<(i32, i32)>,
    size: Option<(i32, i32)>,
) -> bool {
    matches!(source_type, None | Some(SourceType::Monitor))
        && position == Some((bounds.x, bounds.y))
        && size == Some((bounds.width, bounds.height))
}

#[cfg(test)]
mod tests;
