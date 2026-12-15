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
async fn only_implicit_selection_skips_invalid_connections_and_cached_models() -> Result<()> {
    let home = tempfile::tempdir()?;
    let store = Connections::new(home.path().join("connections.json"));
    let bad_id = Uuid::new_v4();
    let bad = json!({
        "id":bad_id,
        "connection":{"name":"Broken","baseUrl":"http://remote.invalid","apiKey":"fixture","model":"a"}
    });
    storage::save(&store.path, &json!([bad])).await?;
    assert!(!store.available().await?);
    assert!(store.catalog().await?.is_empty());
    assert!(store.select(None).await.is_err());

    let good = json!({
        "id":Uuid::new_v4(),
        "connection":{"name":"Working","baseUrl":"https://example.invalid","apiKey":"fixture"},
        "models":["bad\nname","a"]
    });
    storage::save(&store.path, &json!([bad, good])).await?;
    assert!(store.available().await?);
    let catalog = store.catalog().await?;
    assert_eq!(catalog.len(), 1);
    assert_eq!(catalog[0]["isDefault"], true);
    assert_eq!(catalog[0]["label"], "Working · a");
    assert_eq!(store.select(None).await?.id, catalog[0]["id"]);
    assert!(store.select(Some(&bad_id.to_string())).await.is_err());
    assert_eq!(store.configure(json!({"type":"list"})).await?.len(), 2);
    Ok(())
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
async fn replacing_an_upstream_invalidates_old_bindings_even_for_the_same_model() -> Result<()> {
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
    assert_eq!(store.catalog().await?[0]["id"], original.to_string());
    let next = endpoint.connection("Second");
    let save = json!({"type":"save","connection":endpoint.connection("old")});
    assert_eq!(store.configure(save).await, Err(Error::Rejected));
    assert_eq!(endpoint.requests(), 1);
    assert_eq!(store.select(None).await?.model.name, "Old");

    let replace = json!({"type":"save","connection":next,"replaceId":original});
    let entries = store.configure(replace.clone()).await?;
    assert_eq!(entries.len(), 1);
    assert_ne!(entries[0]["id"], original.to_string());
    assert_eq!(store.configure(replace).await, Err(Error::Rejected));
    assert_eq!(endpoint.requests(), 2);
    let catalog = store.catalog().await?;
    assert_eq!(catalog.len(), 1);
    assert_eq!(catalog[0]["label"], "Second · same");
    assert!(store.select(Some(&original.to_string())).await.is_err());
    assert_eq!(store.select(None).await?.model.name, "Second");
    Ok(())
}

#[tokio::test]
async fn a_failed_replacement_preserves_the_working_key_and_model_list() -> Result<()> {
    let home = tempfile::tempdir()?;
    let store = Connections::new(home.path().join("connections.json"));
    let endpoint = Endpoint::new(vec![
        page(&["a", "b"]),
        StatusCode::UNAUTHORIZED.into_response(),
    ])
    .await?;
    let connection = endpoint.connection("Existing");
    let saved = store
        .configure(json!({"type":"save","connection":connection}))
        .await?;
    let before = tokio::fs::read(&store.path).await?;
    let failed = store
        .configure(json!({
            "type":"save", "connection":connection, "replaceId":saved[0]["id"]
        }))
        .await;
    assert_eq!(failed, Err(Error::Failed));
    assert_eq!(tokio::fs::read(&store.path).await?, before);
    assert_eq!(store.catalog().await?.len(), 2);
    assert_eq!(store.select(None).await?.model.id, "a");
    Ok(())
}

#[tokio::test]
async fn concurrent_saves_with_the_same_name_never_overwrite_the_winner() -> Result<()> {
    let home = tempfile::tempdir()?;
    let store = Connections::new(home.path().join("connections.json"));
    let endpoint = Endpoint::new(vec![page(&["a"]), page(&["b"])]).await?;
    let (one, two) = tokio::join!(
        store.configure(json!({"type":"save","connection":endpoint.connection("First")})),
        store.configure(json!({"type":"save","connection":endpoint.connection("first")}))
    );
    let ((Ok(winner), Err(Error::Rejected)) | (Err(Error::Rejected), Ok(winner))) = (one, two)
    else {
        anyhow::bail!("expected exactly one successful save");
    };
    assert_eq!(winner.len(), 1);
    assert_eq!(store.configure(json!({"type":"list"})).await?, winner);
    Ok(())
}

#[tokio::test]
async fn duplicate_remote_names_are_bound_to_their_own_provider_and_key() -> Result<()> {
    let home = tempfile::tempdir()?;
    let store = Connections::new(home.path().join("connections.json"));
    let old = Uuid::new_v4();
    let legacy =
        json!({"name":"A · B","baseUrl":"https://a.test","model":"same","apiKey":"first-key"});
    storage::save(&store.path, &json!([{"id":old,"connection":legacy}])).await?;
    let new = json!({"name":"B","baseUrl":"https://b.test","model":"same","additionalModels":["other"],"api":"deepseek","apiKey":"second-key"});
    let rows = store
        .configure(json!({"type":"save","connection":new}))
        .await?;
    assert_eq!(rows[0]["api"], "openai-completions");
    assert_eq!(rows[1]["api"], "deepseek");
    assert!(!json!(rows).to_string().contains("-key"));
    let store = Connections::new(store.path.clone());
    let models = store.catalog().await?;
    assert_eq!(models.len(), 3);
    assert_eq!(models[0]["metadata"]["connectionName"], "A · B");
    assert_eq!(models[1]["metadata"]["connectionId"], rows[1]["id"]);
    assert_eq!(models[1]["metadata"]["remoteModelId"], "same");
    assert_eq!(models[2]["label"], "B · other");
    assert_ne!(models[0]["id"], models[1]["id"]);
    let target = store.select(models[1]["id"].as_str()).await?;
    assert_eq!(target.model.base_url, "https://b.test");
    assert_eq!(target.model.api, "openai-completions");
    assert_eq!(target.model.provider, "deepseek");
    assert_eq!(target.key.expose_secret(), "second-key");
    let other = store.select(Some(&old.to_string())).await?;
    assert_eq!(other.key.expose_secret(), "first-key");
    let update = store
        .configure(json!({"type":"save","connection":new,"replaceId":rows[1]["id"]}))
        .await?;
    assert_eq!(update[0], rows[0]);
    assert!(store.select(Some(&target.id)).await.is_err());
    store.configure(json!({"type":"delete","id":old})).await?;
    assert!(store.select(Some(&old.to_string())).await.is_err());
    assert_eq!(store.select(None).await?.model.name, "B");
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
        .configure(json!({"type":"save","connection":manual,"replaceId":saved[0]["id"]}))
        .await?;
    assert_eq!(connections[0]["models"], json!(["entered-by-user"]));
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

mod transports;

#[tokio::test]
async fn deepseek_dialect_keeps_native_thinking_on_a_custom_gateway() -> Result<()> {
    let root = tempfile::tempdir()?;
    let store = Connections::new(root.path().join("config"));
    let url = "https://gateway.example.org/v1";
    store.configure(json!({"type":"save","connection":{
        "name":"Proxy","api":"deepseek","baseUrl":url,"apiKey":"test-key","model":"deepseek-v4-pro"
    }})).await?;
    let rows = store.catalog().await?;
    let options = rows[0]["thinkingOptions"]
        .as_array()
        .context("DeepSeek levels")?;
    assert!(options.iter().any(|option| option["id"] == "max"));
    assert!(options.iter().any(|option| option["id"] == "off"));
    let mut selected = store.select(rows[0]["id"].as_str()).await?;
    thinking::configure(&mut selected.model, Some("max"))?;
    assert_eq!(selected.model.base_url, url);
    assert_eq!(
        selected.model.compat.context("format")?["thinkingFormat"],
        "deepseek"
    );
    Ok(())
}
