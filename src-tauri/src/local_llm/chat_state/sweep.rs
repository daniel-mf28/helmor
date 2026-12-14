//! Startup cleanup: drop saved chat state nobody can use any more —
//! everything when the setting is off, half-written files, and chats that
//! were deleted, closed or archived while Helmor wasn't running (or whose
//! delete hook was missed).

use super::{dir, Store};

pub fn sweep_on_startup() {
    let Ok(dir) = dir() else {
        return;
    };
    let store = Store::new(dir);
    if !super::super::settings::load_settings().chat_state_on_disk {
        store.clear();
        return;
    }
    let mut removed = store.sweep(None);
    let Ok(conn) = crate::models::db::read_conn() else {
        return;
    };
    for (session, _) in store.entries() {
        if !session_is_live(&conn, &session) {
            store.remove(&session);
            removed += 1;
        }
    }
    if removed > 0 {
        tracing::info!(removed, "Removed unused saved local chat state");
    }
}

/// The chat still exists, is open, and its workspace isn't archived.
/// A read error keeps the file (the next sweep retries).
pub(super) fn session_is_live(conn: &rusqlite::Connection, session: &str) -> bool {
    let row = conn.query_row(
        "SELECT COALESCE(s.is_hidden, 0), COALESCE(w.state, '')
         FROM sessions s LEFT JOIN workspaces w ON w.id = s.workspace_id
         WHERE s.id = ?1",
        [session],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
    );
    match row {
        Ok((hidden, state)) => hidden == 0 && state != "archived",
        Err(rusqlite::Error::QueryReturnedNoRows) => false,
        Err(_) => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_open_chats_in_live_workspaces_are_kept() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::schema::ensure_schema(&conn).unwrap();
        conn.execute_batch(
            "INSERT INTO workspaces (id, state) VALUES ('w-live', 'ready'), ('w-arch', 'archived');
             INSERT INTO sessions (id, workspace_id, status, is_hidden) VALUES
               ('open', 'w-live', 'idle', 0),
               ('closed', 'w-live', 'idle', 1),
               ('in-archived', 'w-arch', 'idle', 0);",
        )
        .unwrap();
        assert!(session_is_live(&conn, "open"));
        assert!(!session_is_live(&conn, "closed"));
        assert!(!session_is_live(&conn, "in-archived"));
        assert!(!session_is_live(&conn, "deleted"));
    }
}
