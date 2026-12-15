use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};

use anyhow::{Context, Result};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Redirect, Response};
use axum::{Json, Router, routing::get};
use tokio::net::TcpListener;

use super::*;

struct Endpoint {
    url: String,
    calls: Arc<AtomicUsize>,
}

impl Endpoint {
    async fn new(replies: Vec<Response>) -> Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}/openai/v1/", listener.local_addr()?);
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let queue = Arc::new(Mutex::new(VecDeque::from(replies)));
        let app = Router::new().route(
            "/openai/v1/models",
            get(move |headers: HeaderMap| async move {
                assert_eq!(headers[header::AUTHORIZATION], "Bearer fixture-secret");
                count.fetch_add(1, Ordering::Relaxed);
                queue
                    .lock()
                    .await
                    .pop_front()
                    .expect("unexpected discovery")
            }),
        );
        tokio::spawn(async move {
            axum::serve(listener, app).await.expect("fixture server");
        });
        Ok(Self { url, calls })
    }

    fn connection(&self, name: &str) -> Value {
        json!({"name":name,"baseUrl":self.url,"apiKey":"fixture-secret"})
    }

    fn requests(&self) -> usize {
        self.calls.load(Ordering::Relaxed)
    }
}

fn page(names: &[&str]) -> Response {
    let data: Vec<_> = names.iter().map(|name| json!({"id":name})).collect();
    Json(json!({"data":data})).into_response()
}

#[tokio::test]
async fn saves_many_models_once_and_resolves_the_selected_remote_name() -> Result<()> {
    let home = tempfile::tempdir()?;
    let path = home.path().join("connections.json");
    let store = Connections::new(path.clone());
    let endpoint = Endpoint::new(vec![
        page(&["model-a"]),
        Json(
            json!({"data":[{"id":"model-a"},{"id":"family/b"},{"id":"model-a"},
            {"id":""},{"id":"bad\nname"},{"id":"fixture-secret"},{"id":42},{}]}),
        )
        .into_response(),
        page(&["family/b", "model-a"]),
        page(&["model-a"]),
        page(&["family/b"]),
    ])
    .await?;
    let connection = endpoint.connection("First");
    let test = store
        .configure(json!({"type":"test","connection":connection}))
        .await?;
    assert!(test.is_empty());
    assert!(!path.exists());
    let saved = store
        .configure(json!({"type":"save","connection":connection}))
        .await?;
    assert_eq!(saved[0]["models"], json!(["model-a", "family/b"]));
    assert!(!json!(saved).to_string().contains("fixture-secret"));
    assert_eq!(endpoint.requests(), 2);
    let reopened = Connections::new(path.clone());
    let catalog = reopened.catalog().await?;
    assert!(reopened.available().await?);
    assert_eq!(catalog.len(), 2);
    assert_eq!(catalog[0]["isDefault"], true);
    assert_eq!(catalog[1]["isDefault"], false);
    assert_eq!(catalog[1]["label"], "First · family/b");
    assert_eq!(reopened.select(None).await?.model.id, "model-a");
    let chosen = catalog[1]["id"].as_str().context("selection id")?;
    assert_ne!(catalog[0]["id"], chosen);
    assert_eq!(reopened.select(Some(chosen)).await?.model.id, "family/b");
    assert_eq!(reopened.configure(json!({"type":"list"})).await?, saved);
    assert_eq!(endpoint.requests(), 2);
    let refresh = json!({"type":"refresh","id":saved[0]["id"]});
    reopened.configure(refresh.clone()).await?;
    let reordered = reopened.catalog().await?;
    assert_eq!(reordered[0]["id"], chosen);
    assert_eq!(reordered[1]["id"], catalog[0]["id"]);
    reopened.configure(refresh.clone()).await?;
    assert!(reopened.select(Some(chosen)).await.is_err());
    reopened.configure(refresh).await?;
    assert_eq!(reopened.select(Some(chosen)).await?.model.id, "family/b");
    assert_eq!(endpoint.requests(), 5);
    Ok(())
}

