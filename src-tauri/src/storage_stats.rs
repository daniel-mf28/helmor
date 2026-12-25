//! Disk usage of every open workspace's directory, for the sidebar's Storage
//! readout.
//!
//! All modes are measured: worktrees and chat scratch dirs under the Helmor
//! data dir, and the user's own checkout for local / non-git workspaces
//! (those are the bulk of what most people have open). Archived workspaces
//! are skipped. Several local workspaces can share one checkout; it is walked
//! once and the later ones are flagged `shared` so totals don't double count.
//!
//! Walking a worktree with a multi-GB `target/` is slow, so a snapshot is
//! cached in memory for `CACHE_TTL` and concurrent callers share a single
//! measurement instead of each starting their own walk.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::Result;
use serde::Serialize;

use crate::models::workspaces::{load_workspace_records, WorkspaceRecord};
use crate::workspace::helpers::workspace_path;
use crate::workspace::state::WorkspaceState;

const CACHE_TTL: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStorage {
    pub workspace_id: String,
    pub repo_id: String,
    pub repo_name: String,
    pub bytes: u64,
    /// Same directory as an earlier entry (local workspaces on one checkout).
    /// `bytes` is still that directory's size; exclude from sums.
    pub shared: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StorageStats {
    pub workspaces: Vec<WorkspaceStorage>,
    pub total_bytes: u64,
    /// Free space on the volume holding the Helmor data dir. `None` when
    /// the platform query fails.
    pub free_bytes: Option<u64>,
    /// Unix milliseconds when this snapshot was measured.
    pub measured_at_ms: u64,
}

// Held across the whole measurement on purpose: a second caller blocks here
// and then reads the fresh cache rather than walking the same tree again.
static CACHE: Mutex<Option<(Instant, StorageStats)>> = Mutex::new(None);

/// Cached storage snapshot; re-measures when older than `CACHE_TTL` or when
/// `force` is set.
pub fn storage_stats(force: bool) -> Result<StorageStats> {
    let mut cache = CACHE.lock().unwrap_or_else(|poison| poison.into_inner());
    if !force {
        if let Some((at, stats)) = cache.as_ref() {
            if at.elapsed() < CACHE_TTL {
                return Ok(stats.clone());
            }
        }
    }
    let stats = measure(&load_workspace_records()?);
    *cache = Some((Instant::now(), stats.clone()));
    Ok(stats)
}

fn measure(records: &[WorkspaceRecord]) -> StorageStats {
    let targets = records
        .iter()
        .filter(|record| record.state != WorkspaceState::Archived)
        .filter_map(|record| {
            let path = workspace_path(record).ok()?;
            Some(Target {
                workspace_id: record.id.clone(),
                repo_id: record.repo_id.clone(),
                repo_name: record.repo_name.clone(),
                path,
            })
        })
        .collect::<Vec<_>>();
    let workspaces = measure_targets(&targets);
    let total_bytes = workspaces
        .iter()
        .filter(|w| !w.shared)
        .map(|w| w.bytes)
        .sum();
    let free_bytes = crate::data_dir::data_dir()
        .ok()
        .and_then(|dir| free_space(&dir));
    StorageStats {
        workspaces,
        total_bytes,
        free_bytes,
        measured_at_ms: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
    }
}

struct Target {
    workspace_id: String,
    repo_id: String,
    repo_name: String,
    path: PathBuf,
}

fn measure_targets(targets: &[Target]) -> Vec<WorkspaceStorage> {
    // Shared across workspaces so a file hard-linked into several worktrees
    // is only counted once.
    let mut seen_links = HashSet::new();
    let mut measured: HashMap<&Path, u64> = HashMap::new();
    let mut out = Vec::new();
    for target in targets {
        // A workspace whose directory is gone has nothing to report.
        if !target.path.is_dir() {
            continue;
        }
        let shared = measured.contains_key(target.path.as_path());
        let bytes = *measured
            .entry(target.path.as_path())
            .or_insert_with(|| dir_size(&target.path, &mut seen_links));
        out.push(WorkspaceStorage {
            workspace_id: target.workspace_id.clone(),
            repo_id: target.repo_id.clone(),
            repo_name: target.repo_name.clone(),
            bytes,
            shared,
        });
    }
    out
}

/// On-disk size of everything under `root`, without following symlinks.
/// Unreadable entries are skipped: a best-effort number beats an error for a
/// sidebar readout.
fn dir_size(root: &Path, seen_links: &mut HashSet<(u64, u64)>) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                stack.push(entry.path());
            }
            total += allocated_bytes(&meta, seen_links);
        }
    }
    total
}

