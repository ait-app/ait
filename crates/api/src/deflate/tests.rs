use axum::http::HeaderMap;
use axum::http::header::SEC_WEBSOCKET_EXTENSIONS;

use super::{acceptable, offered};

#[test]
fn offers_the_agreed_parameters_satisfy_are_accepted() {
    for offer in [
        "permessage-deflate",
        " permessage-deflate ; client_max_window_bits ",
        "permessage-deflate; client_max_window_bits=10",
        "permessage-deflate; client_max_window_bits=\"15\"",
        "permessage-deflate; server_no_context_takeover; client_no_context_takeover",
        "permessage-deflate; client_no_context_takeover; client_max_window_bits = 8",
    ] {
        assert!(acceptable(offer), "{offer}");
    }
}

#[test]
fn offers_asking_for_anything_else_are_declined() {
    for offer in [
        "",
        "x-webkit-deflate-frame",
        "Permessage-Deflate",
        "permessage-deflate-v2",
        // The compressor's window cannot be narrowed.
        "permessage-deflate; server_max_window_bits=10",
        "permessage-deflate; server_max_window_bits",
        "permessage-deflate; client_max_window_bits=7",
        "permessage-deflate; client_max_window_bits=16",
        "permessage-deflate; client_max_window_bits=",
        "permessage-deflate; server_no_context_takeover=true",
        "permessage-deflate; client_no_context_takeover; client_no_context_takeover",
        "permessage-deflate; client_max_window_bits; client_max_window_bits=12",
        "permessage-deflate; unknown",
        "permessage-deflate;",
    ] {
        assert!(!acceptable(offer), "{offer}");
    }
}

#[test]
fn any_acceptable_offer_among_the_headers_is_enough() {
    let headers = |values: &[&'static str]| {
        let mut headers = HeaderMap::new();
        for value in values {
            headers.append(SEC_WEBSOCKET_EXTENSIONS, value.parse().unwrap());
        }
        headers
    };
    assert!(offered(&headers(&[
        "permessage-deflate; client_max_window_bits"
    ])));
    // A client lists a fallback after the offer it prefers.
    assert!(offered(&headers(&[
        "permessage-deflate; server_max_window_bits=10, permessage-deflate"
    ])));
    assert!(offered(&headers(&[
        "x-webkit-deflate-frame",
        "permessage-deflate"
    ])));
    assert!(!offered(&headers(&[])));
    assert!(!offered(&headers(&[
        "x-webkit-deflate-frame, permessage-deflate; server_max_window_bits=10"
    ])));
}
