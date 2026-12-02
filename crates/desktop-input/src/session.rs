use anyhow::{Result, ensure};
use keycode::{KeyMap, KeyMappingCode};
use serde::Deserialize;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt};

const MAX_EVENT_BYTES: u64 = 512;
const MAX_SCROLL_PIXELS: f64 = 1024.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Bounds {
    pub(super) x: i32,
    pub(super) y: i32,
    pub(super) width: i32,
    pub(super) height: i32,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Event {
    Pointer { x: f64, y: f64 },
    Button { button: u8, down: bool },
    Key { code: String, down: bool },
    Wheel { dx: f64, dy: f64 },
    Reset {},
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Press {
    Button(u8),
    Key(u16),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Action {
    /// Coordinates within the selected monitor, in native logical units or X11 pixels.
    Move(f64, f64),
    Switch(Press, bool),
    Scroll(f64, f64),
}

pub(super) trait NativeInput {
    async fn send(&mut self, action: Action) -> Result<()>;
}

struct Session<T> {
    sink: T,
    bounds: Bounds,
    held: Vec<Press>,
    cursor: Option<Action>,
}

impl<T: NativeInput> Session<T> {
    async fn apply(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Pointer { x, y } if (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y) => {
                let point = Action::Move(
                    x * f64::from(self.bounds.width - 1),
                    y * f64::from(self.bounds.height - 1),
                );
                self.sink.send(point).await?;
                self.cursor = Some(point);
            }
            Event::Button {
                button: button @ 0..=2,
                down,
            } => {
                if let Some(point) = self.cursor {
                    self.sink.send(point).await?;
                    self.switch(Press::Button(button), down).await?;
                }
            }
            Event::Key { code, down } => {
                if let Some(code) = physical_key(&code) {
                    self.switch(Press::Key(code), down).await?;
                }
            }
            Event::Wheel { dx, dy } => {
                if let Some(point) = self.cursor {
                    self.sink.send(point).await?;
                    self.sink
                        .send(Action::Scroll(
                            dx.clamp(-MAX_SCROLL_PIXELS, MAX_SCROLL_PIXELS),
                            dy.clamp(-MAX_SCROLL_PIXELS, MAX_SCROLL_PIXELS),
                        ))
                        .await?;
                }
            }
            Event::Reset {} => self.reset().await?,
            Event::Pointer { .. } | Event::Button { .. } => {}
        }
        Ok(())
    }

    async fn switch(&mut self, press: Press, down: bool) -> Result<()> {
        let existing = self.held.iter().position(|item| *item == press);
        match (existing, down) {
            (None, true) => {
                self.held.push(press);
                self.sink.send(Action::Switch(press, true)).await?;
            }
            (Some(index), false) => {
                self.sink.send(Action::Switch(press, false)).await?;
                self.held.remove(index);
            }
            (Some(_), true) | (None, false) => {}
        }
        Ok(())
    }

    async fn reset(&mut self) -> Result<()> {
        self.cursor = None;
        let mut result = Ok(());
        for item in self.held.drain(..).rev() {
            let release = self.sink.send(Action::Switch(item, false)).await;
            result = result.and(release);
        }
        result
    }

    async fn read(&mut self, mut reader: impl AsyncBufRead + Unpin) -> Result<()> {
        let mut line = Vec::with_capacity(96);
        loop {
            line.clear();
            let bytes = (&mut reader)
                .take(MAX_EVENT_BYTES + 1)
                .read_until(b'\n', &mut line)
                .await?;
            if bytes == 0 {
                return Ok(());
            }
            ensure!(
                bytes as u64 <= MAX_EVENT_BYTES && line.last() == Some(&b'\n'),
                "invalid desktop input frame"
            );
            let event = serde_json::from_slice(&line)?;
            self.apply(event).await?;
        }
    }
}

fn physical_key(code: &str) -> Option<u16> {
    let map = KeyMap::from(code.parse::<KeyMappingCode>().ok()?);
    #[cfg(target_os = "linux")]
    return (map.evdev != 0).then_some(map.evdev);
    #[cfg(target_os = "macos")]
    return (map.mac != u16::MAX).then_some(map.mac);
}

pub(super) async fn serve(
    reader: impl AsyncBufRead + Unpin,
    bounds: Bounds,
    sink: impl NativeInput,
) -> Result<()> {
    let mut session = Session {
        sink,
        bounds,
        held: Vec::new(),
        cursor: None,
    };
    let result = session.read(reader).await;
    result.and(session.reset().await)
}
