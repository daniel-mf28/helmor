use super::common::{run_blocking, CmdResult};
use crate::sidecar::{ManagedSidecar, SidecarRequest};
use serde_json::json;
use std::time::Duration;

#[tauri::command]
pub async fn stop_background_task(
    sidecar: tauri::State<'_, ManagedSidecar>,
    session_id: String,
    handle: String,
) -> CmdResult<()> {
    let id = uuid::Uuid::new_v4().to_string();
    let rx = sidecar.subscribe(&id);
    let sent = sidecar.send(&SidecarRequest {
        id: id.clone(),
        method: "stopBackgroundTask".into(),
        params: json!({"sessionId":session_id,"handle":handle}),
    });
    let result = run_blocking(move || {
        sent?;
        let event = rx.recv_timeout(Duration::from_secs(10))?;
        match event.event_type() {
            "pong" => Ok(()),
            _ => anyhow::bail!(
                "{}",
                event.raw["message"]
                    .as_str()
                    .unwrap_or("Background task unavailable")
            ),
        }
    })
    .await;
    sidecar.unsubscribe(&id);
    result
}
