//! Pre-sleep save on the fake host with short timing: once per quiet
//! period, never repeating (it would keep the model awake), never with
//! idle unload off, never on a sleeping model.

use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

use super::{
    chat_state_tests::{finish, host_on, saved, saves_of, settle, turn},
    fake_host::manager_with_timing,
};

const DUE: Duration = Duration::from_millis(100);

fn wait_saved(host: &super::fake_host::FakeHost, session: &str, count: usize) {
    let started = Instant::now();
    while saves_of(host, session) < count {
        assert!(started.elapsed() < Duration::from_secs(5), "never saved");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn saves_once_before_idle_sleep_and_again_only_after_a_new_turn() {
    let host = host_on();
    let m = manager_with_timing(&host, DUE);
    finish(&host, turn(&m, "s-a"), 10_000);
    wait_saved(&host, "s-a", 1);
    assert!(saved(&host, "s-a"));
    // Quiet keeps going: no second save (no touch keeping the model up).
    std::thread::sleep(DUE * 5);
    assert_eq!(host.slot_io_calls().len(), 1);

    finish(&host, turn(&m, "s-a"), 12_000); // still held: no restore
    wait_saved(&host, "s-a", 2);
    std::thread::sleep(DUE * 5);
    assert_eq!(host.slot_io_calls(), ["save:s-a.part", "save:s-a.part"]);
}

#[test]
fn not_before_the_quiet_time() {
    let host = host_on();
    let m = manager_with_timing(&host, Duration::from_secs(3600));
    finish(&host, turn(&m, "s-a"), 10_000);
    settle();
    assert!(host.slot_io_calls().is_empty());
}

#[test]
fn never_with_idle_unload_off() {
    let host = host_on();
    host.edit(|s| s.idle_sleep_minutes = 0);
    let m = manager_with_timing(&host, DUE);
    finish(&host, turn(&m, "s-a"), 10_000);
    std::thread::sleep(DUE * 5);
    assert!(host.slot_io_calls().is_empty());
}

#[test]
fn never_on_a_model_that_already_slept() {
    let host = host_on();
    let m = manager_with_timing(&host, DUE);
    let a = turn(&m, "s-a");
    host.sleeping.store(true, Ordering::SeqCst);
    finish(&host, a, 10_000);
    assert!(!m.is_awake_now()); // the monitor saw it
    std::thread::sleep(DUE * 5);
    assert!(host.slot_io_calls().is_empty());
}
