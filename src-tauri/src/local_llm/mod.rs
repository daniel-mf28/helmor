//! Foundational local-LLM infrastructure: bundled `llama-server` lifecycle,
//! GGUF model catalog, OpenAI-compatible chat client, hardware-aware
//! context budgeting. Today this powers session-title generation and the
//! Voice Pilot endpoint; future on-device features (commit drafts,
//! code-review hints, …) layer on top.

pub mod asset_provider;
mod budget;
pub mod catalog;
mod chat;
pub mod chat_state;
mod context;
pub mod discover;
pub mod gguf;
pub mod hardware;
mod launch;
mod manager;
mod ready;
mod server;
mod settings;
mod text;
mod thinking;
mod title;

pub use asset_provider::CatalogAssetProvider;
pub use budget::MemoryBudget;
pub use catalog::CatalogEntry;
pub use context::{
    budget_for, custom_override_key, default_context_for_path, set_context_override,
    MIN_CONTEXT_TOKENS,
};
pub use hardware::HardwareSnapshot;
pub use manager::{
    sweep_orphan_server, AgentEndpoint, AgentReservation, Manager, ReadingProgress, ReadingStage,
    TurnLease,
};
pub use ready::StartCancelled;
pub use settings::{
    load_settings, set_active_model_path, update_settings, Endpoint, Phase, Settings,
    SettingsPatch, Status, IDLE_SLEEP_CHOICES,
};
pub use text::truncate_middle;

const SETTINGS_KEY: &str = "app.local_llm";
// Alias the bundled `llama-server` advertises to the OpenAI-compatible
// API. Frontends POST to `model: helmor-local`.
pub const API_MODEL: &str = "helmor-local";
/// Smallest context window a coding-agent turn can run in. The trimmed
/// instructions + tools are ~2.6K tokens; the rest holds the conversation,
/// tool output (capped by `agents::streaming::local_context`) and replies.
pub const MIN_AGENT_CONTEXT_TOKENS: u32 = 32_768;
const GPU_LAYERS: &str = "99";
const REASONING_MODE: &str = "off";
const LOG_TAG: &str = "local-llm";
const CHAT_MAX_TOKENS: u32 = 192;
const WARMUP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);
