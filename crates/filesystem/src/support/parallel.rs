//! Scoped data parallelism for CPU-bound per-item work inside one blocking job.

use std::num::NonZeroUsize;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Most threads one call starts, leaving cores to the rest of the Host.
const MAX_WORKERS: usize = 8;

/// Apply `work` to every item and return the results in item order.
///
/// Items are claimed one at a time by up to [`MAX_WORKERS`] scoped threads, so uneven items
/// balance across them; a single item, or a single core, runs on the calling thread.
///
/// # Panics
/// Resumes a panic raised by `work` on the calling thread.
pub(crate) fn map<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let workers = std::thread::available_parallelism()
        .map_or(1, NonZeroUsize::get)
        .min(MAX_WORKERS)
        .min(items.len());
    if workers <= 1 {
        return items.iter().map(work).collect();
    }
    let next = AtomicUsize::new(0);
    let (next, work) = (&next, &work);
    let finished = std::thread::scope(|scope| {
        let handles = (0..workers)
            .map(|_| {
                scope.spawn(move || {
                    let mut done = Vec::new();
                    loop {
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(item) = items.get(index) else {
                            break done;
                        };
                        done.push((index, work(item)));
                    }
                })
            })
            .collect::<Vec<_>>();
        handles
            .into_iter()
            .flat_map(|handle| {
                handle
                    .join()
                    .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
            })
            .collect::<Vec<_>>()
    });
    let mut slots = std::iter::repeat_with(|| None)
        .take(items.len())
        .collect::<Vec<_>>();
    for (index, result) in finished {
        slots[index] = Some(result);
    }
    slots
        .into_iter()
        .map(|slot| slot.expect("Every item is claimed by exactly one worker"))
        .collect()
}

#[cfg(test)]
mod tests;
