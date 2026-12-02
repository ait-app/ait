use anyhow::Result;
use tokio::runtime::Builder;

use super::{
    parse_geometry,
    session::{Action, Bounds, NativeInput, Press, serve},
};

const DISPLAY: Bounds = Bounds {
    x: -10,
    y: 90,
    width: 101,
    height: 51,
};

impl NativeInput for &mut Vec<Action> {
    fn send(&mut self, action: Action) -> impl Future<Output = Result<()>> {
        self.push(action);
        std::future::ready(Ok(()))
    }
}

fn events(data: &[u8]) -> (Result<()>, Vec<Action>) {
    let mut recorded = Vec::new();
    let runtime = Builder::new_current_thread().build().unwrap();
    (
        runtime.block_on(serve(data, DISPLAY, &mut recorded)),
        recorded,
    )
}

#[test]
fn geometry_requires_exactly_four_signed_integers_and_positive_dimensions() {
    let bounds = |text: &str| parse_geometry(text.split_whitespace().map(str::to_owned));
    assert_eq!(bounds("-10 90 101 51").unwrap(), DISPLAY);
    for invalid in ["0 0", "0 0 10 10 10", "0 x 5 5", "0 0 20 -1", "0 0 0 1"] {
        assert!(bounds(invalid).is_err());
    }
}

#[test]
fn pointer_mapping_is_monitor_relative_and_scroll_distances_are_bounded() {
    let (result, recorded) = events(
        br#"{"type":"pointer","x":0.5,"y":1}
{"type":"wheel","dx":9999,"dy":-55}
"#,
    );
    result.unwrap();
    assert_eq!(
        recorded,
        [
            Action::Move(50.0, 50.0),
            Action::Move(50.0, 50.0),
            Action::Scroll(1024.0, -55.0)
        ]
    );
}

#[test]
fn reset_and_eof_release_only_held_inputs_in_reverse_order() {
    let (result, recorded) = events(
        br#"{"type":"pointer","x":0,"y":0}
{"type":"key","code":"KeyA","down":true}
{"type":"key","code":"KeyA","down":true}
{"type":"button","button":2,"down":true}
{"type":"reset"}
{"type":"button","button":0,"down":true}
{"type":"key","code":"KeyA","down":false}
{"type":"key","code":"KeyA","down":true}
"#,
    );
    result.unwrap();
    let key = if cfg!(target_os = "linux") { 30 } else { 0 };
    assert_eq!(
        recorded,
        [
            Action::Move(0.0, 0.0),
            Action::Switch(Press::Key(key), true),
            Action::Move(0.0, 0.0),
            Action::Switch(Press::Button(2), true),
            Action::Switch(Press::Button(2), false),
            Action::Switch(Press::Key(key), false),
            Action::Switch(Press::Key(key), true),
            Action::Switch(Press::Key(key), false)
        ]
    );
}

#[test]
fn rejects_unrecognized_frames_and_releases_on_truncation() {
    let (result, recorded) = events(b"{\"type\":\"key\",\"code\":\"KeyB\",\"down\":true}\n{");
    assert!(result.is_err());
    assert!(
        matches!(recorded.as_slice(), [Action::Switch(key, true), Action::Switch(released, false)] if key == released)
    );
    for invalid in [
        b"{\"type\":\"command\"}\n".as_slice(),
        b"{\"type\":\"reset\",\"extra\":true}\n",
        &[b'x'; 514],
    ] {
        assert!(events(invalid).0.is_err());
    }
}

#[test]
fn invalid_coordinates_buttons_and_key_codes_do_not_inject() {
    let (result, recorded) = events(
        br#"{"type":"pointer","x":1.1,"y":0}
{"type":"button","button":0,"down":true}
{"type":"key","code":"arbitrary","down":true}
{"type":"pointer","x":0,"y":0}
{"type":"button","button":3,"down":true}
"#,
    );
    result.unwrap();
    assert_eq!(recorded, [Action::Move(0.0, 0.0)]);
}
