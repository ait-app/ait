use std::time::Duration;

use tokio::sync::{mpsc, oneshot, watch};

use super::links::Grant;
use crate::{Center, Error, desktop::IceServer};

type Reply = oneshot::Sender<Result<Vec<IceServer>, Error>>;
pub(crate) type Requests = mpsc::Sender<Reply>;
const CAPACITY: usize = 8;

pub(super) async fn serve<C: Center>(
    center: &C,
    mut grants: watch::Receiver<Option<Grant>>,
    active: &watch::Sender<Option<Requests>>,
) {
    loop {
        let grant = grants.borrow_and_update().clone();
        if let Some(grant) = grant {
            let (sender, requests) = mpsc::channel(CAPACITY);
            active.send_replace(Some(sender));
            tokio::select! {
                biased;
                changed = grants.changed() => if changed.is_err() { return; },
                () = serve_grant(center, &grant, requests) => return,
            }
        } else {
            active.send_replace(None);
            if grants.changed().await.is_err() {
                return;
            }
        }
    }
}

async fn serve_grant<C: Center>(center: &C, grant: &Grant, mut requests: mpsc::Receiver<Reply>) {
    while let Some(first) = requests.recv().await {
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            center.desktop_ice(&grant.tokens, grant.session),
        )
        .await
        .unwrap_or(Err(Error::Unavailable));
        // Share one response with callers already waiting on this generation. A subsequent
        // caller must reauthorize at the center, including when the Hub holds the lease.
        let queued = requests.len();
        for reply in std::iter::from_fn(|| requests.try_recv().ok()).take(queued) {
            let _ = reply.send(result.clone());
        }
        let _ = first.send(result);
    }
}
