//! Model prices (USD per token). Live prices come from LiteLLM's public price list
//! (the same source ccusage uses); a built-in table is the offline fallback.

use crate::model::Tokens;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::time::{Duration, SystemTime};

pub const LITELLM_URL: &str =
    "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Price {
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write_5m: f64,
    pub cache_write_1h: f64,
}

impl Price {
    /// Build from per-million prices. Cache prices follow Anthropic's multipliers
    /// unless given (OpenAI has no cache writes, so they are never used there).
    fn per_m(input: f64, output: f64, cache_read: f64) -> Self {
        let m = 1_000_000.0;
        Price {
            input: input / m,
            output: output / m,
            cache_read: cache_read / m,
            cache_write_5m: input * 1.25 / m,
            cache_write_1h: input * 2.0 / m,
        }
    }

    pub fn cost(&self, t: &Tokens) -> f64 {
        t.input as f64 * self.input
            + t.output as f64 * self.output
            + t.cache_read as f64 * self.cache_read
            + t.cache_write_5m as f64 * self.cache_write_5m
            + t.cache_write_1h as f64 * self.cache_write_1h
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Match {
    Exact,
    Estimated,
    Unknown,
}

pub struct Pricing {
    map: HashMap<String, Price>,
    pub source: String,
}

fn builtin_table() -> Vec<(&'static str, Price)> {
    vec![
        ("claude-opus-4", Price::per_m(15.0, 75.0, 1.5)),
        ("claude-opus-4-1", Price::per_m(15.0, 75.0, 1.5)),
        ("claude-opus-4-5", Price::per_m(5.0, 25.0, 0.5)),
        ("claude-opus-4-6", Price::per_m(5.0, 25.0, 0.5)),
        ("claude-sonnet-4", Price::per_m(3.0, 15.0, 0.3)),
        ("claude-sonnet-4-5", Price::per_m(3.0, 15.0, 0.3)),
        ("claude-sonnet-4-6", Price::per_m(3.0, 15.0, 0.3)),
        ("claude-3-7-sonnet", Price::per_m(3.0, 15.0, 0.3)),
        ("claude-haiku-4-5", Price::per_m(1.0, 5.0, 0.1)),
        ("claude-3-5-haiku", Price::per_m(0.8, 4.0, 0.08)),
        ("gpt-5", Price::per_m(1.25, 10.0, 0.125)),
        ("gpt-5-codex", Price::per_m(1.25, 10.0, 0.125)),
        ("gpt-5.1", Price::per_m(1.25, 10.0, 0.125)),
        ("gpt-5.1-codex", Price::per_m(1.25, 10.0, 0.125)),
        ("gpt-5.1-codex-max", Price::per_m(1.25, 10.0, 0.125)),
        ("gpt-5.2", Price::per_m(1.75, 14.0, 0.175)),
        ("gpt-5-mini", Price::per_m(0.25, 2.0, 0.025)),
        ("gpt-5.1-codex-mini", Price::per_m(0.25, 2.0, 0.025)),
        ("codex-mini-latest", Price::per_m(1.5, 6.0, 0.375)),
    ]
}

/// Family fallbacks for models newer than any known price.
fn family_fallback(model: &str) -> Option<Price> {
    let m = model.to_lowercase();
    if m.contains("opus") {
        Some(Price::per_m(5.0, 25.0, 0.5))
    } else if m.contains("sonnet") {
        Some(Price::per_m(3.0, 15.0, 0.3))
    } else if m.contains("haiku") {
        Some(Price::per_m(1.0, 5.0, 0.1))
    } else if m.contains("mini") && (m.contains("gpt") || m.contains("codex")) {
        Some(Price::per_m(0.25, 2.0, 0.025))
    } else if m.starts_with("gpt-") || m.contains("codex") {
        Some(Price::per_m(1.25, 10.0, 0.125))
    } else {
        None
    }
}

fn normalize(model: &str) -> String {
    let m = model.trim().to_lowercase();
    let m = m.rsplit('/').next().unwrap_or(&m).to_string();
    // Strip trailing date like -20250514 and "[1m]"-style suffixes.
    let m = m.split('[').next().unwrap_or(&m).to_string();
    let parts: Vec<&str> = m.split('-').collect();
    if let Some(last) = parts.last() {
        if last.len() == 8 && last.chars().all(|c| c.is_ascii_digit()) {
            return parts[..parts.len() - 1].join("-");
        }
    }
    m
}

impl Pricing {
    pub fn builtin() -> Self {
        let map = builtin_table()
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect();
        Pricing {
            map,
            source: "built-in".into(),
        }
    }

    pub fn from_litellm(json: &str) -> Option<Self> {
        let v: Value = serde_json::from_str(json).ok()?;
        let obj = v.as_object()?;
        let mut p = Pricing::builtin();
        let mut n = 0;
        for (key, e) in obj {
            let Some(input) = e["input_cost_per_token"].as_f64() else {
                continue;
            };
            let Some(output) = e["output_cost_per_token"].as_f64() else {
                continue;
            };
            let provider = e["litellm_provider"].as_str().unwrap_or("");
            if !matches!(provider, "anthropic" | "openai") {
                continue;
            }
            let price = Price {
                input,
                output,
                cache_read: e["cache_read_input_token_cost"]
                    .as_f64()
                    .unwrap_or(input * 0.1),
                cache_write_5m: e["cache_creation_input_token_cost"]
                    .as_f64()
                    .unwrap_or(input * 1.25),
                cache_write_1h: e["cache_creation_input_token_cost_above_1hr"]
                    .as_f64()
                    .unwrap_or(input * 2.0),
            };
            p.map.insert(normalize(key), price);
            p.map.insert(key.to_lowercase(), price);
            n += 1;
        }
        if n == 0 {
            return None;
        }
        p.source = "LiteLLM price list".into();
        Some(p)
    }

    /// Use a cached price list if under a day old, else download it, else built-in.
    pub fn load(cache_file: Option<&Path>) -> Self {
        let fresh = |p: &Path| {
            p.metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| SystemTime::now().duration_since(t).ok())
                .map(|age| age < Duration::from_secs(24 * 3600))
                .unwrap_or(false)
        };
        if let Some(c) = cache_file {
            if fresh(c) {
                if let Some(p) = std::fs::read_to_string(c)
                    .ok()
                    .and_then(|s| Self::from_litellm(&s))
                {
                    return p;
                }
            }
        }
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(15))
            .try_proxy_from_env(true)
            .build();
        if let Ok(body) = agent
            .get(LITELLM_URL)
            .call()
            .and_then(|r| Ok(r.into_string()?))
        {
            if let Some(p) = Self::from_litellm(&body) {
                if let Some(c) = cache_file {
                    if let Some(dir) = c.parent() {
                        let _ = std::fs::create_dir_all(dir);
                    }
                    let _ = std::fs::write(c, &body);
                }
                return p;
            }
        }
        // Stale cache is still better than nothing.
        if let Some(p) = cache_file
            .and_then(|c| std::fs::read_to_string(c).ok())
            .and_then(|s| Self::from_litellm(&s))
        {
            return p;
        }
        Self::builtin()
    }

