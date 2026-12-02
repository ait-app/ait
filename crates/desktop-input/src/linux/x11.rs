use anyhow::{Context, Result};
use x11rb::{
    connection::Connection,
    protocol::{xproto, xtest},
    rust_connection::RustConnection,
};

use crate::session::{Action, Bounds, Press};

pub(super) struct X11Input {
    connection: RustConnection,
    root: u32,
    bounds: Bounds,
    scroll: [f64; 2],
}

impl X11Input {
    pub(super) fn open(bounds: Bounds) -> Result<Self> {
        let (connection, screen) = x11rb::connect(None)?;
        xtest::get_version(&connection, 2, 2)?.reply()?;
        let root = connection.setup().roots[screen].root;
        Ok(Self {
            connection,
            root,
            bounds,
            scroll: [0.0; 2],
        })
    }

    pub(super) fn send(&mut self, action: Action) -> Result<()> {
        match action {
            Action::Move(x, y) => {
                let x = root_coordinate(self.bounds.x, x)?;
                let y = root_coordinate(self.bounds.y, y)?;
                self.fake(xproto::MOTION_NOTIFY_EVENT, 0, x, y)?;
            }
            Action::Switch(Press::Button(button), down) => self.button(button + 1, down)?,
            Action::Switch(Press::Key(evdev), down) => {
                if let Ok(code) = u8::try_from(u32::from(evdev) + 8) {
                    self.fake(
                        if down {
                            xproto::KEY_PRESS_EVENT
                        } else {
                            xproto::KEY_RELEASE_EVENT
                        },
                        code,
                        0,
                        0,
                    )?;
                }
            }
            Action::Scroll(dx, dy) => {
                for (index, delta) in [dy, dx].into_iter().enumerate() {
                    self.scroll[index] += delta;
                    while self.scroll[index].abs() >= 40.0 {
                        let positive = self.scroll[index] > 0.0;
                        let button = if index == 0 { 4 } else { 6 } + u8::from(positive);
                        self.button(button, true)?;
                        self.button(button, false)?;
                        self.scroll[index] -= self.scroll[index].signum() * 40.0;
                    }
                }
            }
        }
        self.connection.flush()?;
        Ok(())
    }

    fn button(&self, detail: u8, down: bool) -> Result<()> {
        self.fake(
            if down {
                xproto::BUTTON_PRESS_EVENT
            } else {
                xproto::BUTTON_RELEASE_EVENT
            },
            detail,
            0,
            0,
        )
    }

    fn fake(&self, kind: u8, detail: u8, x: i16, y: i16) -> Result<()> {
        xtest::fake_input(
            &self.connection,
            kind,
            detail,
            x11rb::CURRENT_TIME,
            self.root,
            x,
            y,
            0,
        )?
        .check()?;
        Ok(())
    }
}

#[allow(clippy::cast_possible_truncation)] // Normalized input is bounded by an i32-sized display.
fn root_coordinate(origin: i32, offset: f64) -> Result<i16> {
    i16::try_from(i64::from(origin) + offset.round() as i64)
        .context("display exceeds the X11 coordinate range")
}
