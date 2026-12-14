//! Test [`Host`]: settings in memory, a placeholder `sleep` process as
//! the "server" (optionally holding the launch open so requests queue
//! behind it), and a fake slot that records save / restore calls and
//! writes one byte per token where llama.cpp would write its file.

use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
        mpsc, Arc, Condvar, Mutex,
    },
    time::Duration,
};

use anyhow::Result;

use super::super::{
    chat_state::{Identity, IdentityInputs},
    launch::LaunchConfig,
    server::ServerInstance,
    settings::Settings,
};
use super::{
    host::{Host, Launched},
    runtime::{LiveServer, PropsSnapshot},
    slot_http::{SlotAction, SlotIo, SlotSnapshot},
    Manager,
};

#[derive(Default)]
pub(super) struct FakeHost {
    settings: Mutex<Settings>,
    launched: Mutex<Vec<String>>,
    /// While true, `launch` blocks (a slow cold load).
    hold: Mutex<bool>,
    released: Condvar,
    entered: Mutex<Option<mpsc::Sender<()>>>,
    pub(super) sleeping: AtomicBool,
    dir: Mutex<Option<tempfile::TempDir>>,
    /// Tokens the fake slot holds; `processing` = a request is running.
    pub(super) slot_tokens: AtomicU32,
    pub(super) slot_processing: AtomicBool,
    /// `save:<file>` / `restore:<file>` / `slots`, in order.
    slot_calls: Mutex<Vec<String>>,
    pub(super) fail_restore: AtomicBool,
    pub(super) free_bytes: AtomicU64,
    /// How long a save takes (bounded by the caller's timeout).
    pub(super) save_delay_ms: AtomicU64,
}

impl FakeHost {
    pub(super) fn new(model: &str) -> Arc<Self> {
        let host = Arc::new(Self::default());
        *host.dir.lock().unwrap() = Some(tempfile::tempdir().unwrap());
        host.free_bytes.store(u64::MAX / 4, Ordering::SeqCst);
        host.edit(|s| {
            s.enabled = true;
            s.model = model.into();
            s.idle_sleep_minutes = 5;
        });
        host
    }

    pub(super) fn edit(&self, f: impl FnOnce(&mut Settings)) {
        let mut s = self.settings.lock().unwrap();
        f(&mut s);
        s.revision += 1;
    }

    /// Save / restore calls so far (`slots` reads are left out).
    pub(super) fn slot_io_calls(&self) -> Vec<String> {
        self.slot_calls
            .lock()
            .unwrap()
            .iter()
            .filter(|c| *c != "slots")
            .cloned()
            .collect()
    }

    pub(super) fn launched(&self) -> Vec<String> {
        self.launched.lock().unwrap().clone()
    }

    /// Make the next launches block; returns a receiver signalled when
    /// one enters `launch`.
    pub(super) fn hold_launches(&self) -> mpsc::Receiver<()> {
        let (tx, rx) = mpsc::channel();
        *self.entered.lock().unwrap() = Some(tx);
        *self.hold.lock().unwrap() = true;
        rx
    }

    pub(super) fn release_launches(&self) {
        *self.hold.lock().unwrap() = false;
        self.released.notify_all();
    }
}

impl Host for FakeHost {
    fn settings(&self) -> Settings {
        self.settings.lock().unwrap().clone()
    }

    fn set_model(&self, path: &str) -> Result<()> {
        self.edit(|s| s.model = path.to_string());
        Ok(())
    }

    fn desired(&self, settings: &Settings) -> LaunchConfig {
        LaunchConfig {
            model: settings.model.trim().to_string(),
            context_tokens: settings
                .context_overrides
                .get("ctx")
                .copied()
                .unwrap_or(32_768),
            thinking: settings.thinking,
            idle_sleep_minutes: settings.idle_sleep_minutes,
            cache_ram_mib: 0,
            chat_state_on_disk: settings.chat_state_on_disk,
        }
    }

