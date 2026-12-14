//! Picker entries retired because a newer model of the same family replaced
//! them, mapped to that replacement.
//!
//! "Retired" means *no longer advertised* in the picker — NOT unresolvable.
//! Every id here is still accepted by the bundled CLI, and `resolve_model`
//! passes unknown ids straight through, so sessions already pinned to one keep
//! running on it unchanged. The mapping is only used to carry *picker
//! visibility* forward (a user who enabled the old model sees its successor)
//! and to pick a deliberate fallback when a stored default no longer lists.
//!
//! MUST stay in sync with `RETIRED_MODEL_SUCCESSORS` in
//! `src/lib/provider-config.ts`.

/// `(retired id, successor id)`. Successors must be live catalog entries.
pub const RETIRED_MODEL_SUCCESSORS: &[(&str, &str)] = &[
    // Claude: Fable 5.2 (claude-code >= 2.1.346) replaces Fable 5.
    ("claude-fable-5[1m]", "claude-fable-5-2[1m]"),
    // Claude: Opus 5.5 replaces every older pinned Opus.
    ("claude-opus-5[1m]", "claude-opus-5-5[1m]"),
    ("claude-opus-4-8[1m]", "claude-opus-5-5[1m]"),
    ("claude-opus-4-7[1m]", "claude-opus-5-5[1m]"),
    ("claude-opus-4-6[1m]", "claude-opus-5-5[1m]"),
    // Codex (0.177.4 catalog): newest model of each family.
    ("gpt-6-sol", "gpt-6.2-sol"),
    ("gpt-5.6-sol", "gpt-6.2-sol"),
    ("gpt-6-astra", "gpt-6.3-astra"),
    ("gpt-5.6-terra", "gpt-6.1-terra"),
    ("gpt-5.6-luna", "gpt-6-luna"),
];

pub fn successor_for(model_id: &str) -> Option<&'static str> {
    RETIRED_MODEL_SUCCESSORS
        .iter()
        .find(|(retired, _)| *retired == model_id)
        .map(|(_, successor)| *successor)
}

/// Rewrite a stored enabled-models list so each retired id counts as its
/// successor. Read-time only: the stored setting is left untouched until the
/// user next edits it. Order is kept and duplicates are dropped.
pub fn expand_retired_enabled_ids(ids: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(ids.len());
    for id in ids {
        let id = successor_for(&id).map_or(id, str::to_string);
        if !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_successor_is_a_live_catalog_entry_and_never_retired() {
        let sections = super::super::model_sections_for_inputs(Vec::new(), Vec::new());
        let live: Vec<&str> = sections
            .iter()
            .flat_map(|s| s.options.iter().map(|o| o.id.as_str()))
            .collect();
        for (retired, successor) in RETIRED_MODEL_SUCCESSORS {
            assert!(live.contains(successor), "{successor} must be listed");
            assert!(!live.contains(retired), "{retired} must not be listed");
            assert!(successor_for(successor).is_none(), "no chains");
        }
    }

    #[test]
    fn expands_retired_ids_in_order_without_duplicates() {
        let ids = ["gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.5"]
            .map(str::to_string)
            .to_vec();
        assert_eq!(
            expand_retired_enabled_ids(ids),
            vec!["gpt-6.2-sol", "gpt-6-luna", "gpt-5.5"]
        );
    }

    #[test]
    fn retired_ids_still_resolve_to_themselves() {
        let _env = crate::testkit::TestEnv::new("retired-ids-still-resolve");
        for (retired, _) in RETIRED_MODEL_SUCCESSORS {
            let resolved = super::super::resolve_model(retired, None);
            assert_eq!(resolved.cli_model, *retired, "no silent migration");
            let expected = if retired.starts_with("gpt-") {
                "codex"
            } else {
                "claude"
            };
            assert_eq!(resolved.provider, expected);
        }
    }
}
