//! Opt-in end-to-end checks against a real `llama-server` + GGUF. Ignored
//! by default (needs the binary, a model and ~3 minutes):
//!
//! ```sh
//! HELMOR_LLAMA_SERVER_BIN_PATH=/path/to/llama-server \
//! HELMOR_TEST_GGUF=/path/to/small.gguf \
//! cargo test --lib local_llm::manager::live_tests -- --ignored --nocapture
//! ```

use std::{
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

use super::super::settings::{mutate_settings, Phase};
use super::Manager;

fn wait_for(manager: &Manager, phase: Phase, limit: Duration) -> Duration {
    let started = Instant::now();
    while started.elapsed() < limit {
        if manager.status().phase == phase {
            return started.elapsed();
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    panic!("never reached {phase:?}; last {:?}", manager.status().phase);
}

#[test]
#[ignore = "needs a real llama-server and GGUF (see module docs)"]
fn idle_sleep_wake_and_turn_lease_end_to_end() {
    let Ok(model) = std::env::var("HELMOR_TEST_GGUF") else {
        panic!("set HELMOR_TEST_GGUF");
    };
    let _lock = crate::data_dir::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    let root = std::env::temp_dir().join(format!("helmor-live-llm-{}", uuid::Uuid::new_v4()));
    std::env::set_var("HELMOR_DATA_DIR", root.display().to_string());
    crate::data_dir::ensure_directory_structure().unwrap();
    let conn = rusqlite::Connection::open(crate::data_dir::db_path().unwrap()).unwrap();
    crate::schema::ensure_schema(&conn).unwrap();
    drop(conn);
    crate::models::db::init_pools().unwrap();
    // 1 minute isn't offered in the UI; written directly to keep the test short.
    mutate_settings(|s| {
        s.enabled = true;
        s.model = model.clone();
        s.idle_sleep_minutes = 1;
        s.context_overrides
            .insert(super::super::custom_override_key(&model), 32_768);
        Ok(())
    })
    .unwrap();

    let manager = Manager::default();
    let cancel = AtomicBool::new(false);
    let first = manager.reserve_for_turn(&cancel, None).unwrap();
    assert_eq!(first.endpoint.context_tokens, 32_768);
    drop(first);
    wait_for(&manager, Phase::Ready, Duration::from_secs(5));
    // Monitor confirms the live allocation from /props.
    std::thread::sleep(Duration::from_secs(2));
    let status = manager.status();
    eprintln!("ready: {status:?}");
    assert_eq!(status.live_context_size, Some(32_768));
    assert!(!status.pending_restart);

    // Idle → Sleeping (60 s timeout + up to one 15 s monitor tick).
    let slept = wait_for(&manager, Phase::Sleeping, Duration::from_secs(100));
    eprintln!("slept after {slept:?}");
    assert!(!manager.is_awake_now(), "title gate must see sleep");

    // A turn wakes it, status passes through Loading → Ready.
    let woke = Instant::now();
    let turn = manager.reserve_for_turn(&cancel, None).unwrap();
    eprintln!("woke in {:?}", woke.elapsed());
    assert_eq!(manager.status().phase, Phase::Ready);
    assert_eq!(turn.endpoint.context_tokens, 32_768);

    // While a turn holds its reservation the model stays loaded past the
    // idle timeout (monitor keep-alive).
    std::thread::sleep(Duration::from_secs(95));
    let held = manager.status();
    eprintln!("with lease after 95s: {:?}", held.phase);
    assert_eq!(held.phase, Phase::Ready);
    assert!(manager.is_awake_now());

    // A settings change during the turn is deferred, never a restart.
    mutate_settings(|s| {
        s.idle_sleep_minutes = 2;
        Ok(())
    })
    .unwrap();
    manager.apply_settings_change().unwrap();
    let deferred = manager.status();
    assert!(deferred.pending_restart);
    assert_eq!(deferred.live_idle_sleep_minutes, Some(1));
    assert_eq!(deferred.active_turns, 1);
    drop(turn);

    // Idle + loaded → the change applies now.
    manager.apply_settings_change().unwrap();
    let applied = manager.status();
    eprintln!("applied: {applied:?}");
    assert!(!applied.pending_restart);
    assert_eq!(applied.live_idle_sleep_minutes, Some(2));

    manager.stop();
    std::env::remove_var("HELMOR_DATA_DIR");
    let _ = std::fs::remove_dir_all(&root);
}
