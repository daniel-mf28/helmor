//! Background threads attached to one running server: the first-load
//! warmup and the monitor that watches health + sleep state and keeps
//! the model awake while coding turns hold a lease.
//!
//! Endpoint choice matters (llama.cpp b13171 `server-context.cpp`):
//! `/props`, `/health`, `/v1/models` and `/metrics` are answered without
//! waking a sleeping model and without resetting the idle timer, so the
//! monitor can poll `/props` forever without keeping a big model loaded.
//! `/lora-adapters` is a real queued task: it resets the idle timer (and
//! wakes a sleeping model) without touching the chat's KV cache — that's
//! the keep-alive used while a turn is running.

use std::{
    sync::{atomic::Ordering, Arc, Mutex},
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use serde_json::json;

use super::{
    super::{API_MODEL, WARMUP_TIMEOUT},
    progress,
    runtime::{PropsSnapshot, Runtime},
};

pub(super) const MONITOR_INTERVAL: Duration = Duration::from_secs(15);
/// Keep-alive spacing while a chat holds the server. The shortest idle
/// setting is 2 minutes, so once a minute is plenty; a ping sent during
/// prompt processing just queues, and frequent ones measurably slowed it.
const KEEPALIVE_EVERY: Duration = Duration::from_secs(60);
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const KEEPALIVE_TIMEOUT: Duration = Duration::from_secs(2);
/// Prefix of monitor-written errors, so a recovery only clears its own.
pub(super) const UNRESPONSIVE_PREFIX: &str = "Local LLM unresponsive";

pub(super) fn client(timeout: Duration) -> Result<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .timeout(timeout)
        .no_proxy()
        .build()
        .context("build Local LLM HTTP client")
}

/// `GET /props` — never wakes the model, never counts as activity.
pub(super) fn probe_props(
    client: &reqwest::blocking::Client,
    endpoint: &str,
    token: &str,
) -> Result<PropsSnapshot> {
    let response = client
        .get(format!("{endpoint}/props"))
        .bearer_auth(token)
        .send()?;
    if !response.status().is_success() {
        anyhow::bail!("HTTP {}", response.status());
    }
    let body: serde_json::Value = response.json()?;
    Ok(PropsSnapshot::parse(&body))
}

/// A queued no-op task: resets the idle timer, wakes a sleeping model,
/// leaves the chat cache alone. Blocks until the model is awake.
pub(super) fn touch(client: &reqwest::blocking::Client, endpoint: &str, token: &str) -> Result<()> {
    let response = client
        .get(format!("{endpoint}/lora-adapters"))
        .bearer_auth(token)
        .send()?;
    if !response.status().is_success() {
        anyhow::bail!("HTTP {}", response.status());
    }
    Ok(())
}

/// Ask a sleeping model to reload, without blocking the caller.
pub(super) fn spawn_wake(endpoint: String, token: String, timeout: Duration) {
    std::thread::Builder::new()
        .name("local-llm-wake".to_string())
        .spawn(move || {
            let started = Instant::now();
            let result = client(timeout).and_then(|c| touch(&c, &endpoint, &token));
            match result {
                Ok(()) => tracing::info!(
                    duration_ms = started.elapsed().as_millis() as u64,
                    "Local LLM woke from idle sleep"
                ),
                Err(error) => tracing::warn!(error = %error, "Local LLM wake request failed"),
            }
        })
        .ok();
}

