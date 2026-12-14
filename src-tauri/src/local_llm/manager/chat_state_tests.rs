//! Manager-level chat-state tests on the fake host: saves happen only
//! right before the state would be lost (switch-off, Stop/quit, restart,
//! handover), restores when the slot lost the chat, and nothing here can
//! fail a turn. Pre-sleep saves: `idle_save_tests`.

use std::{
    sync::{atomic::Ordering, Arc},
    time::{Duration, Instant},
};

use super::{
    fake_host::{manager, manager_with_timing, FakeHost},
    host::Host,
    race_tests::not_cancelled,
    AgentReservation, Manager,
};

pub(super) fn host_on() -> Arc<FakeHost> {
    let host = FakeHost::new("/a.gguf");
    host.edit(|s| s.chat_state_on_disk = true);
    host
}

pub(super) fn turn(m: &Manager, session: &str) -> AgentReservation {
    m.reserve_for_session_turn(&not_cancelled(), None, Some(session))
        .unwrap()
}

/// The turn read `tokens` of conversation, then ended.
pub(super) fn finish(host: &FakeHost, reservation: AgentReservation, tokens: u32) {
    host.slot_tokens.store(tokens, Ordering::SeqCst);
    drop(reservation);
}

pub(super) fn saved(host: &FakeHost, session: &str) -> bool {
    host.chat_state_dir()
        .join(format!("{session}.json"))
        .exists()
}

pub(super) fn saves_of(host: &FakeHost, session: &str) -> usize {
    let call = format!("save:{session}.part");
    host.slot_io_calls().iter().filter(|c| **c == call).count()
}

/// Give a (wrongly) scheduled save time to show up.
pub(super) fn settle() {
    std::thread::sleep(Duration::from_millis(300));
}

#[test]
fn setting_off_means_no_slot_io_and_no_files() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    finish(&host, turn(&m, "s-a"), 50_000);
    m.stop();
    settle();
    assert!(host.slot_io_calls().is_empty());
    assert!(!host.chat_state_dir().exists());
}

#[test]
fn a_turn_ending_writes_nothing() {
    let host = host_on();
    let m = manager(&host);
    finish(&host, turn(&m, "s-a"), 10_000);
    settle();
    assert!(host.slot_io_calls().is_empty());
}

#[test]
fn switching_local_llm_off_saves_before_the_kill() {
    let host = host_on();
    let m = manager(&host);
    finish(&host, turn(&m, "s-a"), 10_000);
    host.edit(|s| s.enabled = false);
    m.start().unwrap(); // the background lifecycle step of the off command
    assert!(saved(&host, "s-a"));
    assert!(m.status().live_model.is_none(), "then killed");
    assert_eq!(host.slot_io_calls(), ["save:s-a.part"]);
}

#[test]
fn a_slow_save_never_holds_up_switch_off_or_quit() {
    for quit in [false, true] {
        let host = host_on();
        let m = manager_with_timing(&host, Duration::from_secs(3600));
        finish(&host, turn(&m, "s-a"), 10_000);
        host.save_delay_ms.store(60_000, Ordering::SeqCst);
        let started = Instant::now();
        if quit {
            m.shutdown();
        } else {
            m.cancel_loading(); // what the off command does inline: instant
            host.edit(|s| s.enabled = false);
            m.start().unwrap();
        }
        assert!(started.elapsed() < Duration::from_secs(3), "bounded");
        assert!(m.status().live_model.is_none(), "killed anyway");
        assert!(!saved(&host, "s-a"), "a timed-out save leaves no file");
    }
}

#[test]
fn explicit_stop_and_quit_save_an_idle_chat_but_not_a_running_one() {
    let host = host_on();
    let m = manager(&host);
    let running = turn(&m, "s-a");
    host.slot_tokens.store(10_000, Ordering::SeqCst);
    m.stop(); // turn still holds the slot: its state is mid-request
    drop(running);
    assert!(host.slot_io_calls().is_empty());

    finish(&host, turn(&m, "s-b"), 10_000);
    m.shutdown();
    assert!(saved(&host, "s-b"));
}

#[test]
fn handover_saves_the_outgoing_chat_then_restores_the_incoming_one() {
    let host = host_on();
    let m = manager(&host);
    finish(&host, turn(&m, "s-a"), 10_000);
    let b = turn(&m, "s-b");
    assert_eq!(host.slot_io_calls(), ["save:s-a.part"]);
    finish(&host, b, 6_000);
    let back = turn(&m, "s-a");
    assert_eq!(
        host.slot_io_calls(),
        ["save:s-a.part", "save:s-b.part", "restore:s-a.bin"]
    );
    assert_eq!(host.slot_tokens.load(Ordering::SeqCst), 10_000);
    drop(back);
}

