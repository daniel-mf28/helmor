//! Chat state on disk (opt-in, Settings > Local LLM): llama.cpp's slot
//! (the model's memory of one conversation) is saved under
//! `<data dir>/local-llm/chat-state/` only right before it would be lost —
//! Local LLM switched off, Stop / quit, a restart, imminent idle unload,
//! or another chat taking the slot — never after every turn. When the
//! chat's next turn starts on a slot that doesn't hold it, the file is
//! restored first, so only the new message is read.
//!
//! Disk is the constraint: a long chat on a large model is gigabytes.
//! Total use is capped ([`plan::BUDGET_BYTES`], least recently used
//! evicted), a save never leaves less than [`plan::MIN_FREE_BYTES`] free,
//! short chats aren't saved, files go when their chat is closed/archived/
//! deleted, and switching the setting off deletes the folder.
//!
//! The manager side (when to save / restore) is `manager::chat_state`.

#[cfg(test)]
mod hook_tests;
mod identity;
pub(super) mod plan;
mod store;
#[cfg(test)]
mod store_tests;
mod sweep;

use std::path::{Path, PathBuf};

use anyhow::Result;

pub(super) use identity::{Identity, IdentityInputs};
pub(super) use store::{now_secs, valid_session, Meta, Store};
pub use sweep::sweep_on_startup;

/// `<data dir>/local-llm/chat-state`.
pub(super) fn dir() -> Result<PathBuf> {
    Ok(crate::data_dir::data_dir()?
        .join("local-llm")
        .join("chat-state"))
}

/// Delete saved state for chats that were closed, archived or deleted.
/// Best effort, never fails the caller.
pub fn forget_sessions<S: AsRef<str>>(sessions: &[S]) {
    let Ok(dir) = dir() else {
        return;
    };
    let store = Store::new(dir);
    for session in sessions {
        store.remove(session.as_ref());
    }
}

/// Delete every saved chat state (setting switched off).
pub fn clear_all() {
    if let Ok(dir) = dir() {
        Store::new(dir).clear();
    }
}

/// Bytes available to this user on the volume holding `path` (the
/// nearest existing ancestor). `None` when it can't be read — callers
/// then don't save.
pub(super) fn free_bytes(path: &Path) -> Option<u64> {
    let existing = path.ancestors().find(|p| p.exists())?;
    statvfs_available(existing)
}

#[cfg(unix)]
fn statvfs_available(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c_path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: `c_path` is a valid NUL-terminated string and `stat` is a
    // plain-data out parameter that statvfs fully initializes on success.
    unsafe {
        let mut stat: libc::statvfs = std::mem::zeroed();
        if libc::statvfs(c_path.as_ptr(), &mut stat) != 0 {
            return None;
        }
        #[allow(clippy::unnecessary_cast)]
        Some(stat.f_bavail as u64 * stat.f_frsize as u64)
    }
}

#[cfg(not(unix))]
fn statvfs_available(_path: &Path) -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_free_space_of_an_existing_ancestor() {
        let dir = tempfile::tempdir().unwrap();
        let free = free_bytes(&dir.path().join("not/yet/created")).unwrap();
        assert!(free > 0);
    }
}
