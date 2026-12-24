//! `e2e_perf_echo`: the command round trip of the performance gate (#3558 Design, "Command round
//! trip"). `scripts/perf/ui-probe.js` sends a 64-byte string 3,000 times and times each awaited
//! call in the page; the command does no work, so the time is the IPC path alone. It is `async`
//! like the app's commands, so it runs off the main thread as they do.

#[tauri::command]
pub async fn e2e_perf_echo(payload: String) -> String {
    payload
}