    pub fn lookup(&self, model: &str) -> (Option<Price>, Match) {
        let raw = model.to_lowercase();
        if let Some(p) = self.map.get(&raw) {
            return (Some(*p), Match::Exact);
        }
        let n = normalize(model);
        if let Some(p) = self.map.get(&n) {
            return (Some(*p), Match::Exact);
        }
        // "claude-opus-4.5" style → "claude-opus-4-5"
        let dashed = n.replace('.', "-");
        if n.starts_with("claude") {
            if let Some(p) = self.map.get(&dashed) {
                return (Some(*p), Match::Exact);
            }
        }
        match family_fallback(&n) {
            Some(p) => (Some(p), Match::Estimated),
            None => (None, Match::Unknown),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_dates() {
        assert_eq!(normalize("claude-sonnet-4-20250514"), "claude-sonnet-4");
        assert_eq!(normalize("anthropic/claude-opus-4-1"), "claude-opus-4-1");
    }

    #[test]
    fn builtin_lookup() {
        let p = Pricing::builtin();
        let (price, m) = p.lookup("claude-sonnet-4-5-20250929");
        assert_eq!(m, Match::Exact);
        let t = Tokens {
            input: 1_000_000,
            ..Default::default()
        };
        assert!((price.unwrap().cost(&t) - 3.0).abs() < 1e-9);
        assert_eq!(p.lookup("claude-opus-9").1, Match::Estimated);
        assert_eq!(p.lookup("llama").1, Match::Unknown);
    }
}
