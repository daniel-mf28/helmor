//! Pure decisions for chat state on disk: whether a save may happen (and
//! what it evicts), and whether a turn should restore. No I/O here.

/// Total disk the saved chats may use.
pub const BUDGET_BYTES: u64 = 4 * GIB;
/// Never leave less than this free on the data-dir volume.
pub const MIN_FREE_BYTES: u64 = 10 * GIB;
/// Below this, re-reading the chat is quick; not worth a file.
pub const MIN_SAVE_TOKENS: u32 = 4096;
const GIB: u64 = 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub budget: u64,
    pub min_free: u64,
    pub min_tokens: u32,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            budget: BUDGET_BYTES,
            min_free: MIN_FREE_BYTES,
            min_tokens: MIN_SAVE_TOKENS,
        }
    }
}

/// One saved chat, as far as the budget is concerned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Saved {
    pub session: String,
    pub bytes: u64,
    /// Unix seconds of the last save or restore (LRU order).
    pub last_used: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SkipReason {
    TooSmall,
    LargerThanBudget,
    LowDisk,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SaveDecision {
    /// Save, after deleting these (least recently used first).
    Save {
        evict: Vec<String>,
    },
    Skip(SkipReason),
}

/// May `session` write an `estimate`-byte state now? Its own previous file
/// is replaced, so it doesn't count toward the budget — but it is still
/// on disk while the new one is written, so it doesn't count as free
/// space either. Never evicts when the save would be refused anyway.
pub fn plan_save(
    session: &str,
    tokens: u32,
    estimate: u64,
    free_disk: u64,
    saved: &[Saved],
    limits: Limits,
) -> SaveDecision {
    if tokens < limits.min_tokens {
        return SaveDecision::Skip(SkipReason::TooSmall);
    }
    if estimate > limits.budget {
        return SaveDecision::Skip(SkipReason::LargerThanBudget);
    }
    let mut others: Vec<&Saved> = saved.iter().filter(|s| s.session != session).collect();
    others.sort_by_key(|s| s.last_used);
    let mut total: u64 = others.iter().map(|s| s.bytes).sum();
    let mut evict = Vec::new();
    let mut freed = 0;
    for oldest in others {
        if total + estimate <= limits.budget {
            break;
        }
        total -= oldest.bytes;
        freed += oldest.bytes;
        evict.push(oldest.session.clone());
    }
    if !leaves_enough_free(free_disk + freed, estimate, limits) {
        return SaveDecision::Skip(SkipReason::LowDisk);
    }
    SaveDecision::Save { evict }
}

/// Least recently used other chats to delete so the total fits `budget`.
pub fn evictions_to_fit(keep: &str, saved: &[Saved], budget: u64) -> Vec<String> {
    let mut total: u64 = saved.iter().map(|s| s.bytes).sum();
    let mut others: Vec<&Saved> = saved.iter().filter(|s| s.session != keep).collect();
    others.sort_by_key(|s| s.last_used);
    let mut evict = Vec::new();
    for oldest in others {
        if total <= budget {
            break;
        }
        total -= oldest.bytes;
        evict.push(oldest.session.clone());
    }
    evict
}

/// After the write: keep the file only if it's within budget and the
/// volume still has the reserve free.
pub fn keep_written(actual_bytes: u64, free_after: u64, limits: Limits) -> bool {
    actual_bytes <= limits.budget && free_after >= limits.min_free
}

fn leaves_enough_free(free: u64, write: u64, limits: Limits) -> bool {
    free.checked_sub(write)
        .is_some_and(|left| left >= limits.min_free)
}

/// Expected file size. Prior saves on the same model (bytes per token)
/// beat the KV-cache formula, which ignores recurrent state and context
/// checkpoints — hence its margin.
pub fn estimate_bytes(
    tokens: u32,
    known_bytes_per_token: Option<u64>,
    kv_bytes_per_token: u32,
) -> u64 {
    let tokens = u64::from(tokens);
    match known_bytes_per_token {
        Some(per) => tokens * per,
        None => tokens * u64::from(kv_bytes_per_token) * 5 / 4 + 64 * 1024 * 1024,
    }
}

/// Whose conversation the single slot holds, as far as Helmor knows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Owner {
    pub session: String,
    /// Tokens the slot held at this chat's last save or restore (the
    /// state on disk); `None` = nothing on disk matches the slot.
    pub tokens: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RestorePlan {
    /// The slot already holds this chat — nothing to do.
    AlreadyHeld,
    Restore,
    /// No usable file: the chat just reads its conversation.
    Nothing,
}

/// `slot_tokens` is what the slot holds right now (`/slots`), so a slot
/// emptied or overwritten behind Helmor's back isn't trusted.
pub fn plan_restore(
    owner: Option<&Owner>,
    session: &str,
    slot_tokens: Option<u32>,
    has_file: bool,
) -> RestorePlan {
    let held = owner.is_some_and(|o| {
        o.session == session
            && match (o.tokens, slot_tokens) {
                // Turns since only add tokens; fewer means overwritten.
                (Some(saved), Some(now)) => now > 0 && now >= saved,
                (None, Some(now)) => now > 0,
                (_, None) => false,
            }
    });
    if held {
        RestorePlan::AlreadyHeld
    } else if has_file {
        RestorePlan::Restore
    } else {
        RestorePlan::Nothing
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1024 * 1024;

    fn saved(session: &str, mib: u64, last_used: u64) -> Saved {
        Saved {
            session: session.into(),
            bytes: mib * MIB,
            last_used,
        }
    }

    fn limits() -> Limits {
        Limits {
            budget: 1000 * MIB,
            min_free: 500 * MIB,
            min_tokens: 4096,
        }
    }

    #[test]
    fn small_chats_and_oversized_states_are_not_saved() {
        let l = limits();
        assert_eq!(
            plan_save("a", 4095, MIB, 10 * GIB, &[], l),
            SaveDecision::Skip(SkipReason::TooSmall)
        );
        assert_eq!(
            plan_save("a", 100_000, 1001 * MIB, 10 * GIB, &[], l),
            SaveDecision::Skip(SkipReason::LargerThanBudget)
        );
    }

    #[test]
    fn evicts_least_recently_used_until_it_fits() {
        let all = [
            saved("old", 400, 1),
            saved("mid", 400, 2),
            saved("new", 100, 3),
        ];
        // 900 used + 300 → evict "old" only (500 + 300 <= 1000).
        assert_eq!(
            plan_save("a", 8000, 300 * MIB, 10 * GIB, &all, limits()),
            SaveDecision::Save {
                evict: vec!["old".into()]
            }
        );
        // 900 used + 700 → evict "old" and "mid".
        assert_eq!(
            plan_save("a", 8000, 700 * MIB, 10 * GIB, &all, limits()),
            SaveDecision::Save {
                evict: vec!["old".into(), "mid".into()]
            }
        );
    }

    #[test]
    fn own_previous_file_is_replaced_not_evicted() {
        let all = [saved("a", 900, 1), saved("b", 50, 2)];
        assert_eq!(
            plan_save("a", 8000, 900 * MIB, 10 * GIB, &all, limits()),
            SaveDecision::Save { evict: vec![] }
        );
    }

    #[test]
    fn low_disk_refuses_without_evicting() {
        let l = limits();
        // 700 free, 300 write → 400 left < 500 reserve.
        assert_eq!(
            plan_save("a", 8000, 300 * MIB, 700 * MIB, &[], l),
            SaveDecision::Skip(SkipReason::LowDisk)
        );
        // Its own old file is still on disk during the write: no credit.
        assert_eq!(
            plan_save("a", 8000, 300 * MIB, 700 * MIB, &[saved("a", 200, 1)], l),
            SaveDecision::Skip(SkipReason::LowDisk)
        );
        // Less free than the write itself.
        assert_eq!(
            plan_save("a", 8000, 300 * MIB, 100 * MIB, &[], l),
            SaveDecision::Skip(SkipReason::LowDisk)
        );
        // Eviction space counts toward the reserve.
        let all = [saved("old", 800, 1)];
        assert_eq!(
            plan_save("a", 8000, 400 * MIB, 200 * MIB, &all, l),
            SaveDecision::Save {
                evict: vec!["old".into()]
            }
        );
    }

    #[test]
    fn trims_others_when_a_save_came_out_larger() {
        let all = [
            saved("a", 700, 9),
            saved("old", 200, 1),
            saved("mid", 200, 2),
        ];
        assert_eq!(
            evictions_to_fit("a", &all, 1000 * MIB),
            vec!["old".to_string()]
        );
        assert!(evictions_to_fit("a", &all[..2], 1000 * MIB).is_empty());
    }

    #[test]
    fn written_file_is_kept_only_within_limits() {
        let l = limits();
        assert!(keep_written(900 * MIB, 600 * MIB, l));
        assert!(!keep_written(1001 * MIB, 600 * MIB, l));
        assert!(!keep_written(900 * MIB, 499 * MIB, l));
    }

    #[test]
    fn estimate_prefers_measured_ratio() {
        assert_eq!(estimate_bytes(1000, Some(12_300), 12_288), 12_300_000);
        let fallback = estimate_bytes(1000, None, 12_288);
        assert!(fallback > 1000 * 12_288, "formula keeps a margin");
    }

    #[test]
    fn restore_only_when_the_slot_does_not_hold_the_chat() {
        let me = Owner {
            session: "a".into(),
            tokens: Some(9000),
        };
        let other = Owner {
            session: "b".into(),
            tokens: Some(9000),
        };
        use RestorePlan::*;
        assert_eq!(plan_restore(Some(&me), "a", Some(9000), true), AlreadyHeld);
        // Slot emptied (sleep, new server) or overwritten behind our back.
        assert_eq!(plan_restore(Some(&me), "a", Some(0), true), Restore);
        assert_eq!(plan_restore(Some(&me), "a", Some(120), true), Restore);
        assert_eq!(
            plan_restore(Some(&me), "a", Some(9500), true),
            AlreadyHeld,
            "grew since the save"
        );
        assert_eq!(plan_restore(Some(&me), "a", None, true), Restore);
        assert_eq!(plan_restore(Some(&other), "a", Some(9000), true), Restore);
        assert_eq!(plan_restore(None, "a", Some(0), true), Restore);
        assert_eq!(plan_restore(None, "a", Some(0), false), Nothing);
        let unmeasured = Owner {
            session: "a".into(),
            tokens: None,
        };
        assert_eq!(
            plan_restore(Some(&unmeasured), "a", Some(10), true),
            AlreadyHeld
        );
        assert_eq!(plan_restore(Some(&unmeasured), "a", Some(0), true), Restore);
    }
}