#[tokio::test]
async fn names_are_scoped_to_the_connection_and_old_session_ids_remain_selectable() -> Result<()> {
    let home = tempfile::tempdir()?;
    let store = Connections::new(home.path().join("connections.json"));
    let endpoint = Endpoint::new(vec![page(&["other", "same"]), page(&["same"])]).await?;
    let original = Uuid::new_v4();
    let mut legacy = endpoint.connection("Old");
    legacy["model"] = json!("same");
    storage::save(&store.path, &json!([{"id":original,"connection":legacy}])).await?;
    let refreshed = store
        .configure(json!({"type":"refresh","id":original}))
        .await?;
    assert_eq!(refreshed[0]["models"], json!(["same", "other"]));
    let entries = store
        .configure(json!({"type":"save","connection":endpoint.connection("Second")}))
        .await?;
    assert_eq!(entries.len(), 2);
    let catalog = store.catalog().await?;
    assert_eq!(catalog[0]["id"], original.to_string());
    let other = catalog[2]["id"].as_str().context("second binding")?;
    assert_ne!(catalog[0]["id"], other);
    assert_eq!(
        store.select(Some(&original.to_string())).await?.model.name,
        "Old"
    );
    assert_eq!(store.select(Some(other)).await?.model.name, "Second");
    store
        .configure(json!({"type":"delete","id":original}))
        .await?;
    assert!(store.select(Some(&original.to_string())).await.is_err());
    assert_eq!(store.select(Some(other)).await?.model.id, "same");
    Ok(())
}

#[tokio::test]
async fn unavailable_or_invalid_catalogs_never_replace_working_models() -> Result<()> {
    let home = tempfile::tempdir()?;
    let store = Connections::new(home.path().join("connections.json"));
    let endpoint = Endpoint::new(vec![
        StatusCode::NOT_FOUND.into_response(),
        page(&["current"]),
        page(&[]),
        Json(json!({"data":null})).into_response(),
        (StatusCode::UNAUTHORIZED, "fixture-secret").into_response(),
        Redirect::temporary("/openai/v1/models").into_response(),
        " ".repeat(MAX_RESPONSE_BYTES + 1).into_response(),
        page(&["unexpected"]),
    ])
    .await?;
    let connection = endpoint.connection("Example");
    assert!(
        store
            .configure(json!({"type":"save","connection":connection}))
            .await
            .is_err()
    );
    assert!(!store.path.exists());
    let saved = store
        .configure(json!({"type":"save","connection":connection}))
        .await?;
    let before = tokio::fs::read(&store.path).await?;
    for _ in 0..5 {
        let failed = store
            .configure(json!({"type":"refresh","id":saved[0]["id"]}))
            .await;
        assert!(matches!(failed, Err(Error::Failed)));
        assert_eq!(tokio::fs::read(&store.path).await?, before);
    }
    assert_eq!(endpoint.requests(), 7);
    assert_eq!(store.select(None).await?.model.id, "current");
    let mut manual = endpoint.connection("Manual");
    manual["model"] = json!("entered-by-user");
    let connections = store
        .configure(json!({"type":"save","connection":manual}))
        .await?;
    assert_eq!(connections[1]["models"], json!(["entered-by-user"]));
    assert_eq!(endpoint.requests(), 7);
    Ok(())
}

#[tokio::test]
async fn saves_and_refreshes_windows_by_model_id_with_local_fallbacks() -> Result<()> {
    let home = tempfile::tempdir()?;
    let path = home.path().join("connections.json");
    let endpoint = Endpoint::new(vec![
        Json(json!({"data":[
            {"id":"host","context_length":8192},
            {"id":"gpt-4o","context_window":65536},
            {"id":"other","contextWindow":0},
            {"id":"oversize","max_model_len":u64::MAX}
        ]}))
        .into_response(),
        Json(json!({"data":[{"id":"gpt-4o"},{"id":"host","max_model_len":16384}]})).into_response(),
    ])
    .await?;
    let saved = Connections::new(path.clone())
        .configure(json!({"type":"save","connection":endpoint.connection("Test")}))
        .await?;
    let store = Connections::new(path);
    let catalog = store.catalog().await?;
    assert_eq!(catalog[0]["contextWindowMaxTokens"], 8192);
    assert_eq!(catalog[1]["contextWindowMaxTokens"], 65536);
    assert_eq!(catalog[2]["contextWindowMaxTokens"], DEFAULT_WINDOW);
    assert_eq!(catalog[3]["contextWindowMaxTokens"], DEFAULT_WINDOW);
    let selected = catalog[0]["id"].as_str().context("model id")?;
    assert_eq!(
        store.select(Some(selected)).await?.model.context_window,
        8192
    );
    store
        .configure(json!({"type":"refresh","id":saved[0]["id"]}))
        .await?;
    assert_eq!(
        store.select(Some(selected)).await?.model.context_window,
        16384
    );
    assert_eq!(
        store.select(None).await?.model.context_window,
        WINDOWS["gpt-4o"]
    );
    assert_eq!(endpoint.requests(), 2);
    Ok(())
}
