use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, ensure};
use core_graphics::{
    event::{
        CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGMouseButton, EventField, KeyCode,
        ScrollEventUnit,
    },
    event_source::{CGEventSource, CGEventSourceStateID},
    geometry::CGPoint,
};
use macos_accessibility_client::accessibility::application_is_trusted_with_prompt;

use crate::session::{Action, Bounds, NativeInput, Press};

pub(super) struct MacInput {
    source: CGEventSource,
    origin: CGPoint,
    cursor: CGPoint,
    buttons: [bool; 3],
    modifiers: Vec<(u16, CGEventFlags)>,
    last_click: Option<(Instant, CGPoint, u8, i64)>,
}

impl MacInput {
    pub(super) fn open(bounds: Bounds) -> Result<Self> {
        ensure!(
            application_is_trusted_with_prompt(),
            "grant Ait Accessibility access in System Settings, then request control again"
        );
        let source = CGEventSource::new(CGEventSourceStateID::Private)
            .map_err(|()| anyhow!("could not create a Quartz event source"))?;
        let origin = CGPoint::new(f64::from(bounds.x), f64::from(bounds.y));
        Ok(Self {
            source,
            origin,
            cursor: origin,
            buttons: [false; 3],
            modifiers: Vec::new(),
            last_click: None,
        })
    }

    fn motion(&mut self, x: f64, y: f64) -> Result<CGEvent, ()> {
        self.cursor = CGPoint::new(self.origin.x + x, self.origin.y + y);
        let (kind, button) = match self.buttons {
            [true, _, _] => (CGEventType::LeftMouseDragged, CGMouseButton::Left),
            [_, _, true] => (CGEventType::RightMouseDragged, CGMouseButton::Right),
            [_, true, _] => (CGEventType::OtherMouseDragged, CGMouseButton::Center),
            _ => (CGEventType::MouseMoved, CGMouseButton::Left),
        };
        CGEvent::new_mouse_event(self.source.clone(), kind, self.cursor, button)
    }

    fn button(&mut self, index: u8, down: bool) -> Result<CGEvent, ()> {
        let (button, down_kind, up_kind) = match index {
            0 => (
                CGMouseButton::Left,
                CGEventType::LeftMouseDown,
                CGEventType::LeftMouseUp,
            ),
            1 => (
                CGMouseButton::Center,
                CGEventType::OtherMouseDown,
                CGEventType::OtherMouseUp,
            ),
            2 => (
                CGMouseButton::Right,
                CGEventType::RightMouseDown,
                CGEventType::RightMouseUp,
            ),
            _ => return Err(()),
        };
        self.buttons[usize::from(index)] = down;
        let event = CGEvent::new_mouse_event(
            self.source.clone(),
            if down { down_kind } else { up_kind },
            self.cursor,
            button,
        )?;
        if down {
            let count = self
                .last_click
                .filter(|(time, point, old_button, _)| {
                    *old_button == index
                        && time.elapsed() <= Duration::from_millis(500)
                        && (self.cursor.x - point.x).abs() <= 4.0
                        && (self.cursor.y - point.y).abs() <= 4.0
                })
                .map_or(1, |(_, _, _, count)| count + 1);
            self.last_click = Some((Instant::now(), self.cursor, index, count));
        }
        event.set_integer_value_field(
            EventField::MOUSE_EVENT_CLICK_STATE,
            self.last_click.map_or(1, |(_, _, _, count)| count),
        );
        Ok(event)
    }

    fn key(&mut self, code: u16, down: bool) -> Result<CGEvent, ()> {
        let event = CGEvent::new_keyboard_event(self.source.clone(), code, down)?;
        let flag = match code {
            KeyCode::SHIFT | KeyCode::RIGHT_SHIFT => Some(CGEventFlags::CGEventFlagShift),
            KeyCode::CONTROL | KeyCode::RIGHT_CONTROL => Some(CGEventFlags::CGEventFlagControl),
            KeyCode::OPTION | KeyCode::RIGHT_OPTION => Some(CGEventFlags::CGEventFlagAlternate),
            KeyCode::COMMAND | KeyCode::RIGHT_COMMAND => Some(CGEventFlags::CGEventFlagCommand),
            _ => None,
        };
        if let Some(flag) = flag {
            self.modifiers.retain(|(key, _)| *key != code);
            if down {
                self.modifiers.push((code, flag));
            }
            event.set_type(CGEventType::FlagsChanged);
        }
        Ok(event)
    }

    #[allow(clippy::cast_possible_truncation)] // The protocol bounds wheel distances to 1024 pixels.
    fn post(&mut self, action: Action) -> Result<()> {
        let event = match action {
            Action::Move(x, y) => self.motion(x, y),
            Action::Switch(Press::Key(code), down) => self.key(code, down),
            Action::Switch(Press::Button(button), down) => self.button(button, down),
            Action::Scroll(dx, dy) => CGEvent::new_scroll_event(
                self.source.clone(),
                ScrollEventUnit::PIXEL,
                2,
                -dy.round() as i32,
                -dx.round() as i32,
                0,
            ),
        }
        .map_err(|()| anyhow!("could not create a Quartz input event"))?;
        let flags = self
            .modifiers
            .iter()
            .fold(CGEventFlags::empty(), |all, (_, flag)| all | *flag);
        let remote_modifiers = CGEventFlags::CGEventFlagShift
            | CGEventFlags::CGEventFlagCommand
            | CGEventFlags::CGEventFlagAlternate
            | CGEventFlags::CGEventFlagControl;
        event.set_flags((event.get_flags() & !remote_modifiers) | flags);
        event.post(CGEventTapLocation::HID);
        Ok(())
    }
}

impl NativeInput for MacInput {
    fn send(&mut self, action: Action) -> impl Future<Output = Result<()>> {
        std::future::ready(self.post(action))
    }
}
