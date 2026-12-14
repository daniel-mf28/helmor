//! Coding-turn side of the manager: reserve a server, wait (bounded,
//! cancellable) until its model is in memory — waking it from idle sleep
//! if needed — and hand back the endpoint together with the reservation.

use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Arc,
};

use anyhow::Result;

use super::super::ready::{self, Probe};
use super::{runtime::Runtime, AgentEndpoint, Manager, TurnLease};

/// Endpoint + the reservation that keeps it valid. Hold `lease` until
/// the turn's stream ends; dropping it (error, cancel, done) releases it.
#[derive(Debug)]
pub struct AgentReservation {
    pub endpoint: AgentEndpoint,
    pub lease: TurnLease,
    /// The turn's model pick changed the saved active model (the caller
    /// should tell the UI).
    pub model_changed: bool,
}

impl Manager {
    /// Reserve the local model for a coding turn. `requested_model` is a
    /// specific GGUF picked in the composer (`None` = the saved model). A
    /// different model while other turns run is refused with a clear
    /// message; Stop while loading surfaces as [`super::super::StartCancelled`].
    pub fn reserve_for_turn(
        &self,
        cancel: &AtomicBool,
        requested_model: Option<&str>,
    ) -> Result<AgentReservation> {
        self.reserve_for_session_turn(cancel, requested_model, None)
    }

    /// [`Self::reserve_for_turn`] for Helmor session `session`: also
    /// attributes reading progress to it and, with chat state on disk,
    /// saves the chat it takes the slot from and restores its own state.
    pub fn reserve_for_session_turn(
        &self,
        cancel: &AtomicBool,
        requested_model: Option<&str>,
        session: Option<&str>,
    ) -> Result<AgentReservation> {
        let granted = self.grant_turn(requested_model, session)?;
        if cancel.load(Ordering::SeqCst) {
            return Err(super::super::StartCancelled.into());
        }
        self.drain_background(&granted.runtime, cancel)?;
        self.wait_until_awake(&granted.runtime, &granted.endpoint, &granted.token, cancel)?;
        self.prepare_chat_state(&granted, session, cancel)?;
        Ok(AgentReservation {
            endpoint: AgentEndpoint {
                url: granted.endpoint,
                token: granted.token,
                context_tokens: granted.config.context_tokens,
            },
            lease: granted.lease,
            model_changed: granted.model_changed,
        })
    }

    /// Poll `/props` until the reserved server's model is loaded. A
    /// sleeping model is asked to wake once; meanwhile status reads
    /// Loading. If the reserved server is replaced or dies, stop waiting.
    fn wait_until_awake(
        &self,
        runtime: &Arc<Runtime>,
        endpoint: &str,
        token: &str,
        cancel: &AtomicBool,
    ) -> Result<()> {
        let mut wake = WakeGuard::new(&self.waking);
        ready::wait_until_ready(
            || {
                let same = self
                    .with_live_server(|s| Arc::ptr_eq(&s.runtime, runtime))
                    .unwrap_or(false);
                if !same {
                    return Probe::Dead("the model server was stopped".to_string());
                }
                match self.host.probe(endpoint, token) {
                    Ok(snapshot) => {
                        runtime.record(&snapshot);
                        if !snapshot.is_sleeping {
                            return Probe::Ready;
                        }
                        if wake.begin() {
                            self.host.wake(endpoint, token);
                        }
                        Probe::Loading("waking from idle sleep".to_string())
                    }
                    Err(error) => Probe::Loading(error.to_string()),
                }
            },
            cancel,
            ready::READY_TIMEOUT,
            ready::READY_POLL_INTERVAL,
        )
    }

    /// `true` only when a fresh `/props` says the model is in memory.
    /// Background work (titles) uses this so it never wakes a big model.
    pub(in super::super) fn is_awake_now(&self) -> bool {
        let Some((url, token, runtime)) = self.with_live_server(|s| {
            (
                s.endpoint(),
                s.instance.token.clone(),
                Arc::clone(&s.runtime),
            )
        }) else {
            return false;
        };
        match self.host.probe(&url, &token) {
            Ok(snapshot) => {
                runtime.record(&snapshot);
                !snapshot.is_sleeping
            }
            Err(_) => false,
        }
    }
}

/// Counts this caller in `waking` from the first wake request until it
/// returns, so status reads Loading rather than Sleeping meanwhile.
pub(super) struct WakeGuard<'a> {
    waking: &'a AtomicU32,
    active: bool,
}

impl<'a> WakeGuard<'a> {
    pub fn new(waking: &'a AtomicU32) -> Self {
        Self {
            waking,
            active: false,
        }
    }

    /// `true` the first time — the caller should send the wake request.
    pub fn begin(&mut self) -> bool {
        if self.active {
            return false;
        }
        self.active = true;
        self.waking.fetch_add(1, Ordering::SeqCst);
        true
    }
}

impl Drop for WakeGuard<'_> {
    fn drop(&mut self) {
        if self.active {
            self.waking.fetch_sub(1, Ordering::SeqCst);
        }
    }
}
