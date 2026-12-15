//! A vertical shrink keeps the cursor row and moves the rows above it into history.

use super::*;

const TALL: Size = Size {
    rows: 30,
    cols: 100,
};
const SHORT: Size = Size { rows: 8, cols: 100 };

/// Thirty rows: an old header on the first, live output on row 29 and a prompt on the last.
fn prompt_at_the_bottom() -> Screen {
    let mut screen = Screen::new(TALL);
    screen.process(b"OLD-HEADER\x1b[29;1HLIVE-BOTTOM\x1b[30;1Hprompt$ ");
    screen
}

fn text(row: &Value) -> String {
    let line: String = row
        .as_array()
        .unwrap()
        .iter()
        .map(|cell| cell["char"].as_str().unwrap())
        .collect();
    line.trim_end().to_owned()
}

#[test]
fn shrink_below_the_cursor_keeps_the_prompt_and_scrolls_older_rows_into_history() {
    let mut screen = prompt_at_the_bottom();

    screen.resize(SHORT);

    let lines = screen.capture();
    assert_eq!(lines.len(), 30);
    assert_eq!(lines[0], "OLD-HEADER");
    assert!(lines[1..28].iter().all(String::is_empty));
    assert_eq!(lines[28..], ["LIVE-BOTTOM", "prompt$"]);
    assert_eq!(screen.parser.screen().cursor_position(), (7, 8));
    let state = screen.snapshot(usize::MAX);
    assert_eq!(state["rows"], 8);
    assert_eq!(state["scrollback"].as_array().unwrap().len(), 22);
    assert_eq!(text(&state["scrollback"][0]), "OLD-HEADER");
    assert_eq!(text(&state["grid"][6]), "LIVE-BOTTOM");
    assert_eq!(text(&state["grid"][7]), "prompt$");
    assert_eq!(state["cursor"]["row"], 7);
    assert_eq!(state["cursor"]["col"], 8);
}

#[test]
fn replacement_frame_after_the_shrink_restores_the_prompt_in_a_fresh_parser() {
    let mut screen = prompt_at_the_bottom();
    let stale = screen.observe(None, None).unwrap().revision;
    let full = Restore {
        mode: RestoreMode::FullSnapshot,
        scrollback_lines: None,
        size: None,
    };

    screen.resize(SHORT);

    let observed = screen.observe(Some(stale), Some(&full)).unwrap();
    assert_eq!(observed.size, SHORT);
    assert_eq!(observed.frames.len(), 1);
    assert_eq!(observed.frames[0].0, Opcode::Restore);
    let mut restored = Screen::new(observed.size);
    restored.process(&observed.frames[0].1);
    assert_eq!(restored.capture(), screen.capture());
    assert_eq!(restored.capture()[28..], ["LIVE-BOTTOM", "prompt$"]);
    assert_eq!(restored.parser.screen().cursor_position(), (7, 8));
    // Later output is a delta again and lands in the same cells on both sides.
    screen.process(b"ls\r\nnext");
    let delta = screen
        .observe(Some(observed.revision), Some(&full))
        .unwrap();
    assert_eq!(delta.frames, [(Opcode::Output, b"ls\r\nnext".to_vec())]);
    restored.process(&delta.frames[0].1);
    assert_eq!(restored.capture(), screen.capture());
    assert_eq!(
        restored.parser.screen().cursor_position(),
        screen.parser.screen().cursor_position()
    );
}

#[test]
fn shrink_that_leaves_the_cursor_visible_only_drops_the_rows_below_it() {
    let mut screen = Screen::new(Size { rows: 6, cols: 20 });
    screen.process(b"top\r\nmiddle\r\nprompt\x1b[6;1Hbelow\x1b[3;7H");

    screen.resize(Size { rows: 3, cols: 20 });

    assert_eq!(screen.capture(), ["top", "middle", "prompt"]);
    assert_eq!(screen.parser.screen().cursor_position(), (2, 6));
}

#[test]
fn alternate_screen_shrink_does_not_scroll_and_leaves_the_main_buffer_intact() {
    let mut screen = Screen::new(Size { rows: 6, cols: 20 });
    screen.process(b"main\x1b[?1049h\x1b[Halt-top\x1b[6;1Halt-bottom");

    screen.resize(Size { rows: 3, cols: 20 });

    assert!(screen.parser.screen().alternate_screen());
    assert_eq!(screen.capture(), ["alt-top", "", ""]);
    assert_eq!(screen.parser.screen().cursor_position(), (2, 10));
    screen.process(b"\x1b[?1049l");
    assert_eq!(screen.capture(), ["main", "", ""]);
}

#[test]
fn scrolling_shrink_keeps_pending_utf8_and_escape_bytes_in_the_parser() {
    let character = "界".as_bytes();
    for (head, tail, line) in [
        (&character[..1], &character[1..], "$ 界"),
        (b"\x1b[".as_slice(), b"1mX".as_slice(), "$ X"),
    ] {
        let mut screen = Screen::new(Size { rows: 4, cols: 12 });
        screen.process(b"one\r\ntwo\r\nthree\r\n$ ");
        screen.process(head);

        screen.resize(Size { rows: 2, cols: 12 });
        screen.process(tail);

        assert_eq!(screen.capture(), ["one", "two", "three", line]);
    }
}

#[test]
fn scrolling_shrink_keeps_the_pen_cursor_visibility_and_input_modes() {
    let mut screen = Screen::new(Size { rows: 4, cols: 12 });
    screen.process(b"one\r\ntwo\r\nthree\r\n$ \x1b[1;31m\x1b[?25l\x1b[?2004h");

    screen.resize(Size { rows: 2, cols: 12 });
    screen.process(b"X");

    let state = screen.snapshot(0);
    assert_eq!(state["cursor"]["row"], 1);
    assert_eq!(state["cursor"]["col"], 3);
    assert_eq!(state["cursor"]["hidden"], true);
    assert_eq!(state["grid"][1][2]["char"], "X");
    assert_eq!(state["grid"][1][2]["bold"], true);
    assert_eq!(state["grid"][1][2]["fg"], 1);
    assert!(screen.parser.screen().bracketed_paste());
}
