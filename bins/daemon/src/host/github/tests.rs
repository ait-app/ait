use axum::Router;
use axum::body::Body;
use axum::http::{StatusCode, header};
use futures_util::stream;
use tokio::net::TcpListener;

use super::*;

fn pool() -> GithubPool {
    GithubPool(client().no_proxy().build().unwrap())
}

fn request(listener: &TcpListener) -> Request<Bytes> {
    Request::get(format!("http://{}/", listener.local_addr().unwrap()))
        .body(Bytes::new())
        .unwrap()
}

#[tokio::test]
async fn returns_redirect_and_response_headers_to_octocrab() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = request(&listener);
    let router = Router::new().fallback(|| async {
        (
            StatusCode::FOUND,
            [("location", "/storage"), ("x-ratelimit-remaining", "41")],
            "redirect",
        )
    });
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let response = pool().send(request, 8).await.unwrap();
    assert_eq!(response.status(), StatusCode::FOUND);
    assert_eq!(response.headers()[header::LOCATION], "/storage");
    assert_eq!(response.headers()["x-ratelimit-remaining"], "41");
    assert_eq!(response.body(), "redirect");
}

#[tokio::test]
async fn bounds_streamed_bodies_even_without_a_declared_length() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = request(&listener);
    let router = Router::new().fallback(|| async {
        Body::from_stream(stream::iter([Ok::<_, std::io::Error>("abc"), Ok("def")]))
    });
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let pool = pool();
    let response = pool.send(request.clone(), 6).await.unwrap();
    assert_eq!(response.body(), "abcdef");
    assert!(matches!(
        pool.send(request, 5).await,
        Err(TransportError::TooLarge)
    ));
}

#[tokio::test]
async fn disconnected_peer_is_unavailable() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = request(&listener);
    tokio::spawn(async move { drop(listener.accept().await.unwrap()) });
    assert!(matches!(
        pool().send(request, 128).await,
        Err(TransportError::Unavailable)
    ));
}