#[cfg(unix)]
fn allocated_bytes(meta: &std::fs::Metadata, seen_links: &mut HashSet<(u64, u64)>) -> u64 {
    use std::os::unix::fs::MetadataExt;
    if !meta.is_dir() && meta.nlink() > 1 && !seen_links.insert((meta.dev(), meta.ino())) {
        return 0;
    }
    // Allocated blocks, not logical length, so sparse files and APFS
    // compression report what they really cost.
    meta.blocks() * 512
}

#[cfg(not(unix))]
fn allocated_bytes(meta: &std::fs::Metadata, _seen_links: &mut HashSet<(u64, u64)>) -> u64 {
    meta.len()
}

#[cfg(unix)]
fn free_space(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c_path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: `c_path` is a valid NUL-terminated string and `stat` is a
    // properly sized out-pointer that statvfs fully initialises on success.
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), stat.as_mut_ptr()) };
    if rc != 0 {
        return None;
    }
    // SAFETY: statvfs returned 0, so the struct is initialised.
    let stat = unsafe { stat.assume_init() };
    Some(u64::from(stat.f_bavail).saturating_mul(stat.f_frsize))
}

#[cfg(not(unix))]
fn free_space(_path: &Path) -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dir_size_sums_nested_files_and_skips_symlink_targets() {
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("big.bin"), vec![1u8; 512 * 1024]).unwrap();

        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("a/b")).unwrap();
        std::fs::write(root.path().join("a/one.bin"), vec![1u8; 64 * 1024]).unwrap();
        std::fs::write(root.path().join("a/b/two.bin"), vec![1u8; 64 * 1024]).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path(), root.path().join("link")).unwrap();

        let size = dir_size(root.path(), &mut HashSet::new());

        assert!(size >= 128 * 1024, "both files counted, got {size}");
        assert!(size < 400 * 1024, "symlink target not followed, got {size}");
    }

    #[cfg(unix)]
    #[test]
    fn hard_links_are_counted_once() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("one.bin"), vec![1u8; 256 * 1024]).unwrap();
        std::fs::hard_link(root.path().join("one.bin"), root.path().join("two.bin")).unwrap();

        let size = dir_size(root.path(), &mut HashSet::new());

        assert!(size >= 256 * 1024, "file counted, got {size}");
        assert!(size < 400 * 1024, "second link not counted, got {size}");
    }

    #[test]
    fn workspaces_sharing_a_directory_are_walked_once_and_flagged() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("one.bin"), vec![1u8; 64 * 1024]).unwrap();
        let target = |id: &str, path: &Path| Target {
            workspace_id: id.to_string(),
            repo_id: "repo".to_string(),
            repo_name: "repo".to_string(),
            path: path.to_path_buf(),
        };

        let out = measure_targets(&[
            target("a", root.path()),
            target("b", root.path()),
            target("gone", &root.path().join("missing")),
        ]);

        assert_eq!(out.len(), 2, "missing directory dropped");
        assert!(!out[0].shared);
        assert!(out[1].shared);
        assert_eq!(out[0].bytes, out[1].bytes);
        assert!(out[0].bytes >= 64 * 1024);
    }

    #[cfg(unix)]
    #[test]
    fn free_space_reports_something_for_an_existing_dir() {
        let root = tempfile::tempdir().unwrap();
        assert!(free_space(root.path()).is_some());
    }
}
