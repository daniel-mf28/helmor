//! Context saver for local-model turns: caps how much tool output reaches a
//! small on-device context window, using the Claude CLI's own limits. Large
//! Bash output is spilled to a file by the CLI (`bashOutputMaxChars`: the
//! model gets a preview plus the path); file reads and MCP results are
//! capped in tokens.
//!
//! Every budget scales with the server's context window so bigger windows
//! keep more inline.

use serde_json::{Map, Value};

/// Per-turn output budgets derived from the context window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Budgets {
    /// Characters of Bash output kept inline (the rest is spilled to a file).
    pub inline_chars: u32,
    /// Tokens one file read (or MCP result) may return.
    pub read_tokens: u32,
}

impl Budgets {
    /// A 32K window keeps ~8K chars (~2K tokens) of Bash output inline and
    /// reads at most ~4K tokens of a file per call.
    pub fn for_window(context_tokens: u32) -> Self {
        Self {
            // CLI clamps bashOutputMaxChars to 4000..=128000.
            inline_chars: (context_tokens / 4).clamp(4_000, 30_000),
            read_tokens: (context_tokens / 8).clamp(4_000, 25_000),
        }
    }
}

/// Env additions for the Claude CLI.
pub fn insert_env(env: &mut Map<String, Value>, budgets: Budgets) {
    let read = budgets.read_tokens.to_string();
    for (key, value) in [
        ("CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS", read.as_str()),
        ("MAX_MCP_OUTPUT_TOKENS", read.as_str()),
        // Commit/PR how-to text in the Bash tool description.
        ("CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS", "1"),
    ] {
        env.insert(key.to_string(), Value::from(value));
    }
}

/// `--settings` additions for the Claude CLI.
pub fn insert_settings(settings: &mut Value, budgets: Budgets) {
    settings["bashOutputMaxChars"] = Value::from(budgets.inline_chars);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn budgets_scale_with_window_and_clamp() {
        assert_eq!(
            Budgets::for_window(32_768),
            Budgets {
                inline_chars: 8_192,
                read_tokens: 4_096
            }
        );
        assert_eq!(
            Budgets::for_window(4_096),
            Budgets {
                inline_chars: 4_000,
                read_tokens: 4_000
            }
        );
        assert_eq!(
            Budgets::for_window(262_144),
            Budgets {
                inline_chars: 30_000,
                read_tokens: 25_000
            }
        );
    }
}
