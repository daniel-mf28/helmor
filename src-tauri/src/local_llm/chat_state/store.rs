//! The chat-state folder: `<session>.bin` (llama.cpp slot file) next to
//! `<session>.json` (what it's valid for + bookkeeping). llama.cpp writes
//! a save to `<session>.part`; Helmor renames it into place and only then
//! writes the metadata, so a crash or kill mid-save never leaves a file
//! that looks valid.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use super::{identity::Identity, plan::Saved};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub identity: Identity,
    pub tokens: u32,
    pub bytes: u64,
    pub last_used: u64,
}

#[derive(Debug, Clone)]
pub struct Store {
    dir: PathBuf,
}

/// Session ids are UUIDs; anything else never becomes a file name.
pub fn valid_session(session: &str) -> bool {
    !session.is_empty()
        && session.len() <= 128
        && session
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

impl Store {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// File name llama.cpp saves to (relative to `--slot-save-path`).
    pub fn part_name(session: &str) -> String {
        format!("{session}.part")
    }

    /// File name llama.cpp restores from.
    pub fn state_name(session: &str) -> String {
        format!("{session}.bin")
    }

    fn path(&self, name: String) -> PathBuf {
        self.dir.join(name)
    }

    fn meta_path(&self, session: &str) -> PathBuf {
        self.path(format!("{session}.json"))
    }

    pub fn load_meta(&self, session: &str) -> Option<Meta> {
        if !valid_session(session) || !self.path(Self::state_name(session)).is_file() {
            return None;
        }
        let raw = std::fs::read(self.meta_path(session)).ok()?;
        serde_json::from_slice(&raw).ok()
    }

    /// Usable file for `session` under `identity`; a mismatched or broken
    /// pair is deleted.
    pub fn valid_for(&self, session: &str, identity: &Identity) -> Option<Meta> {
        match self.load_meta(session) {
            Some(meta) if &meta.identity == identity => Some(meta),
            _ => {
                self.remove(session);
                None
            }
        }
    }

    /// Move a finished `.part` into place and record what it's for.
    pub fn promote(&self, session: &str, meta: &Meta) -> Result<()> {
        std::fs::rename(
            self.path(Self::part_name(session)),
            self.path(Self::state_name(session)),
        )
        .context("move saved chat state into place")?;
        let json = serde_json::to_vec(meta)?;
        let tmp = self.path(format!("{session}.json.tmp"));
        std::fs::write(&tmp, json).context("write chat state metadata")?;
        std::fs::rename(tmp, self.meta_path(session)).context("commit chat state metadata")
    }

    pub fn touch(&self, session: &str) {
        if let Some(mut meta) = self.load_meta(session) {
            meta.last_used = now_secs();
            if let Ok(json) = serde_json::to_vec(&meta) {
                let _ = std::fs::write(self.meta_path(session), json);
            }
        }
    }

    pub fn part_bytes(&self, session: &str) -> u64 {
        std::fs::metadata(self.path(Self::part_name(session))).map_or(0, |m| m.len())
    }

    pub fn remove_part(&self, session: &str) {
        let _ = std::fs::remove_file(self.path(Self::part_name(session)));
    }

    /// Delete everything stored for `session`.
    pub fn remove(&self, session: &str) {
        if !valid_session(session) {
            return;
        }
        for name in [
            Self::state_name(session),
            Self::part_name(session),
            format!("{session}.json"),
            format!("{session}.json.tmp"),
        ] {
            let _ = std::fs::remove_file(self.path(name));
        }
    }

    /// Complete (state + metadata) entries.
    pub fn entries(&self) -> Vec<(String, Meta)> {
        let Ok(read) = std::fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        read.flatten()
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                let session = name.strip_suffix(".json")?.to_string();
                let meta = self.load_meta(&session)?;
                Some((session, meta))
            })
            .collect()
    }

    pub fn budget_view(&self) -> Vec<Saved> {
        self.entries()
            .into_iter()
            .map(|(session, meta)| Saved {
                session,
                bytes: meta.bytes,
                last_used: meta.last_used,
            })
            .collect()
    }

    /// Bytes per token measured by earlier saves of the same model.
    pub fn measured_bytes_per_token(&self, identity: &Identity) -> Option<u64> {
        self.entries()
            .into_iter()
            .filter(|(_, m)| &m.identity == identity && m.tokens > 0)
            .map(|(_, m)| m.bytes.div_ceil(u64::from(m.tokens)))
            .max()
    }

    /// Delete partial writes, orphaned halves, and files for any other
    /// identity (`None` = keep every identity).
    pub fn sweep(&self, keep: Option<&Identity>) -> usize {
        let Ok(read) = std::fs::read_dir(&self.dir) else {
            return 0;
        };
        let mut sessions: Vec<String> = read
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .filter_map(|name| name.split('.').next().map(str::to_string))
            .collect();
        sessions.sort();
        sessions.dedup();
        let mut removed = 0;
        for session in sessions {
            self.remove_part(&session);
            let keep_it = self
                .load_meta(&session)
                .is_some_and(|m| keep.is_none_or(|id| &m.identity == id));
            if !keep_it {
                self.remove(&session);
                removed += 1;
            }
        }
        removed
    }

    /// Delete the whole folder (setting switched off).
    pub fn clear(&self) {
        if self.dir.exists() {
            if let Err(error) = std::fs::remove_dir_all(&self.dir) {
                tracing::warn!(error = %error, "Could not delete saved local chat state");
            }
        }
    }
}
