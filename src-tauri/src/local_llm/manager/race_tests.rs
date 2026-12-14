//! Manager-level race tests on the fake host (`fake_host`), exercising the
//! real lifecycle lock, reservation and readiness code paths.

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};

use super::super::settings::Phase;
pub(super) use super::fake_host::{manager, FakeHost};
use super::{host::Host, Manager};

fn live_model(manager: &Manager) -> Option<String> {
    manager.status().live_model
}

pub(super) fn not_cancelled() -> AtomicBool {
    AtomicBool::new(false)
}

#[test]
fn settings_model_switch_waits_for_the_running_turn() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    let turn = m.reserve_for_turn(&not_cancelled(), None).unwrap();

    host.edit(|s| s.model = "/b.gguf".into());
    m.start().unwrap();
    let status = m.status();
    assert_eq!(
        status.live_model.as_deref(),
        Some("/a.gguf"),
        "turn's server kept"
    );
    assert!(status.pending_restart);
    assert_eq!(status.active_turns, 1);
    assert_eq!(host.launched(), ["/a.gguf"]);

    drop(turn);
    m.start().unwrap();
    assert_eq!(live_model(&m).as_deref(), Some("/b.gguf"));
    assert_eq!(host.launched(), ["/a.gguf", "/b.gguf"]);
}

#[test]
fn second_chat_wanting_another_model_is_refused_not_rerouted() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    let _chat_a = m.reserve_for_turn(&not_cancelled(), None).unwrap();

    let error = m
        .reserve_for_turn(&not_cancelled(), Some("/b.gguf"))
        .unwrap_err()
        .to_string();
    assert!(error.contains("Another chat is still using"), "{error}");
    assert!(
        error.contains("a.gguf") && error.contains("b.gguf"),
        "{error}"
    );
    // Nothing changed: no settings write, no restart.
    assert_eq!(host.settings().model, "/a.gguf");
    assert_eq!(host.launched(), ["/a.gguf"]);
    assert_eq!(m.status().active_turns, 1);

    // Settings switched to /b (deferred) → a plain new chat is refused too,
    // rather than silently running on /a.
    host.edit(|s| s.model = "/b.gguf".into());
    let error = m.reserve_for_turn(&not_cancelled(), None).unwrap_err();
    assert!(error.to_string().contains("Another chat"), "{error}");
}

#[test]
fn chats_on_the_same_model_share_one_server() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    let a = m.reserve_for_turn(&not_cancelled(), None).unwrap();
    let b = m
        .reserve_for_turn(&not_cancelled(), Some("/a.gguf"))
        .unwrap();
    assert_eq!(a.endpoint, b.endpoint);
    assert_eq!(m.status().active_turns, 2);
    drop(a);
    assert_eq!(m.status().active_turns, 1);
    drop(b);
    assert_eq!(m.status().active_turns, 0);
    assert_eq!(host.launched(), ["/a.gguf"]);
}

#[test]
fn a_turn_applies_its_own_pending_change_when_no_one_else_runs() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    m.start().unwrap();
    host.edit(|s| {
        s.context_overrides.insert("ctx".into(), 65_536);
    });
    let turn = m.reserve_for_turn(&not_cancelled(), None).unwrap();
    assert_eq!(turn.endpoint.context_tokens, 65_536);
    assert_eq!(host.launched().len(), 2);
}

#[test]
fn reservation_is_released_on_cancel() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    let cancel = AtomicBool::new(true);
    let error = m.reserve_for_turn(&cancel, None).unwrap_err();
    assert!(error
        .downcast_ref::<super::super::StartCancelled>()
        .is_some());
    assert_eq!(m.status().active_turns, 0);
}

/// The old gap: the endpoint was handed out before protection began. Now
/// the reservation exists while the turn is still waiting for the model,
/// so a settings restart in that window is deferred.
#[test]
fn reservation_protects_the_server_while_the_turn_waits_for_it() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    m.start().unwrap();
    host.sleeping.store(true, Ordering::SeqCst);

    let waiting = {
        let m = Arc::clone(&m);
        thread::spawn(move || m.reserve_for_turn(&not_cancelled(), None))
    };
    // Wait until the turn holds its reservation (still loading).
    for _ in 0..100 {
        if m.status().active_turns == 1 {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(m.status().active_turns, 1);
    assert_eq!(m.status().phase, Phase::Loading);

    host.edit(|s| {
        s.context_overrides.insert("ctx".into(), 65_536);
        s.model = "/b.gguf".into();
    });
    m.start().unwrap();
    assert_eq!(
        host.launched(),
        ["/a.gguf"],
        "no restart under the waiting turn"
    );

    host.sleeping.store(false, Ordering::SeqCst);
    let turn = waiting.join().unwrap().unwrap();
    assert_eq!(turn.endpoint.context_tokens, 32_768);
    assert_eq!(live_model(&m).as_deref(), Some("/a.gguf"));
}

#[test]
fn explicit_stop_while_a_turn_waits_fails_it_and_releases_everything() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    m.start().unwrap();
    host.sleeping.store(true, Ordering::SeqCst);
    let waiting = {
        let m = Arc::clone(&m);
        thread::spawn(move || m.reserve_for_turn(&not_cancelled(), None))
    };
    while m.status().active_turns == 0 {
        thread::sleep(Duration::from_millis(10));
    }
    m.stop();
    let error = waiting.join().unwrap().unwrap_err().to_string();
    assert!(error.contains("stopped"), "{error}");
    assert!(m.status().live_model.is_none());
}

