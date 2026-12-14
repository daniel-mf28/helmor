//! llama.cpp's slot endpoints (b13171 `server-context.cpp`).
//!
//! `GET /slots` (on by default; `--no-slots` disables) is a high-priority
//! queued task that is also answered DURING a prompt decode (SLOT_GET is
//! allowed while the server yields), so it reports reading progress live:
//! `n_prompt_tokens_cache` reused + `n_prompt_tokens_processed` read so
//! far, `next_token[0].n_decoded` 0 until the first output token. It is
//! NOT free while the model sleeps: like any queued task it wakes the
//! model and resets the idle timer, so it's only polled while a coding
//! turn holds the (awake) model.
//!
//! `POST /slots/0?action=save|restore` (needs `--slot-save-path`) write /
//! read the slot's state as a file; both wait while the slot is busy.

use anyhow::Result;
use serde_json::{json, Value};

/// Slot 0 as `GET /slots` reports it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct SlotSnapshot {
    pub processing: bool,
    /// Tokens in the slot's cache (while reading: the batch in flight too).
    pub tokens: u32,
    /// Prompt tokens reused + read so far in the current request.
    pub read: u32,
    /// Output tokens generated so far in the current request.
    pub decoded: u32,
}

impl SlotSnapshot {
    pub fn parse(body: &Value) -> Option<Self> {
        let slot = body.as_array()?.first()?;
        let n = |v: &Value| v.as_u64().and_then(|n| u32::try_from(n).ok()).unwrap_or(0);
        Some(Self {
            processing: slot["is_processing"].as_bool()?,
            tokens: n(&slot["n_prompt_tokens"]),
            read: n(&slot["n_prompt_tokens_cache"]) + n(&slot["n_prompt_tokens_processed"]),
            decoded: n(&slot["next_token"][0]["n_decoded"]),
        })
    }

    /// Tokens read so far while the prompt is still being read; `None`
    /// once output started or when idle.
    pub fn reading(&self) -> Option<u32> {
        (self.processing && self.decoded == 0).then_some(self.read)
    }
}

/// Result of a save / restore.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct SlotIo {
    pub tokens: u32,
    pub bytes: u64,
}

impl SlotIo {
    pub fn parse(body: &Value) -> Self {
        let first = |keys: [&str; 2]| keys.iter().find_map(|k| body[*k].as_u64()).unwrap_or(0);
        Self {
            tokens: u32::try_from(first(["n_saved", "n_restored"])).unwrap_or(u32::MAX),
            bytes: first(["n_written", "n_read"]),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SlotAction {
    Save,
    Restore,
}

pub(super) fn fetch_slots(
    client: &reqwest::blocking::Client,
    endpoint: &str,
    token: &str,
) -> Result<SlotSnapshot> {
    let response = client
        .get(format!("{endpoint}/slots"))
        .bearer_auth(token)
        .send()?;
    if !response.status().is_success() {
        anyhow::bail!("HTTP {}", response.status());
    }
    let body: Value = response.json()?;
    SlotSnapshot::parse(&body).ok_or_else(|| anyhow::anyhow!("unexpected /slots reply"))
}

pub(super) fn slot_action(
    client: &reqwest::blocking::Client,
    endpoint: &str,
    token: &str,
    action: SlotAction,
    filename: &str,
) -> Result<SlotIo> {
    let action = match action {
        SlotAction::Save => "save",
        SlotAction::Restore => "restore",
    };
    let response = client
        .post(format!("{endpoint}/slots/0?action={action}"))
        .bearer_auth(token)
        .json(&json!({ "filename": filename }))
        .send()?;
    let status = response.status();
    let body: Value = response.json().unwrap_or(Value::Null);
    if !status.is_success() {
        let message = body["error"]["message"].as_str().unwrap_or("");
        anyhow::bail!("slot {action} failed: HTTP {status} {message}");
    }
    Ok(SlotIo::parse(&body))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Shapes captured from the b13171 binary (progress/probe_slots.log).
    #[test]
    fn reading_then_generating_then_idle() {
        let reading = SlotSnapshot::parse(&json!([{
            "id": 0, "is_processing": true, "n_prompt_tokens": 2304,
            "n_prompt_tokens_processed": 2176, "n_prompt_tokens_cache": 100,
            "next_token": [{ "n_decoded": 0 }]
        }]))
        .unwrap();
        assert_eq!(reading.reading(), Some(2276));
        let generating = SlotSnapshot::parse(&json!([{
            "id": 0, "is_processing": true, "n_prompt_tokens": 6438,
            "n_prompt_tokens_processed": 6437, "n_prompt_tokens_cache": 0,
            "next_token": [{ "n_decoded": 1 }]
        }]))
        .unwrap();
        assert_eq!(generating.reading(), None);
        let idle = SlotSnapshot::parse(&json!([{
            "id": 0, "is_processing": false, "n_prompt_tokens": 6439,
            "n_prompt_tokens_processed": 0, "next_token": [{ "n_decoded": 3 }]
        }]))
        .unwrap();
        assert_eq!(idle.reading(), None);
        assert_eq!(idle.tokens, 6439);
        // Fresh server: no previous task, no counters at all.
        let fresh = SlotSnapshot::parse(&json!([{ "id": 0, "is_processing": false }])).unwrap();
        assert_eq!(fresh, SlotSnapshot::default());
        assert!(SlotSnapshot::parse(&json!({ "error": "x" })).is_none());
    }

    #[test]
    fn parses_save_and_restore_replies() {
        let saved = SlotIo::parse(&json!({ "n_saved": 6439, "n_written": 79_226_084 }));
        assert_eq!((saved.tokens, saved.bytes), (6439, 79_226_084));
        let restored = SlotIo::parse(&json!({ "n_restored": 6439, "n_read": 79_226_084 }));
        assert_eq!((restored.tokens, restored.bytes), (6439, 79_226_084));
    }
}
