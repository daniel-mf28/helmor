//! Saved chat state goes away with its chat: close (hide), delete,
//! workspace archive / delete, and the startup sweep. Real DB in a temp
//! data dir (`TestEnv`).

use std::path::Path;

use super::{dir, sweep_on_startup, Identity, IdentityInputs, Meta, Store};
use crate::testkit::{insert_repo, insert_workspace, TestEnv, WorkspaceFixture};

fn put_state(store: &Store, session: &str) {
    std::fs::create_dir_all(store.dir()).unwrap();
    std::fs::write(store.dir().join(Store::part_name(session)), b"kv").unwrap();
    let identity = Identity::new(IdentityInputs {
        files: &[Path::new("/m.gguf").to_path_buf()],
        context_tokens: 1,
        thinking: false,
        template_kwargs: "{}".into(),
        gpu_layers: "99",
        runtime: None,
    });
    store
        .promote(
            session,
            &Meta {
                identity,
                tokens: 5000,
                bytes: 2,
                last_used: 1,
            },
        )
        .unwrap();
}

fn has(store: &Store, session: &str) -> bool {
    store.load_meta(session).is_some()
}

fn seed(env: &TestEnv) {
    let conn = env.db_connection();
    insert_repo(&conn, "r1", "demo", None);
    for (id, dir) in [("w1", "alpha"), ("w2", "beta")] {
        insert_workspace(
            &conn,
            &WorkspaceFixture {
                id,
                repo_id: "r1",
                directory_name: dir,
                state: "ready",
                branch: Some("feature/x"),
                intended_target_branch: None,
            },
        );
    }
    conn.execute_batch(
        "INSERT INTO sessions (id, workspace_id, status) VALUES
           ('s-close', 'w1', 'idle'), ('s-delete', 'w1', 'idle'),
           ('s-keep', 'w1', 'idle'), ('s-w2', 'w2', 'idle');",
    )
    .unwrap();
}

#[test]
fn closing_deleting_and_archiving_remove_saved_state() {
    let env = TestEnv::new("chat-state-hooks");
    seed(&env);
    let store = Store::new(dir().unwrap());
    for s in ["s-close", "s-delete", "s-keep", "s-w2"] {
        put_state(&store, s);
    }

    crate::models::sessions::hide_session("s-close").unwrap();
    assert!(!has(&store, "s-close"));
    crate::models::sessions::delete_session("s-delete").unwrap();
    assert!(!has(&store, "s-delete"));
    assert!(has(&store, "s-keep") && has(&store, "s-w2"));

    crate::models::workspaces::update_archived_workspace_state("w1", "").unwrap();
    assert!(!has(&store, "s-keep"), "archived workspace's chats");
    assert!(has(&store, "s-w2"));

    crate::workspace::workspaces::permanently_delete_workspace("w2").unwrap();
    assert!(!has(&store, "s-w2"));
}

#[test]
fn startup_sweep_drops_orphans_and_everything_when_off() {
    let env = TestEnv::new("chat-state-sweep");
    seed(&env);
    let store = Store::new(dir().unwrap());
    put_state(&store, "s-keep");
    put_state(&store, "s-gone-while-closed");
    std::fs::write(store.dir().join("s-crashed.part"), b"half").unwrap();

    crate::local_llm::settings::mutate_settings(|s| {
        s.chat_state_on_disk = true;
        Ok(())
    })
    .unwrap();
    sweep_on_startup();
    assert!(has(&store, "s-keep"));
    assert!(!has(&store, "s-gone-while-closed"));
    assert!(!store.dir().join("s-crashed.part").exists());

    crate::local_llm::settings::mutate_settings(|s| {
        s.chat_state_on_disk = false;
        Ok(())
    })
    .unwrap();
    sweep_on_startup();
    assert!(!store.dir().exists(), "setting off: folder deleted");
}
