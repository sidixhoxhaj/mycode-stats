//! Release checks for installs the updater can't replace: Linux .deb and .rpm (ADR 0017).
//! Mac and Windows update through the Tauri updater plugin in the app shell.

use serde_json::Value;
use std::time::Duration;

/// Written by the release workflow next to the installers of the newest release.
pub const LATEST_JSON: &str =
    "https://github.com/sidixhoxhaj/mycode-stats/releases/latest/download/latest.json";

/// The newest released version, e.g. "1.2.0". Sends nothing but the request itself.
pub fn latest_version() -> Result<String, String> {
    let body = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(15))
        .try_proxy_from_env(true)
        .build()
        .get(LATEST_JSON)
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(code, _) => {
                format!("GitHub answered {code} for the latest release.")
            }
            other => format!("Couldn't reach GitHub: {other}"),
        })?
        .into_string()
        .map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_str(&body).map_err(|_| "The release info couldn't be read.")?;
    v["version"]
        .as_str()
        .map(|s| s.trim_start_matches('v').to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "The release info has no version.".into())
}

/// Whether `latest` is a higher version than `current` ("1.10.0" > "1.9.2"). A pre-release
/// suffix ("-beta.1") is ignored; anything unreadable counts as not newer.
pub fn is_newer(latest: &str, current: &str) -> bool {
    fn parts(v: &str) -> Option<Vec<u64>> {
        let core = v.trim().trim_start_matches('v').split(['-', '+']).next()?;
        core.split('.').map(|p| p.parse().ok()).collect()
    }
    match (parts(latest), parts(current)) {
        (Some(mut a), Some(mut b)) => {
            let n = a.len().max(b.len());
            a.resize(n, 0);
            b.resize(n, 0);
            a > b
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::is_newer;

    #[test]
    fn compares_versions_by_number() {
        assert!(is_newer("1.1.0", "1.0.0"));
        assert!(is_newer("1.10.0", "1.9.2"));
        assert!(is_newer("v2.0", "1.99.99"));
        assert!(!is_newer("1.0.0", "1.0.0"));
        assert!(!is_newer("1.0", "1.0.0"));
        assert!(!is_newer("0.9.9", "1.0.0"));
        assert!(!is_newer("garbage", "1.0.0"));
        assert!(!is_newer("1.2.0", ""));
    }
}
