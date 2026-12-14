//! "Reading conversation… 42%": what a local turn is doing before its
//! first output. llama.cpp says nothing to the client while it reads a
//! long prompt (minutes after the slot lost the chat), so the monitor
//! polls `GET /slots` (see `slot_http`) while a turn holds the awake model
//! and the chat shows the count.

use std::{
    sync::{atomic::Ordering, Arc},
    time::{Duration, Instant},
};

use serde::Serialize;

use super::{runtime::Runtime, slot_http, Manager};

/// Poll spacing while a turn is running. A `/slots` read is answered even
/// mid-decode and costs one small JSON object.
pub(super) const PROGRESS_EVERY: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReadingStage {
    /// Weights loading (first start or waking from idle sleep).
    Loading,
    /// A saved chat is being put back into the model's memory.
    Restoring,
    /// The model is reading the conversation.
    Reading,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingProgress {
    pub stage: ReadingStage,
    /// Prompt tokens read (reused + newly read) so far.
    pub read: u32,
    /// Expected prompt size when known (filled in by the caller).
    pub total: Option<u32>,
}

impl ReadingProgress {
    pub fn stage(stage: ReadingStage) -> Self {
        Self {
            stage,
            read: 0,
            total: None,
        }
    }
}

impl Manager {
    /// What `session`'s local turn is waiting on, if it holds the model.
    /// With overlapping turns the single slot's progress is shown to each.
    pub fn reading_progress(&self, session: &str) -> Option<ReadingProgress> {
        let runtime = self.with_live_server(|s| Arc::clone(&s.runtime))?;
        if !runtime.has_turn_for(session) {
            return None;
        }
        progress_for(&runtime, self.waking.load(Ordering::SeqCst) > 0)
    }
}

/// Stage for a server one of whose turns is waiting.
pub(super) fn progress_for(runtime: &Runtime, waking: bool) -> Option<ReadingProgress> {
    if waking || runtime.is_sleeping() {
        return Some(ReadingProgress::stage(ReadingStage::Loading));
    }
    if runtime.restoring.load(Ordering::SeqCst) {
        return Some(ReadingProgress::stage(ReadingStage::Restoring));
    }
    runtime.reading().map(|read| ReadingProgress {
        stage: ReadingStage::Reading,
        read,
        total: None,
    })
}

/// Monitor side: between `/props` probes, refresh reading progress every
/// [`PROGRESS_EVERY`] while a turn holds the awake model. Returns `true`
/// when the server was stopped.
pub(super) fn watch_turns(
    client: &reqwest::blocking::Client,
    endpoint: &str,
    token: &str,
    runtime: &Runtime,
    total: Duration,
) -> bool {
    let deadline = Instant::now() + total;
    while Instant::now() < deadline {
        if runtime.stop.load(Ordering::SeqCst) {
            return true;
        }
        // Never poll a sleeping model: `/slots` would wake it.
        if runtime.active_turns() > 0 && !runtime.is_sleeping() {
            let reading = slot_http::fetch_slots(client, endpoint, token)
                .ok()
                .and_then(|slot| slot.reading());
            if runtime.active_turns() > 0 {
                runtime.set_reading(reading);
            }
        } else {
            runtime.set_reading(None);
        }
        let step_until = Instant::now() + PROGRESS_EVERY;
        while Instant::now() < step_until.min(deadline) {
            if runtime.stop.load(Ordering::SeqCst) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    runtime.stop.load(Ordering::SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_llm::manager::runtime::PropsSnapshot;

    #[test]
    fn maps_runtime_state_to_stage() {
        let runtime = Runtime::default();
        assert_eq!(progress_for(&runtime, false), None, "nothing to show yet");
        assert_eq!(
            progress_for(&runtime, true).unwrap().stage,
            ReadingStage::Loading
        );
        runtime.restoring.store(true, Ordering::SeqCst);
        assert_eq!(
            progress_for(&runtime, false).unwrap().stage,
            ReadingStage::Restoring
        );
        runtime.restoring.store(false, Ordering::SeqCst);
        runtime.set_reading(Some(4096));
        assert_eq!(
            progress_for(&runtime, false),
            Some(ReadingProgress {
                stage: ReadingStage::Reading,
                read: 4096,
                total: None
            })
        );
        // Sleep observed: the read is gone and the model must load again.
        runtime.record(&PropsSnapshot {
            is_sleeping: true,
            n_ctx: None,
        });
        assert_eq!(runtime.reading(), None);
        assert_eq!(
            progress_for(&runtime, false).unwrap().stage,
            ReadingStage::Loading
        );
    }
}