#[test]
fn start_queued_behind_a_load_does_nothing_after_switch_off() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    let entered = host.hold_launches();
    let first = {
        let m = Arc::clone(&m);
        thread::spawn(move || m.start())
    };
    entered.recv_timeout(Duration::from_secs(5)).unwrap();

    // User switches Local LLM off while the load is in progress, and a
    // model pick had queued another start.
    host.edit(|s| s.enabled = false);
    let stop = {
        let m = Arc::clone(&m);
        thread::spawn(move || m.stop())
    };
    let queued = {
        let m = Arc::clone(&m);
        thread::spawn(move || m.start())
    };
    host.release_launches();
    first.join().unwrap().unwrap();
    stop.join().unwrap();
    queued.join().unwrap().unwrap();

    assert_eq!(host.launched(), ["/a.gguf"], "queued start loaded nothing");
    let status = m.status();
    assert!(status.live_model.is_none(), "nothing left holding memory");
    assert_eq!(status.phase, Phase::Disabled);
}

#[test]
fn rapid_model_switches_end_on_the_latest_choice() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    let entered = host.hold_launches();
    let first = {
        let m = Arc::clone(&m);
        thread::spawn(move || m.start())
    };
    entered.recv_timeout(Duration::from_secs(5)).unwrap();
    let mut queued = Vec::new();
    for model in ["/b.gguf", "/c.gguf"] {
        host.edit(|s| s.model = model.into());
        let m = Arc::clone(&m);
        queued.push(thread::spawn(move || m.start()));
    }
    host.release_launches();
    first.join().unwrap().unwrap();
    for t in queued {
        t.join().unwrap().unwrap();
    }
    // /b was never loaded: each queued start read the newest settings.
    assert_eq!(host.launched(), ["/a.gguf", "/c.gguf"]);
    assert_eq!(live_model(&m).as_deref(), Some("/c.gguf"));
}

#[test]
fn switched_off_with_a_live_model_is_not_reported_as_off() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    m.start().unwrap();
    host.edit(|s| s.enabled = false);
    let status = m.status();
    assert_eq!(status.phase, Phase::Ready);
    assert!(status.running);
    // The next lifecycle step honours the switch.
    m.start().unwrap();
    assert_eq!(m.status().phase, Phase::Disabled);
}

/// Switching off while the model is still loading must not wait for the
/// load: it is abandoned, nothing stays in memory, and no error is shown.
#[test]
fn switching_off_abandons_a_load_in_progress() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    let entered = host.hold_launches();
    let loading = {
        let m = Arc::clone(&m);
        thread::spawn(move || m.start())
    };
    entered.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(m.status().phase, Phase::Loading);

    // What the "off" command does: save, cancel (non-blocking), settle.
    host.edit(|s| s.enabled = false);
    let started = std::time::Instant::now();
    m.cancel_loading();
    assert!(
        started.elapsed() < Duration::from_millis(50),
        "must not block"
    );
    assert!(loading.join().unwrap().is_err(), "the load gave up");
    m.start().unwrap();

    assert!(host.launched().is_empty(), "the held load never completed");
    let status = m.status();
    assert_eq!(status.phase, Phase::Disabled);
    assert!(status.live_model.is_none());
    assert_eq!(status.last_error, None, "a cancelled load is not an error");
    host.release_launches();
}

#[test]
fn off_then_on_during_a_load_ends_up_loaded() {
    let host = FakeHost::new("/a.gguf");
    let m = manager(&host);
    let entered = host.hold_launches();
    let loading = {
        let m = Arc::clone(&m);
        thread::spawn(move || m.start())
    };
    entered.recv_timeout(Duration::from_secs(5)).unwrap();
    host.edit(|s| s.enabled = false);
    m.cancel_loading();
    let _ = loading.join().unwrap();
    host.edit(|s| s.enabled = true);
    host.release_launches();
    m.start().unwrap(); // the "off" follow-up, now sees it on again
    m.start().unwrap(); // the "on" start
    assert_eq!(m.status().phase, Phase::Ready);
    assert_eq!(host.launched(), ["/a.gguf"]);
}
