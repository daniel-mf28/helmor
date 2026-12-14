//! Title admission vs coding chats on the single llama-server slot.
//! Uses the fake host from `race_tests` (real lifecycle lock / leases).

use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};

use super::{
    background::Refusal,
    race_tests::{manager, not_cancelled, FakeHost},
};

fn refusal(m: &super::Manager) -> Option<Refusal> {
    m.admit_background().err()
}

#[test]
fn untouched_server_admits_a_title() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    m.start().unwrap();
    assert!(m.admit_background().is_ok());
}

#[test]
fn no_title_while_a_chat_turn_runs() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    let _turn = m.reserve_for_turn(&not_cancelled(), None).unwrap();
    assert_eq!(refusal(&m), Some(Refusal::ChatInProgress));
}

#[test]
fn no_title_between_turns_once_a_chat_used_the_server() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    drop(m.reserve_for_turn(&not_cancelled(), None).unwrap());
    assert_eq!(m.status().active_turns, 0);
    assert_eq!(refusal(&m), Some(Refusal::ChatResident));
}

#[test]
fn sleep_and_wake_keep_the_server_marked_as_chat_used() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    drop(m.reserve_for_turn(&not_cancelled(), None).unwrap());
    host.sleeping.store(true, Ordering::SeqCst);
    assert!(!m.is_awake_now());
    assert_eq!(refusal(&m), Some(Refusal::Sleeping));
    host.sleeping.store(false, Ordering::SeqCst);
    assert!(m.is_awake_now());
    assert_eq!(refusal(&m), Some(Refusal::ChatResident));
}

#[test]
fn a_restarted_server_is_untouched_again() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    drop(m.reserve_for_turn(&not_cancelled(), None).unwrap());
    host.edit(|s| {
        s.context_overrides.insert("ctx".into(), 65_536);
    });
    m.start().unwrap();
    assert_eq!(host.launched().len(), 2, "restarted for the new context");
    assert!(m.admit_background().is_ok());
}

#[test]
fn settings_restart_waits_for_an_in_flight_title() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    m.start().unwrap();
    let title = m.admit_background().unwrap();
    host.edit(|s| {
        s.context_overrides.insert("ctx".into(), 65_536);
    });
    m.start().unwrap();
    assert_eq!(host.launched().len(), 1, "not restarted under the title");
    assert!(m.status().pending_restart);
    drop(title);
    m.start().unwrap();
    assert_eq!(host.launched().len(), 2);
}

/// A title admitted just before a chat must finish before the chat's
/// first request; meanwhile no further title gets in.
#[test]
fn chat_waits_for_an_earlier_title_and_blocks_new_ones() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    m.start().unwrap();
    let title = m.admit_background().unwrap();
    let done = Arc::new(AtomicBool::new(false));
    let chat = {
        let (m, done) = (Arc::clone(&m), Arc::clone(&done));
        thread::spawn(move || {
            let turn = m.reserve_for_turn(&not_cancelled(), None);
            done.store(true, Ordering::SeqCst);
            turn
        })
    };
    // The chat is admitted (lease taken) but held at the drain step.
    while m.status().active_turns == 0 {
        thread::sleep(Duration::from_millis(5));
    }
    thread::sleep(Duration::from_millis(150));
    assert!(!done.load(Ordering::SeqCst), "chat must wait for the title");
    assert_eq!(refusal(&m), Some(Refusal::ChatInProgress));
    drop(title);
    let turn = chat.join().unwrap().unwrap();
    assert!(done.load(Ordering::SeqCst));
    drop(turn);
    assert_eq!(refusal(&m), Some(Refusal::ChatResident));
}

#[test]
fn chat_cancelled_while_draining_releases_its_reservation() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    m.start().unwrap();
    let _title = m.admit_background().unwrap();
    let cancel = Arc::new(AtomicBool::new(false));
    let chat = {
        let (m, cancel) = (Arc::clone(&m), Arc::clone(&cancel));
        thread::spawn(move || m.reserve_for_turn(&cancel, None))
    };
    while m.status().active_turns == 0 {
        thread::sleep(Duration::from_millis(5));
    }
    cancel.store(true, Ordering::SeqCst);
    assert!(chat.join().unwrap().is_err());
    assert_eq!(m.status().active_turns, 0);
}

/// Hammer admissions from several threads while a chat is admitted: no
/// title may be admitted after the chat's grant, and none is still in
/// flight when the chat's reservation is handed back.
#[test]
fn no_title_slips_in_after_chat_admission_under_contention() {
    for _ in 0..25 {
        let host = FakeHost::new("/a.gguf");
        let m = manager(&host);
        m.start().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let admitted = Arc::new(AtomicU64::new(0));
        let titles: Vec<_> = (0..4)
            .map(|_| {
                let (m, stop, admitted) =
                    (Arc::clone(&m), Arc::clone(&stop), Arc::clone(&admitted));
                thread::spawn(move || {
                    while !stop.load(Ordering::SeqCst) {
                        if let Ok(title) = m.admit_background() {
                            admitted.fetch_add(1, Ordering::SeqCst);
                            thread::sleep(Duration::from_millis(2));
                            drop(title);
                        }
                    }
                })
            })
            .collect();
        thread::sleep(Duration::from_millis(5));
        let turn = m.reserve_for_turn(&not_cancelled(), None).unwrap();
        let at_return = admitted.load(Ordering::SeqCst);
        assert_eq!(
            m.with_live_server(|s| s.runtime.background_requests()),
            Some(0),
            "a title was still in flight when the chat started"
        );
        thread::sleep(Duration::from_millis(30));
        stop.store(true, Ordering::SeqCst);
        for t in titles {
            t.join().unwrap();
        }
        assert_eq!(admitted.load(Ordering::SeqCst), at_return);
        drop(turn);
    }
}