/// Watch one server until it's dropped: refresh sleep state + live
/// context, flag a wedged server, and keep the model awake while any
/// coding turn holds a lease.
pub(super) fn spawn_monitor(
    endpoint: String,
    token: String,
    runtime: Arc<Runtime>,
    last_error: Arc<Mutex<Option<String>>>,
) {
    std::thread::Builder::new()
        .name("local-llm-monitor".to_string())
        .spawn(move || {
            let Ok(probe_client) = client(PROBE_TIMEOUT) else {
                return;
            };
            let Ok(keepalive_client) = client(KEEPALIVE_TIMEOUT) else {
                return;
            };
            // Two strikes: one hiccup shouldn't repaint the status.
            let mut consecutive_failures = 0u32;
            let mut last_keepalive: Option<Instant> = None;
            loop {
                if runtime.stop.load(Ordering::SeqCst) {
                    return;
                }
                match probe_props(&probe_client, &endpoint, &token) {
                    Ok(snapshot) => {
                        consecutive_failures = 0;
                        runtime.record(&snapshot);
                        clear_own_error(&last_error);
                        let due = last_keepalive.is_none_or(|at| at.elapsed() >= KEEPALIVE_EVERY);
                        if due && !snapshot.is_sleeping && runtime.active_turns() > 0 {
                            last_keepalive = Some(Instant::now());
                            if let Err(error) = touch(&keepalive_client, &endpoint, &token) {
                                tracing::debug!(error = %error, "Local LLM keep-alive failed");
                            }
                        }
                    }
                    Err(error) => {
                        consecutive_failures += 1;
                        if consecutive_failures >= 2 {
                            if is_connect_error(&error) {
                                tracing::info!("Local LLM monitor: server gone, exiting");
                                return;
                            }
                            tracing::warn!(error = %error, "Local LLM health probe failed");
                            *last_error.lock().unwrap_or_else(|p| p.into_inner()) =
                                Some(format!("{UNRESPONSIVE_PREFIX}: {error}"));
                        }
                    }
                }
                if progress::watch_turns(
                    &probe_client,
                    &endpoint,
                    &token,
                    &runtime,
                    MONITOR_INTERVAL,
                ) {
                    return;
                }
            }
        })
        .ok();
}

fn clear_own_error(last_error: &Mutex<Option<String>>) {
    let mut guard = last_error.lock().unwrap_or_else(|p| p.into_inner());
    if guard
        .as_deref()
        .is_some_and(|e| e.starts_with(UNRESPONSIVE_PREFIX))
    {
        *guard = None;
    }
}

fn is_connect_error(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<reqwest::Error>()
        .is_some_and(reqwest::Error::is_connect)
}

/// One-token request right after a cold start so the first real prompt
/// doesn't pay for graph setup. Failures write `last_error` so the UI
/// doesn't show Ready on a wedged server.
pub(super) fn spawn_warmup(
    endpoint: String,
    token: String,
    last_error: Arc<Mutex<Option<String>>>,
) {
    std::thread::Builder::new()
        .name("local-llm-warmup".to_string())
        .spawn(move || {
            let started = Instant::now();
            let client = match client(WARMUP_TIMEOUT) {
                Ok(c) => c,
                Err(error) => {
                    tracing::warn!(error = %error, "Local LLM warmup: build client failed");
                    *last_error.lock().unwrap_or_else(|p| p.into_inner()) =
                        Some(format!("Local LLM warmup client build failed: {error}"));
                    return;
                }
            };
            match client
                .post(format!("{endpoint}/v1/chat/completions"))
                .bearer_auth(token)
                .json(&json!({
                    "model": API_MODEL,
                    "messages": [
                        { "role": "user", "content": "ping" }
                    ],
                    "temperature": 0.0,
                    "max_tokens": 1
                }))
                .send()
            {
                Ok(response) if response.status().is_success() => {
                    tracing::info!(
                        duration_ms = started.elapsed().as_millis() as u64,
                        "Local LLM warmup completed"
                    );
                }
                Ok(response) => {
                    let status = response.status();
                    let body_preview = response
                        .text()
                        .ok()
                        .map(|b| crate::local_llm::text::truncate_middle(&b, 240))
                        .unwrap_or_default();
                    let msg = if body_preview.is_empty() {
                        format!("Local LLM warmup returned HTTP {status}")
                    } else {
                        format!("Local LLM warmup returned HTTP {status} — {body_preview}")
                    };
                    tracing::warn!(%status, body = %body_preview, "Local LLM warmup non-2xx");
                    *last_error.lock().unwrap_or_else(|p| p.into_inner()) = Some(msg);
                }
                Err(error) => {
                    tracing::warn!(error = %error, "Local LLM warmup failed");
                    *last_error.lock().unwrap_or_else(|p| p.into_inner()) =
                        Some(format!("Local LLM warmup failed: {error}"));
                }
            }
        })
        .ok();
}
