//! In-memory cache for "does `<remote>` carry `<branch>`?" answers.
//!
//! The forge status pollers (PR header, CI checks) fall back to a network
//! `git ls-remote` whenever a workspace branch has no local remote-tracking
//! ref — i.e. on every poll for every branch that was never pushed. Without
//! a cache that is one GitHub round trip (~1 s, unbounded when offline) per
//! poll, forever. This module remembers the answer per
//! `(workspace dir, remote, branch)`:
//!
//! - present / absent answers live for [`ANSWER_TTL`];
//! - network failures back off exponentially (starting at
//!   [`FAILURE_BACKOFF_BASE`], capped at [`FAILURE_BACKOFF_MAX`]) and keep
//!   serving the last known answer (or `false`) meanwhile;
//! - only one probe per key runs at a time — concurrent pollers get the
//!   cached / fallback answer instead of stacking up more `ls-remote`s.
//!
//! Correctness hinges on invalidation, so a newly pushed branch shows up
//! promptly: Helmor's own push path, the git watcher (any `refs/` change,
//! which covers agent-driven `git push` and background fetches), and an
//! explicit user/lifecycle refresh all call [`invalidate_all`] or
//! [`invalidate_workspace`]. An invalidation that lands while a probe is in
//! flight discards that probe's result (per-probe token check), so a stale
//! "absent" can never be written after a push.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// How long a definitive present/absent answer is trusted. Invalidation
/// (push, refs change, explicit refresh) short-circuits it.
pub const ANSWER_TTL: Duration = Duration::from_secs(5 * 60);
/// First retry delay after a failed / timed-out probe. Doubles per
/// consecutive failure up to [`FAILURE_BACKOFF_MAX`].
pub const FAILURE_BACKOFF_BASE: Duration = Duration::from_secs(30);
pub const FAILURE_BACKOFF_MAX: Duration = Duration::from_secs(5 * 60);
/// A probe marked in-flight for longer than this is considered abandoned
/// (e.g. the probing thread panicked) and another caller may retry.
const IN_FLIGHT_STALE_AFTER: Duration = Duration::from_secs(60);

/// Outcome of a single network probe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteBranchProbe {
    Present,
    Absent,
    /// Network error, auth failure, or timeout — no definitive answer.
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct CacheKey {
    workspace_dir: PathBuf,
    remote: String,
    branch: String,
}

#[derive(Debug, Clone)]
struct Entry {
    /// Last definitive answer, if we ever got one.
    known: Option<bool>,
    /// Cached answer (or fallback) is served until this instant.
    fresh_until: Option<Instant>,
    consecutive_failures: u32,
    /// Set while a probe runs: when it started and the token it must
    /// present to [`RemoteBranchCache::finish`] for its result to count.
    in_flight: Option<(Instant, u64)>,
}

/// What the caller should do after consulting the cache.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CacheDecision {
    /// Serve this value; no network call.
    Hit(bool),
    /// Run the probe, then report back via [`RemoteBranchCache::finish`]
    /// with this token.
    Probe { token: u64 },
}

/// Pure cache state. Time is passed in so tests can drive TTL / backoff
/// deterministically; the process-wide instance lives behind [`global`].
#[derive(Debug, Default)]
pub struct RemoteBranchCache {
    entries: HashMap<CacheKey, Entry>,
    next_token: u64,
}

fn key(workspace_dir: &Path, remote: &str, branch: &str) -> CacheKey {
    CacheKey {
        workspace_dir: workspace_dir.to_path_buf(),
        remote: remote.to_string(),
        branch: branch.to_string(),
    }
}

fn failure_backoff(consecutive_failures: u32) -> Duration {
    let shift = consecutive_failures.saturating_sub(1).min(16);
    FAILURE_BACKOFF_BASE
        .saturating_mul(1u32 << shift)
        .min(FAILURE_BACKOFF_MAX)
}

