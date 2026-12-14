use std::path::Path;

use super::{Identity, IdentityInputs, Meta, Store};

fn identity(ctx: u32) -> Identity {
    Identity::new(IdentityInputs {
        files: &[Path::new("/nonexistent/m.gguf").to_path_buf()],
        context_tokens: ctx,
        thinking: false,
        template_kwargs: "{}".into(),
        gpu_layers: "99",
        runtime: None,
    })
}

/// Simulate llama.cpp writing `<session>.part`, then promote it.
fn save(store: &Store, session: &str, id: &Identity, bytes: usize, last_used: u64) {
    std::fs::create_dir_all(store.dir()).unwrap();
    std::fs::write(
        store.dir().join(Store::part_name(session)),
        vec![0u8; bytes],
    )
    .unwrap();
    store
        .promote(
            session,
            &Meta {
                identity: id.clone(),
                tokens: 100,
                bytes: bytes as u64,
                last_used,
            },
        )
        .unwrap();
}

#[test]
fn identity_mismatch_deletes_instead_of_restoring() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path().join("chat-state"));
    save(&store, "s1", &identity(65_536), 10, 1);
    assert!(store.valid_for("s1", &identity(65_536)).is_some());
    assert!(store.valid_for("s1", &identity(32_768)).is_none());
    assert!(!store.dir().join("s1.bin").exists(), "mismatch deleted");
    assert!(!store.dir().join("s1.json").exists());
}

#[test]
fn missing_half_is_not_a_usable_file() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path());
    save(&store, "s1", &identity(1), 10, 1);
    std::fs::remove_file(dir.path().join("s1.bin")).unwrap();
    assert!(store.load_meta("s1").is_none());
    assert!(store.entries().is_empty());
}

#[test]
fn sweep_drops_partials_orphans_and_other_identities() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path());
    save(&store, "keep", &identity(1), 10, 1);
    save(&store, "other-model", &identity(2), 10, 1);
    std::fs::write(dir.path().join("crashed.part"), b"half").unwrap();
    std::fs::write(dir.path().join("no-meta.bin"), b"x").unwrap();
    store.sweep(Some(&identity(1)));
    let mut left: Vec<String> = std::fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .map(|e| e.file_name().into_string().unwrap())
        .collect();
    left.sort();
    assert_eq!(left, ["keep.bin", "keep.json"]);
}

#[test]
fn budget_view_and_measured_ratio() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path());
    save(&store, "a", &identity(1), 1200, 5);
    save(&store, "b", &identity(2), 50, 6);
    let mut view = store.budget_view();
    view.sort_by(|x, y| x.session.cmp(&y.session));
    assert_eq!(view.len(), 2);
    assert_eq!((view[0].bytes, view[0].last_used), (1200, 5));
    assert_eq!(store.measured_bytes_per_token(&identity(1)), Some(12));
    assert_eq!(store.measured_bytes_per_token(&identity(3)), None);
}

#[test]
fn remove_and_clear_free_the_space() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path().join("chat-state"));
    save(&store, "a", &identity(1), 10, 1);
    save(&store, "b", &identity(1), 10, 1);
    store.remove("a");
    assert!(store.load_meta("a").is_none());
    assert!(store.load_meta("b").is_some());
    // Path tricks never reach the filesystem.
    store.remove("../b");
    assert!(store.load_meta("b").is_some());
    store.clear();
    assert!(!store.dir().exists());
}

#[test]
fn forget_sessions_uses_the_data_dir() {
    let _lock = crate::data_dir::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    let root = tempfile::tempdir().unwrap();
    std::env::set_var("HELMOR_DATA_DIR", root.path().display().to_string());
    let store = Store::new(super::dir().unwrap());
    save(&store, "gone", &identity(1), 10, 1);
    save(&store, "stays", &identity(1), 10, 1);
    super::forget_sessions(&["gone"]);
    let gone = store.load_meta("gone").is_none();
    let stays = store.load_meta("stays").is_some();
    super::clear_all();
    let cleared = !store.dir().exists();
    std::env::remove_var("HELMOR_DATA_DIR");
    assert!(gone && stays && cleared);
}
