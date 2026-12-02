use std::os::unix::fs::PermissionsExt;

use tokio::net::UnixListener;

use super::*;

#[tokio::test]
async fn short_lived_servers_reach_both_graphical_host_requests() {
    let root = tempfile::tempdir().unwrap();
    std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let path = root.path().join("desktop.sock");
    let listener = UnixListener::bind(&path).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    let servers = json!([{"urls":["turns:relay.example:443?transport=tcp"],"username":"temporary","credential":"temporary-password"}]);
    let expected = servers.clone();
    let host = tokio::spawn(async move {
        for kind in ["config", "offer"] {
            let (stream, _) = listener.accept().await.unwrap();
            let mut stream = BufReader::new(stream);
            let mut line = String::new();
            stream.read_line(&mut line).await.unwrap();
            let frame: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(frame["type"], kind);
            assert_eq!(frame["iceServers"], expected);
            let reply = if kind == "config" {
                // A self-hosted graphical session can override the center's servers.
                json!({"type":"config","control":false,"iceServers":[{"urls":["stun:local.test"]}]})
            } else {
                json!({"type":"answer","answer":"v=0\r\n"})
            };
            stream
                .get_mut()
                .write_all(format!("{reply}\n").as_bytes())
                .await
                .unwrap();
        }
    });
    let result = config(&path, std::future::ready(servers.clone())).await;
    assert_eq!(result["iceServers"], json!([{"urls":["stun:local.test"]}]));
    assert!(
        offer(
            &path,
            Uuid::new_v4(),
            "v=0",
            false,
            std::future::ready(servers)
        )
        .await
        .is_ok()
    );
    host.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn unresponsive_center_preserves_lan_and_local_overrides() {
    let request = json!({"type":"config"});
    let local = with_ice(request.clone(), std::future::pending()).await;
    assert_eq!(local, request);
}
