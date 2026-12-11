//! The CI launch test (spec #38, "Smoke"): with `ROCKY_LAUNCH_TEST=1` set,
//! the webview learns it is under test, checks that the sample note renders
//! (that a system font family reaches the engine, and that a folder opens as
//! a vault through the native core), and reports back; the
//! shell prints the report and exits with its verdict.
//! `apps/tauri/scripts/launch-test.mjs` drives it.

use serde::Serialize;
use tauri::AppHandle;

/// Printed before the report's JSON, so the driver can find it in the log.
const REPORT_PREFIX: &str = "ROCKY_LAUNCH_TEST_REPORT ";

/// A system font family the test expects a note to be able to use.
const DEFAULT_FONT: &str = "DejaVu Sans";

#[derive(Clone, Serialize)]
pub struct LaunchTest {
    #[serde(skip)]
    enabled: bool,
    /// From `ROCKY_LAUNCH_TEST_FONT`, else `DEFAULT_FONT`.
    font: String,
    /// A folder to open as a vault (`ROCKY_LAUNCH_TEST_VAULT`), if any.
    vault: Option<String>,
}

impl LaunchTest {
    pub fn from_env() -> Self {
        Self {
            enabled: std::env::var_os("ROCKY_LAUNCH_TEST").is_some_and(|value| value == "1"),
            font: std::env::var("ROCKY_LAUNCH_TEST_FONT")
                .unwrap_or_else(|_| DEFAULT_FONT.to_owned()),
            vault: std::env::var("ROCKY_LAUNCH_TEST_VAULT").ok(),
        }
    }

    pub const fn enabled(&self) -> bool {
        self.enabled
    }

    /// Tells the webview it is under test before any of its scripts run.
    pub fn init_script(&self) -> String {
        let config = serde_json::to_string(self).unwrap_or_else(|_| "{}".to_owned());
        format!("window.rockyLaunchTest = {config}")
    }
}

/// Prints the webview's report and quits: exit code 0 when `report.ok` is
/// true, 1 otherwise. Refused outside a launch test.
#[tauri::command]
pub fn launch_test_report(
    app: AppHandle,
    test: tauri::State<'_, LaunchTest>,
    report: serde_json::Value,
) -> Result<(), String> {
    if !test.enabled() {
        return Err("not running a launch test".into());
    }
    println!("{REPORT_PREFIX}{report}");
    let ok = report.get("ok").and_then(serde_json::Value::as_bool) == Some(true);
    app.exit(i32::from(!ok));
    Ok(())
}