impl RemoteBranchCache {
    pub fn begin(
        &mut self,
        workspace_dir: &Path,
        remote: &str,
        branch: &str,
        now: Instant,
    ) -> CacheDecision {
        let token = self.next_token;
        self.next_token = self.next_token.wrapping_add(1);
        let entry = self
            .entries
            .entry(key(workspace_dir, remote, branch))
            .or_insert(Entry {
                known: None,
                fresh_until: None,
                consecutive_failures: 0,
                in_flight: None,
            });

        if entry.fresh_until.is_some_and(|until| now < until) {
            return CacheDecision::Hit(entry.known.unwrap_or(false));
        }
        if let Some((started, _)) = entry.in_flight {
            if now.saturating_duration_since(started) < IN_FLIGHT_STALE_AFTER {
                // Someone else is already asking the remote; don't pile on.
                return CacheDecision::Hit(entry.known.unwrap_or(false));
            }
        }
        entry.in_flight = Some((now, token));
        CacheDecision::Probe { token }
    }

    /// Record a probe result and return the value the caller should use.
    pub fn finish(
        &mut self,
        workspace_dir: &Path,
        remote: &str,
        branch: &str,
        token: u64,
        probe: RemoteBranchProbe,
        now: Instant,
    ) -> bool {
        let fresh_answer = match probe {
            RemoteBranchProbe::Present => Some(true),
            RemoteBranchProbe::Absent => Some(false),
            RemoteBranchProbe::Failed => None,
        };
        let entry = self
            .entries
            .get_mut(&key(workspace_dir, remote, branch))
            .filter(|entry| entry.in_flight.is_some_and(|(_, t)| t == token));
        let Some(entry) = entry else {
            // Invalidated while the probe was running (e.g. a push landed),
            // or superseded by a newer probe. The answer may predate the
            // push — use it for this call only, never cache it, so the next
            // poll re-probes.
            return fresh_answer.unwrap_or(false);
        };
        entry.in_flight = None;
        match fresh_answer {
            Some(answer) => {
                entry.known = Some(answer);
                entry.consecutive_failures = 0;
                entry.fresh_until = Some(now + ANSWER_TTL);
                answer
            }
            None => {
                entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
                entry.fresh_until = Some(now + failure_backoff(entry.consecutive_failures));
                entry.known.unwrap_or(false)
            }
        }
    }

    pub fn invalidate_all(&mut self) {
        self.entries.clear();
    }

    pub fn invalidate_workspace(&mut self, workspace_dir: &Path) {
        self.entries
            .retain(|key, _| key.workspace_dir.as_path() != workspace_dir);
    }
}

fn global() -> &'static Mutex<RemoteBranchCache> {
    static CACHE: OnceLock<Mutex<RemoteBranchCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(RemoteBranchCache::default()))
}

fn with_global<T>(f: impl FnOnce(&mut RemoteBranchCache) -> T) -> T {
    let mut guard = global()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    f(&mut guard)
}

/// Cached lookup. `probe` runs (outside the lock) only on a miss.
pub fn lookup(
    workspace_dir: &Path,
    remote: &str,
    branch: &str,
    probe: impl FnOnce() -> RemoteBranchProbe,
) -> bool {
    let decision = with_global(|cache| cache.begin(workspace_dir, remote, branch, Instant::now()));
    let token = match decision {
        CacheDecision::Hit(value) => return value,
        CacheDecision::Probe { token } => token,
    };
    let result = probe();
    with_global(|cache| cache.finish(workspace_dir, remote, branch, token, result, Instant::now()))
}

/// Forget every cached answer. Called when any watched `refs/` changes
/// (push, fetch, commit) and on explicit refresh.
pub fn invalidate_all() {
    with_global(RemoteBranchCache::invalidate_all);
}

