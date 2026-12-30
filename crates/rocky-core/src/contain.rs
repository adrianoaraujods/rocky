//! Keeping a bug in reading one file, a panic, from ending the whole app.
//! Panics unwind in the desktop app and the server; on wasm32 they abort, and
//! nothing here can help.
//!
//! What was being done is dropped, so callers contain only what leaves nothing
//! half done. The panic hook has said what went wrong.

use std::future::{Future, poll_fn};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::pin::pin;
use std::task::Poll;

/// What `read` gives, or `None` when it panics.
pub(crate) fn contained<T>(read: impl FnOnce() -> T) -> Option<T> {
    catch_unwind(AssertUnwindSafe(read)).ok()
}

/// What `work` comes to, or `None` when it panics.
pub(crate) async fn contained_async<T>(work: impl Future<Output = T>) -> Option<T> {
    let mut work = pin!(work);
    poll_fn(|context| match contained(|| work.as_mut().poll(context)) {
        Some(Poll::Pending) => Poll::Pending,
        Some(Poll::Ready(done)) => Poll::Ready(Some(done)),
        None => Poll::Ready(None),
    })
    .await
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::{contained, contained_async};

    fn bug() -> u8 {
        panic!("a bug in a parser")
    }

    #[test]
    fn a_panic_in_reading_one_file_is_contained() {
        assert_eq!(contained(|| 1), Some(1));
        assert_eq!(contained(bug), None);
        assert_eq!(pollster::block_on(contained_async(async { 1 })), Some(1));
        assert_eq!(pollster::block_on(contained_async(async { bug() })), None);
    }
}
