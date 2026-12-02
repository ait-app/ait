use super::*;

#[test]
fn desktop_ice_accepts_rtc_uris_and_rejects_embedded_secrets_paths_and_invalid_authorities() {
    for url in [
        "stun:host.test",
        "turn:[2001:db8::1]:3478?transport=udp",
        "turns:127.0.0.1:443?transport=tcp",
    ] {
        assert!(valid_url(url), "{url}");
    }
    for url in [
        "turn:",
        "turn:user@relay.test",
        "turn://relay.test",
        "turn:host#fragment",
        "turn:host:0",
        "turn:host:+1",
        "turn:host:65536",
        "stun:host?transport=tcp",
        "turn:[invalid]",
        "turn:host/?transport=udp",
        "https://host",
    ] {
        assert!(!valid_url(url), "{url}");
    }
}

#[test]
fn desktop_ice_limits_credentials_servers_and_urls() {
    let server = IceServer {
        urls: vec!["turn:host.test".to_owned()],
        username: Some(IceCredential("user".into())),
        credential: Some(IceCredential("pass".into())),
    };
    let grant = |servers| IceGrant {
        ice_servers: servers,
        expires_at: 2,
    };
    assert!(grant(vec![server.clone()]).into_servers(1).is_ok());
    assert!(grant(vec![server.clone()]).into_servers(2).is_err());
    assert!(grant(vec![server.clone(); 5]).into_servers(1).is_err());
    let mut invalid = server.clone();
    invalid.urls = vec!["turn:host.test".to_owned(); 5];
    assert!(!invalid.valid());
    let mut invalid = server.clone();
    invalid.username = None;
    assert!(!invalid.valid());
    let mut invalid = server;
    invalid.credential = Some(IceCredential("x".repeat(513).into()));
    assert!(!invalid.valid());
}