/// Forget cached answers for one worktree (e.g. right after Helmor pushes it).
pub fn invalidate_workspace(workspace_dir: &Path) {
    with_global(|cache| cache.invalidate_workspace(workspace_dir));
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIR: &str = "/tmp/ws";

    fn begin(cache: &mut RemoteBranchCache, now: Instant) -> CacheDecision {
        cache.begin(Path::new(DIR), "origin", "feature/x", now)
    }

    fn finish(
        cache: &mut RemoteBranchCache,
        token: u64,
        probe: RemoteBranchProbe,
        now: Instant,
    ) -> bool {
        cache.finish(Path::new(DIR), "origin", "feature/x", token, probe, now)
    }

    fn expect_probe(decision: CacheDecision) -> u64 {
        match decision {
            CacheDecision::Probe { token } => token,
            other => panic!("expected a probe, got {other:?}"),
        }
    }

    #[test]
    fn first_lookup_misses_then_negative_answer_is_cached() {
        let mut cache = RemoteBranchCache::default();
        let t0 = Instant::now();
        let token = expect_probe(begin(&mut cache, t0));
        assert!(!finish(&mut cache, token, RemoteBranchProbe::Absent, t0));
        assert_eq!(
            begin(&mut cache, t0 + Duration::from_secs(10)),
            CacheDecision::Hit(false)
        );
        assert_eq!(
            begin(&mut cache, t0 + ANSWER_TTL - Duration::from_secs(1)),
            CacheDecision::Hit(false)
        );
    }

    #[test]
    fn positive_answer_is_cached() {
        let mut cache = RemoteBranchCache::default();
        let t0 = Instant::now();
        let token = expect_probe(begin(&mut cache, t0));
        assert!(finish(&mut cache, token, RemoteBranchProbe::Present, t0));
        assert_eq!(
            begin(&mut cache, t0 + Duration::from_secs(60)),
            CacheDecision::Hit(true)
        );
    }

    #[test]
    fn answer_expires_after_ttl() {
        let mut cache = RemoteBranchCache::default();
        let t0 = Instant::now();
        let token = expect_probe(begin(&mut cache, t0));
        finish(&mut cache, token, RemoteBranchProbe::Absent, t0);
        expect_probe(begin(&mut cache, t0 + ANSWER_TTL));
    }

    #[test]
    fn keys_are_independent() {
        let mut cache = RemoteBranchCache::default();
        let t0 = Instant::now();
        let token = expect_probe(begin(&mut cache, t0));
        finish(&mut cache, token, RemoteBranchProbe::Absent, t0);
        expect_probe(cache.begin(Path::new(DIR), "origin", "feature/y", t0));
        expect_probe(cache.begin(Path::new("/tmp/other"), "origin", "feature/x", t0));
        expect_probe(cache.begin(Path::new(DIR), "upstream", "feature/x", t0));
    }

    #[test]
    fn invalidate_workspace_forces_reprobe_after_push() {
        let mut cache = RemoteBranchCache::default();
        let t0 = Instant::now();
        let token = expect_probe(begin(&mut cache, t0));
        finish(&mut cache, token, RemoteBranchProbe::Absent, t0);
        assert_eq!(begin(&mut cache, t0), CacheDecision::Hit(false));

        // Helmor pushes the branch.
        cache.invalidate_workspace(Path::new(DIR));
        let t1 = t0 + Duration::from_secs(1);
        let token = expect_probe(begin(&mut cache, t1));
        assert!(finish(&mut cache, token, RemoteBranchProbe::Present, t1));
        assert_eq!(begin(&mut cache, t1), CacheDecision::Hit(true));
    }

    #[test]
    fn invalidate_workspace_leaves_other_workspaces_cached() {
        let mut cache = RemoteBranchCache::default();
        let t0 = Instant::now();
        let other = Path::new("/tmp/other");
        let token = expect_probe(cache.begin(other, "origin", "b", t0));
        cache.finish(other, "origin", "b", token, RemoteBranchProbe::Absent, t0);
        cache.invalidate_workspace(Path::new(DIR));
        assert_eq!(
            cache.begin(other, "origin", "b", t0),
            CacheDecision::Hit(false)
        );
    }

    #[test]
    fn invalidating_another_workspace_mid_probe_keeps_this_result() {
        let mut cache = RemoteBranchCache::default();
        let t0 = Instant::now();
        let token = expect_probe(begin(&mut cache, t0));
        cache.invalidate_workspace(Path::new("/tmp/other"));
        finish(&mut cache, token, RemoteBranchProbe::Absent, t0);
        assert_eq!(begin(&mut cache, t0), CacheDecision::Hit(false));
    }

    #[test]
    fn invalidate_all_forces_reprobe() {
        let mut cache = RemoteBranchCache::default();
        let t0 = Instant::now();
        let token = expect_probe(begin(&mut cache, t0));
        finish(&mut cache, token, RemoteBranchProbe::Absent, t0);
        cache.invalidate_all();
        expect_probe(begin(&mut cache, t0));
    }

    #[test]
    fn invalidation_during_probe_discards_stale_negative() {
        let mut cache = RemoteBranchCache::default();
        let t0 = Instant::now();
        let token = expect_probe(begin(&mut cache, t0));
        // Push lands while the (pre-push) ls-remote is still running.
        cache.invalidate_workspace(Path::new(DIR));
        assert!(!finish(&mut cache, token, RemoteBranchProbe::Absent, t0));
        // The stale "absent" must not be cached: next poll probes again.
        expect_probe(begin(&mut cache, t0 + Duration::from_secs(1)));
    }

    #[test]
    fn concurrent_lookup_does_not_start_second_probe() {
        let mut cache = RemoteBranchCache::default();
        let t0 = Instant::now();
        expect_probe(begin(&mut cache, t0));
        assert_eq!(
            begin(&mut cache, t0 + Duration::from_secs(1)),
            CacheDecision::Hit(false)
        );
        // An abandoned probe doesn't block forever.
        expect_probe(begin(&mut cache, t0 + IN_FLIGHT_STALE_AFTER));
    }

    #[test]
    fn failures_back_off_exponentially_and_keep_last_known_answer() {
        let mut cache = RemoteBranchCache::default();
        let mut now = Instant::now();
        let token = expect_probe(begin(&mut cache, now));
        finish(&mut cache, token, RemoteBranchProbe::Present, now);

        now += ANSWER_TTL;
        let token = expect_probe(begin(&mut cache, now));
        // Offline: serve the last known answer rather than flipping to false.
        assert!(finish(&mut cache, token, RemoteBranchProbe::Failed, now));
        assert_eq!(
            begin(
                &mut cache,
                now + FAILURE_BACKOFF_BASE - Duration::from_secs(1)
            ),
            CacheDecision::Hit(true)
        );

        now += FAILURE_BACKOFF_BASE;
        let token = expect_probe(begin(&mut cache, now));
        finish(&mut cache, token, RemoteBranchProbe::Failed, now);
        // Second failure: backoff doubled.
        assert_eq!(
            begin(&mut cache, now + FAILURE_BACKOFF_BASE),
            CacheDecision::Hit(true)
        );
        expect_probe(begin(&mut cache, now + FAILURE_BACKOFF_BASE * 2));
    }

    #[test]
    fn failure_backoff_is_capped() {
        assert_eq!(failure_backoff(1), FAILURE_BACKOFF_BASE);
        assert_eq!(failure_backoff(2), FAILURE_BACKOFF_BASE * 2);
        assert_eq!(failure_backoff(50), FAILURE_BACKOFF_MAX);
    }

    #[test]
    fn failure_without_prior_answer_reports_unpublished() {
        let mut cache = RemoteBranchCache::default();
        let t0 = Instant::now();
        let token = expect_probe(begin(&mut cache, t0));
        assert!(!finish(&mut cache, token, RemoteBranchProbe::Failed, t0));
        assert_eq!(begin(&mut cache, t0), CacheDecision::Hit(false));
    }

    #[test]
    fn success_after_failure_resets_backoff() {
        let mut cache = RemoteBranchCache::default();
        let mut now = Instant::now();
        let token = expect_probe(begin(&mut cache, now));
        finish(&mut cache, token, RemoteBranchProbe::Failed, now);
        now += FAILURE_BACKOFF_BASE;
        let token = expect_probe(begin(&mut cache, now));
        assert!(finish(&mut cache, token, RemoteBranchProbe::Present, now));
        now += ANSWER_TTL;
        let token = expect_probe(begin(&mut cache, now));
        finish(&mut cache, token, RemoteBranchProbe::Failed, now);
        // Counter reset → first-step backoff again, not the doubled one.
        expect_probe(begin(&mut cache, now + FAILURE_BACKOFF_BASE));
    }
}