    fn launch(&self, config: &LaunchConfig, cancel: &Arc<AtomicBool>) -> Result<Launched> {
        if let Some(tx) = self.entered.lock().unwrap().as_ref() {
            let _ = tx.send(());
        }
        let mut hold = self.hold.lock().unwrap();
        while *hold {
            if cancel.load(Ordering::SeqCst) {
                anyhow::bail!(super::super::server::LOAD_CANCELLED);
            }
            hold = self
                .released
                .wait_timeout(hold, std::time::Duration::from_millis(20))
                .unwrap()
                .0;
        }
        drop(hold);
        let mut launched = self.launched.lock().unwrap();
        launched.push(config.model.clone());
        let dir = self.dir.lock().unwrap();
        let pid_path = dir
            .as_ref()
            .unwrap()
            .path()
            .join(format!("{}.pid", launched.len()));
        Ok(Launched {
            instance: ServerInstance {
                child: std::process::Command::new("sleep").arg("600").spawn()?,
                port: 0,
                token: format!("token-{}", launched.len()),
                pid_path,
                log_tag: "test",
            },
            no_thinking_kwargs: serde_json::Value::Null,
        })
    }

    fn attach(&self, _live: &LiveServer, _last_error: Arc<Mutex<Option<String>>>) {}

    fn probe(&self, _endpoint: &str, _token: &str) -> Result<PropsSnapshot> {
        Ok(PropsSnapshot {
            is_sleeping: self.sleeping.load(Ordering::SeqCst),
            n_ctx: Some(32_768),
        })
    }

    fn wake(&self, _endpoint: &str, _token: &str) {}

    fn slots(&self, _endpoint: &str, _token: &str) -> Result<SlotSnapshot> {
        self.slot_calls.lock().unwrap().push("slots".into());
        Ok(SlotSnapshot {
            processing: self.slot_processing.load(Ordering::SeqCst),
            tokens: self.slot_tokens.load(Ordering::SeqCst),
            ..SlotSnapshot::default()
        })
    }

    /// One byte per token, written where llama.cpp would write it.
    fn slot_io(
        &self,
        _endpoint: &str,
        _token: &str,
        action: SlotAction,
        filename: &str,
        timeout: Duration,
    ) -> Result<SlotIo> {
        let path = self.chat_state_dir().join(filename);
        match action {
            SlotAction::Save => {
                self.slot_calls
                    .lock()
                    .unwrap()
                    .push(format!("save:{filename}"));
                let delay = Duration::from_millis(self.save_delay_ms.load(Ordering::SeqCst));
                if delay > timeout {
                    std::thread::sleep(timeout);
                    anyhow::bail!("slot save timed out");
                }
                std::thread::sleep(delay);
                let tokens = self.slot_tokens.load(Ordering::SeqCst);
                std::fs::write(&path, vec![0u8; tokens as usize])?;
                Ok(SlotIo {
                    tokens,
                    bytes: u64::from(tokens),
                })
            }
            SlotAction::Restore => {
                self.slot_calls
                    .lock()
                    .unwrap()
                    .push(format!("restore:{filename}"));
                if self.fail_restore.load(Ordering::SeqCst) {
                    self.slot_tokens.store(0, Ordering::SeqCst);
                    anyhow::bail!("slot restore failed: invalid slot save file");
                }
                let bytes = std::fs::metadata(&path)?.len();
                self.slot_tokens.store(bytes as u32, Ordering::SeqCst);
                Ok(SlotIo {
                    tokens: bytes as u32,
                    bytes,
                })
            }
        }
    }

    fn chat_state_dir(&self) -> PathBuf {
        self.dir
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .path()
            .join("chat-state")
    }

    fn identity(&self, config: &LaunchConfig) -> Identity {
        Identity::new(IdentityInputs {
            files: &[PathBuf::from(&config.model)],
            context_tokens: config.context_tokens,
            thinking: config.thinking,
            template_kwargs: "{}".into(),
            gpu_layers: "99",
            runtime: None,
        })
    }

    fn free_bytes(&self, _dir: &Path) -> Option<u64> {
        Some(self.free_bytes.load(Ordering::SeqCst))
    }

    fn kv_bytes_per_token(&self, _model: &str) -> u32 {
        1
    }
}

/// Manager with short chat-save timing (idle save after `idle_due`).
pub(super) fn manager_with_timing(host: &Arc<FakeHost>, idle_due: Duration) -> Arc<Manager> {
    Arc::new(Manager::with_save_timing(
        Arc::clone(host) as Arc<dyn Host>,
        super::idle_save::SaveTiming {
            tick: Duration::from_millis(10),
            due_override: Some(idle_due),
            kill_save: Duration::from_millis(300),
            quit_save: Duration::from_millis(300),
            handover_save: Duration::from_millis(300),
        },
    ))
}

pub(super) fn manager(host: &Arc<FakeHost>) -> Arc<Manager> {
    Arc::new(Manager::with_host(Arc::clone(host) as Arc<dyn Host>))
}