#[test]
fn an_unchanged_state_is_never_rewritten() {
    let host = host_on();
    let m = manager(&host);
    finish(&host, turn(&m, "s-a"), 10_000);
    finish(&host, turn(&m, "s-b"), 6_000); // saves A on handover
    let a = turn(&m, "s-a"); // saves B, restores A (slot == A's file)
    drop(a); // e.g. the turn failed before reading anything
    finish(&host, turn(&m, "s-b"), 6_000); // A unchanged: not saved again
    m.stop(); // B unchanged since its restore: not saved again
    assert_eq!(saves_of(&host, "s-a"), 1);
    assert_eq!(saves_of(&host, "s-b"), 1);
}

#[test]
fn restart_saves_first_only_when_the_state_stays_usable() {
    let host = host_on();
    let m = manager(&host);
    finish(&host, turn(&m, "s-a"), 10_000);
    // Idle unload time doesn't change what a saved state is valid for.
    host.edit(|s| s.idle_sleep_minutes = 10);
    m.start().unwrap();
    assert_eq!(host.launched().len(), 2, "restarted");
    assert!(saved(&host, "s-a"), "saved before the kill");

    host.slot_tokens.store(0, Ordering::SeqCst);
    finish(&host, turn(&m, "s-a"), 12_000); // restored, then grew
                                            // A new context window makes any saved state unusable: no write, and
                                            // the relaunch deletes the stale file.
    host.edit(|s| {
        s.context_overrides.insert("ctx".into(), 65_536);
    });
    m.start().unwrap();
    assert_eq!(saves_of(&host, "s-a"), 1);
    assert!(!saved(&host, "s-a"));
}

#[test]
fn restores_on_a_new_server_instance_and_after_sleep() {
    let host = host_on();
    let m = manager(&host);
    finish(&host, turn(&m, "s-a"), 10_000);
    m.stop();
    m.start().unwrap();
    host.slot_tokens.store(0, Ordering::SeqCst);
    drop(turn(&m, "s-a"));
    assert_eq!(host.slot_io_calls(), ["save:s-a.part", "restore:s-a.bin"]);
    // Idle sleep (seen by the monitor) empties the slot.
    host.sleeping.store(true, Ordering::SeqCst);
    assert!(!m.is_awake_now());
    host.sleeping.store(false, Ordering::SeqCst);
    host.slot_tokens.store(0, Ordering::SeqCst);
    drop(turn(&m, "s-a"));
    assert_eq!(saves_of(&host, "s-a"), 1);
    assert_eq!(host.slot_io_calls().len(), 3, "restored again");
}

#[test]
fn failed_restore_never_fails_the_turn_and_drops_the_file() {
    let host = host_on();
    let m = manager(&host);
    finish(&host, turn(&m, "s-a"), 10_000);
    m.stop();
    host.slot_tokens.store(0, Ordering::SeqCst);
    host.fail_restore.store(true, Ordering::SeqCst);
    let resumed = m.reserve_for_session_turn(&not_cancelled(), None, Some("s-a"));
    assert!(resumed.is_ok(), "the turn runs; the chat is just re-read");
    assert!(
        !host.chat_state_dir().join("s-a.bin").exists(),
        "bad file deleted"
    );
}

#[test]
fn overlapping_turns_neither_restore_nor_save() {
    let host = host_on();
    let m = manager(&host);
    let a = turn(&m, "s-a");
    let b = turn(&m, "s-b"); // whose state the slot holds is now unknown
    finish(&host, a, 12_000);
    finish(&host, b, 13_000);
    m.stop();
    assert!(host.slot_io_calls().is_empty());
}

#[test]
fn short_chats_low_disk_and_chat_state_off_skip_the_save() {
    let host = host_on();
    let m = manager(&host);
    finish(&host, turn(&m, "s-short"), 1_000);
    m.stop();
    host.free_bytes.store(1024, Ordering::SeqCst);
    finish(&host, turn(&m, "s-low-disk"), 50_000);
    m.stop();
    host.free_bytes.store(u64::MAX / 4, Ordering::SeqCst);
    finish(&host, turn(&m, "s-off"), 50_000);
    host.edit(|s| s.chat_state_on_disk = false);
    m.stop(); // turning the SETTING off never saves
    assert!(
        host.slot_io_calls().is_empty(),
        "{:?}",
        host.slot_io_calls()
    );
}

#[test]
fn reading_progress_is_attributed_to_the_waiting_chat() {
    let host = host_on();
    let m = manager(&host);
    let a = turn(&m, "s-a");
    let runtime = m.with_live_server(|s| Arc::clone(&s.runtime)).unwrap();
    runtime.set_reading(Some(2048));
    let progress = m.reading_progress("s-a").unwrap();
    assert_eq!(progress.read, 2048);
    assert!(m.reading_progress("s-other").is_none());
    drop(a);
    assert!(m.reading_progress("s-a").is_none());
    assert_eq!(runtime.reading(), None, "cleared when the last turn ends");
}
