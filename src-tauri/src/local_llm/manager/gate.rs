//! One-at-a-time gate for slot file I/O on a server instance: a turn-end
//! save, a turn-start restore, and a restart's kill never overlap. A
//! next turn waits for an in-flight save; a restart's save waits (bounded) too.

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Condvar, Mutex,
    },
    time::{Duration, Instant},
};

#[derive(Debug, Default)]
pub(super) struct IoGate {
    busy: Mutex<bool>,
    freed: Condvar,
}

/// Held while slot I/O runs; frees the gate on drop.
pub(super) struct IoTicket<'a>(&'a IoGate);

impl Drop for IoTicket<'_> {
    fn drop(&mut self) {
        *self.0.busy.lock().unwrap_or_else(|p| p.into_inner()) = false;
        self.0.freed.notify_all();
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Wait {
    TimedOut,
    Cancelled,
}

impl IoGate {
    /// Take the gate, waiting up to `limit`. `cancel` (Stop) ends the wait.
    pub fn acquire(
        &self,
        limit: Duration,
        cancel: Option<&AtomicBool>,
    ) -> Result<IoTicket<'_>, Wait> {
        let deadline = Instant::now() + limit;
        let mut busy = self.busy.lock().unwrap_or_else(|p| p.into_inner());
        while *busy {
            if cancel.is_some_and(|c| c.load(Ordering::SeqCst)) {
                return Err(Wait::Cancelled);
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(Wait::TimedOut);
            }
            let step = (deadline - now).min(Duration::from_millis(100));
            busy = self
                .freed
                .wait_timeout(busy, step)
                .unwrap_or_else(|p| p.into_inner())
                .0;
        }
        *busy = true;
        Ok(IoTicket(self))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn second_caller_waits_then_proceeds() {
        let gate = Arc::new(IoGate::default());
        let first = gate.acquire(Duration::from_secs(1), None).unwrap();
        assert_eq!(
            gate.acquire(Duration::from_millis(50), None).err(),
            Some(Wait::TimedOut)
        );
        let waiter = {
            let gate = Arc::clone(&gate);
            std::thread::spawn(move || gate.acquire(Duration::from_secs(5), None).is_ok())
        };
        std::thread::sleep(Duration::from_millis(50));
        drop(first);
        assert!(waiter.join().unwrap());
    }

    #[test]
    fn cancel_ends_the_wait() {
        let gate = IoGate::default();
        let _held = gate.acquire(Duration::from_secs(1), None).unwrap();
        let cancel = AtomicBool::new(true);
        assert_eq!(
            gate.acquire(Duration::from_secs(5), Some(&cancel)).err(),
            Some(Wait::Cancelled)
        );
    }
}
