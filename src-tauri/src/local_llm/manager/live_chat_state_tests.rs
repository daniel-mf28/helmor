//! Opt-in end-to-end check of reading progress + chat state on disk
//! against a real `llama-server` and a small GGUF (same env as
//! `live_tests`):
//!
//! ```sh
//! HELMOR_LLAMA_SERVER_BIN_PATH=/path/to/llama-server \
//! HELMOR_TEST_GGUF=/path/to/small.gguf \
//! cargo test --lib local_llm::manager::live_chat_state_tests -- --ignored --nocapture
//! ```
//!
//! A long chat → turn end (nothing written) → explicit Stop (saves, then
//! kills) → relaunched server (empty slot) → same chat continues: the
//! restore must make llama.cpp reuse the conversation instead of
//! re-reading it.

use std::{
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use serde_json::{json, Value};

use super::super::settings::mutate_settings;
use super::{AgentEndpoint, Manager};

const SESSION: &str = "live-chat-a";

fn messages(extra_turn: bool) -> Value {
    let file: Vec<String> = (0..900)
        .map(|i| format!("fn f{i}() {{ return {i}; }}"))
        .collect();
    let mut msgs = vec![
        json!({ "role": "user", "content": format!("Here is a file:\n{}", file.join("\n")) }),
        json!({ "role": "assistant", "content": "I read the file." }),
        json!({ "role": "user", "content": "Summarize it in one word." }),
    ];
    if extra_turn {
        msgs.push(json!({ "role": "assistant", "content": "Functions." }));
        msgs.push(json!({ "role": "user", "content": "Now one more word." }));
    }
    Value::Array(msgs)
}

/// One `/v1/messages` call (the route Claude Code uses). Returns
/// (reused, re-read, seconds).
fn chat(endpoint: &AgentEndpoint, extra_turn: bool) -> (u64, u64, f64) {
    let system: Vec<String> = (0..700)
        .map(|i| format!("Rule {i}: keep functions small and name things clearly."))
        .collect();
    let started = Instant::now();
    let body: Value = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(600))
        .no_proxy()
        .build()
        .unwrap()
        .post(format!("{}/v1/messages", endpoint.url))
        .bearer_auth(&endpoint.token)
        .header("anthropic-version", "2023-06-01")
        .json(&json!({
            "model": "helmor-local", "max_tokens": 4, "temperature": 0,
            "system": system.join(" "), "messages": messages(extra_turn),
        }))
        .send()
        .unwrap()
        .json()
        .unwrap();
    let usage = &body["usage"];
    (
        usage["cache_read_input_tokens"].as_u64().unwrap_or(0),
        usage["input_tokens"].as_u64().unwrap_or(0),
        started.elapsed().as_secs_f64(),
    )
}

fn wait_saved(dir: &std::path::Path) -> Duration {
    let started = Instant::now();
    while !dir.join(format!("{SESSION}.json")).exists() {
        assert!(started.elapsed() < Duration::from_secs(60), "never saved");
        std::thread::sleep(Duration::from_millis(50));
    }
    started.elapsed()
}

#[test]
#[ignore = "needs a real llama-server and GGUF (see module docs)"]
fn progress_and_restore_after_a_real_server_restart() {
    let Ok(model) = std::env::var("HELMOR_TEST_GGUF") else {
        panic!("set HELMOR_TEST_GGUF");
    };
    let _lock = crate::data_dir::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    let root = std::env::temp_dir().join(format!("helmor-live-state-{}", uuid::Uuid::new_v4()));
    std::env::set_var("HELMOR_DATA_DIR", root.display().to_string());
    crate::data_dir::ensure_directory_structure().unwrap();
    let conn = rusqlite::Connection::open(crate::data_dir::db_path().unwrap()).unwrap();
    crate::schema::ensure_schema(&conn).unwrap();
    drop(conn);
    crate::models::db::init_pools().unwrap();
    mutate_settings(|s| {
        s.enabled = true;
        s.model = model.clone();
        s.chat_state_on_disk = true;
        s.context_overrides
            .insert(super::super::custom_override_key(&model), 32_768);
        Ok(())
    })
    .unwrap();
    let state_dir = super::super::chat_state::dir().unwrap();

    let manager = Arc::new(Manager::default());
    let cancel = AtomicBool::new(false);
    let first = manager
        .reserve_for_session_turn(&cancel, None, Some(SESSION))
        .unwrap();

    // Sample progress the way the chat does while the long prompt is read.
    let done = Arc::new(AtomicBool::new(false));
    let max_read = Arc::new(AtomicU32::new(0));
    let sampler = {
        let (manager, done, max_read) = (manager.clone(), done.clone(), max_read.clone());
        std::thread::spawn(move || {
            let mut samples = Vec::new();
            while !done.load(Ordering::SeqCst) {
                if let Some(p) = manager.reading_progress(SESSION) {
                    samples.push(p.read);
                    max_read.fetch_max(p.read, Ordering::SeqCst);
                }
                std::thread::sleep(Duration::from_millis(300));
            }
            samples
        })
    };
    let long = chat(&first.endpoint, false);
    done.store(true, Ordering::SeqCst);
    let samples = sampler.join().unwrap();
    eprintln!("A-long reused/re-read/secs {long:?}; progress samples {samples:?}");
    assert!(long.1 > 4096, "prompt must be long enough to save");
    assert!(max_read.load(Ordering::SeqCst) > 0, "progress was visible");
    assert!(manager.reading_progress(SESSION).is_none() || !samples.is_empty());

    drop(first);
    std::thread::sleep(Duration::from_secs(1));
    assert!(
        !state_dir.join(format!("{SESSION}.json")).exists(),
        "a turn ending writes nothing"
    );
    // Explicit Stop: the idle chat is saved, then the process is killed.
    let stop_started = Instant::now();
    manager.stop();
    let save_wait = wait_saved(&state_dir);
    let bytes = std::fs::metadata(state_dir.join(format!("{SESSION}.bin")))
        .unwrap()
        .len();
    eprintln!(
        "saved {bytes} bytes; Stop took {:?} ({save_wait:?} more to see the file)",
        stop_started.elapsed()
    );

    // New server process: the slot is empty.
    manager.start().unwrap();
    let restore_started = Instant::now();
    let second = manager
        .reserve_for_session_turn(&cancel, None, Some(SESSION))
        .unwrap();
    eprintln!("reserve incl. restore: {:?}", restore_started.elapsed());
    let continued = chat(&second.endpoint, true);
    eprintln!("A-continued after restart reused/re-read/secs {continued:?}");
    assert!(continued.0 >= long.1, "conversation reused after restore");
    assert!(continued.1 < 100, "only the new message re-read");
    drop(second);

    // Switching the setting off deletes the files.
    super::super::chat_state::clear_all();
    assert!(!state_dir.exists());
    manager.stop();
    std::env::remove_var("HELMOR_DATA_DIR");
    let _ = std::fs::remove_dir_all(&root);
}
