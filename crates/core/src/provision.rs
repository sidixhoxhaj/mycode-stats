//! Sets up a Supabase project for sync with a personal access token (ADR 0016).
//!
//! The token is the user's own, from their Supabase account. It is used only during setup,
//! passed in for each call and never stored. The project's secret key is fetched once, kept in
//! memory to create the sync account, and dropped. Afterwards the app keeps what it keeps for
//! manual setup: the project URL, the publishable key and the user's own sign-in.

use crate::supabase::{self, AuthSession, SupabaseConfig};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const API: &str = "https://api.supabase.com/v1";

/// The schema, safe to run more than once: it also brings older projects up to date.
/// 0001–0004 create and update the tables under their old `mycode_` names; 0005 renames them
/// (ADR 0025). On a project that's already renamed only 0005 runs (see [`add_tables`]), since the
/// older files can't run against the views left under the old names.
pub const SCHEMA_SQL: [&str; 5] = [
    include_str!("../../../supabase/migrations/0001_init.sql"),
    include_str!("../../../supabase/migrations/0002_limits_and_settings.sql"),
    include_str!("../../../supabase/migrations/0003_session_features.sql"),
    include_str!("../../../supabase/migrations/0004_limit_resets.sql"),
    include_str!("../../../supabase/migrations/0005_rename_to_tokenusage.sql"),
];

/// The schema files to run on a project, given whether its tables already have the new names.
pub fn schema_for(renamed: bool) -> &'static [&'static str] {
    if renamed {
        &SCHEMA_SQL[4..]
    } else {
        &SCHEMA_SQL
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct Org {
    pub slug: String,
    pub name: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct Project {
    #[serde(rename = "ref")]
    pub reference: String,
    pub name: String,
    pub org: String,
    pub region: String,
    /// Running and reachable; paused projects can't be set up until restored.
    pub active: bool,
    /// Already has the Token Usage tables (set up from another device).
    pub has_tables: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct Overview {
    pub orgs: Vec<Org>,
    pub projects: Vec<Project>,
    /// The token can list organizations, so it may create a project. A token scoped to
    /// projects can't (Supabase's scoped tokens, since 2026).
    pub can_create: bool,
}

/// Regions a new project can use: (code, name).
pub const REGIONS: &[(&str, &str)] = &[
    ("eu-central-1", "Central EU (Frankfurt)"),
    ("eu-central-2", "Central Europe (Zurich)"),
    ("eu-west-1", "West EU (Ireland)"),
    ("eu-west-2", "West Europe (London)"),
    ("eu-west-3", "West EU (Paris)"),
    ("eu-north-1", "North EU (Stockholm)"),
    ("us-east-1", "East US (North Virginia)"),
    ("us-east-2", "East US (Ohio)"),
    ("us-west-1", "West US (North California)"),
    ("us-west-2", "West US (Oregon)"),
    ("ca-central-1", "Canada (Central)"),
    ("sa-east-1", "South America (São Paulo)"),
    ("ap-south-1", "South Asia (Mumbai)"),
    ("ap-southeast-1", "Southeast Asia (Singapore)"),
    ("ap-northeast-1", "Northeast Asia (Tokyo)"),
    ("ap-northeast-2", "Northeast Asia (Seoul)"),
    ("ap-east-1", "East Asia (Hong Kong)"),
    ("ap-southeast-2", "Oceania (Sydney)"),
];

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(60))
        .try_proxy_from_env(true)
        .build()
}

/// "This token is missing …" from a 403 that lists `missing_permissions`, if it does.
fn missing_permissions(body: &Value) -> Option<String> {
    let names: Vec<String> = body["missing_permissions"]
        .as_array()?
        .iter()
        .filter_map(|p| p.as_str())
        .map(|p| p.replace(['_', ':', '.'], " "))
        .collect();
    (!names.is_empty()).then(|| {
        format!(
            "This access token is missing: {}. Create a token that has it, or a legacy token.",
            names.join(", ")
        )
    })
}

fn err(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(401, _) => {
            "Supabase didn't accept the access token. Check it, or create a new one.".into()
        }
        ureq::Error::Status(code, r) => {
            let body = r.into_string().unwrap_or_default();
            let json = serde_json::from_str::<Value>(&body).ok();
            if let Some(m) = json.as_ref().and_then(missing_permissions) {
                return m;
            }
            if code == 403 {
                return "This access token can't reach that. Pick a project it has access to, or create a token for it.".into();
            }
            let msg = json
                .and_then(|v| {
                    ["message", "msg", "error_description", "error"]
                        .iter()
                        .find_map(|k| v[*k].as_str().map(String::from))
                })
                .unwrap_or_else(|| body.chars().take(200).collect());
            format!("Supabase error {code}: {msg}")
        }
        ureq::Error::Transport(t) => format!("Network error: {t}"),
    }
}

/// Project references are lowercase letters and digits; anything else could change the URL the
/// project's secret key is sent to.
fn check_ref(reference: &str) -> Result<(), String> {
    let ok = !reference.is_empty()
        && reference.len() <= 40
        && reference
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
    ok.then_some(())
        .ok_or_else(|| "That isn't a Supabase project reference.".into())
}

fn check_slug(slug: &str) -> Result<(), String> {
    let ok = !slug.is_empty()
        && slug.len() <= 64
        && slug
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    ok.then_some(())
        .ok_or_else(|| "That isn't a Supabase organization.".into())
}

fn bearer(token: &str) -> String {
    format!("Bearer {}", token.trim())
}

fn get(token: &str, path: &str) -> Result<Value, String> {
    agent()
        .get(&format!("{API}{path}"))
        .set("Authorization", &bearer(token))
        .call()
        .map_err(err)?
        .into_json()
        .map_err(|e| e.to_string())
}

/// Like [`get`], but `None` when the token isn't allowed (403): scoped tokens may not list
/// organizations or projects.
fn get_allowed(token: &str, path: &str) -> Result<Option<Value>, String> {
    match agent()
        .get(&format!("{API}{path}"))
        .set("Authorization", &bearer(token))
        .call()
    {
        Ok(r) => r.into_json().map(Some).map_err(|e| e.to_string()),
        Err(ureq::Error::Status(403, _)) => Ok(None),
        Err(e) => Err(err(e)),
    }
}

/// A project reference from what the user pasted: the reference itself, the project URL
/// (https://<ref>.supabase.co) or a dashboard link (…/dashboard/project/<ref>/…).
pub fn parse_ref(input: &str) -> Result<String, String> {
    let t = input.trim().trim_end_matches('/');
    let t = t
        .strip_prefix("https://")
        .or_else(|| t.strip_prefix("http://"))
        .unwrap_or(t);
    let r = if let Some(i) = t.find("/project/") {
        t[i + 9..].split('/').next().unwrap_or("")
    } else if let Some(host) = t
        .split('/')
        .next()
        .and_then(|h| h.strip_suffix(".supabase.co"))
    {
        host
    } else {
        t
    };
    let r = r.to_ascii_lowercase();
    check_ref(&r).map(|_| r)
}

fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_default().to_string()
}

/// Runs SQL in the project through the Management API. Returns the rows, if any.
pub fn query(token: &str, reference: &str, sql: &str, read_only: bool) -> Result<Value, String> {
    check_ref(reference)?;
    let mut body = json!({ "query": sql });
    if read_only {
        body["read_only"] = json!(true);
    }
    agent()
        .post(&format!("{API}/projects/{reference}/database/query"))
        .set("Authorization", &bearer(token))
        .send_json(body)
        .map_err(err)?
        .into_json()
        .map_err(|e| e.to_string())
}

/// Whether `public.<table>` exists (a fixed name of ours, never user input).
fn exists(token: &str, reference: &str, table: &str) -> bool {
    let sql = format!("select to_regclass('public.{table}') is not null as ok");
    query(token, reference, &sql, true)
        .ok()
        .and_then(|v| v.get(0).and_then(|r| r["ok"].as_bool()))
        .unwrap_or(false)
}

/// Whether the project has the app's tables, under the new or the old name (ADR 0025).
fn has_tables(token: &str, reference: &str) -> bool {
    exists(token, reference, "tokenusage_usage_hourly")
        || exists(token, reference, "mycode_usage_hourly")
}

fn to_project(token: &str, p: &Value) -> Project {
    let reference = Some(s(p, "ref"))
        .filter(|x| !x.is_empty())
        .unwrap_or(s(p, "id"));
    let active = s(p, "status") == "ACTIVE_HEALTHY";
    Project {
        has_tables: active && has_tables(token, &reference),
        name: s(p, "name"),
        org: Some(s(p, "organization_slug"))
            .filter(|x| !x.is_empty())
            .unwrap_or(s(p, "organization_id")),
        region: s(p, "region"),
        active,
        reference,
    }
}

/// One project the token has access to, from its URL or reference.
pub fn project(token: &str, input: &str) -> Result<Project, String> {
    let reference = parse_ref(input)?;
    let p = get(token, &format!("/projects/{reference}"))?;
    Ok(to_project(token, &p))
}

/// Organizations and projects the token can see, with which projects are already set up.
/// A token scoped to projects can't list organizations, and may not list projects either:
/// then the user enters the project (see [`project`]).
pub fn overview(token: &str) -> Result<Overview, String> {
    let orgs_json = get_allowed(token, "/organizations")?;
    let can_create = orgs_json.is_some();
    let orgs = orgs_json
        .unwrap_or_default()
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|o| Org {
            slug: Some(s(o, "slug"))
                .filter(|x| !x.is_empty())
                .unwrap_or(s(o, "id")),
            name: s(o, "name"),
        })
        .collect::<Vec<_>>();
    let projects = get_allowed(token, "/projects")?
        .unwrap_or_default()
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|p| to_project(token, p))
        .collect();
    Ok(Overview {
        can_create: can_create && !orgs.is_empty(),
        orgs,
        projects,
    })
}

/// A random password for the new project's database. The app never needs it, so it isn't kept.
fn db_password() -> Result<String, String> {
    use base64::Engine;
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
}

/// Creates a project and returns its reference. It takes a minute or two to start: see `wait_ready`.
pub fn create_project(token: &str, org: &str, name: &str, region: &str) -> Result<String, String> {
    check_slug(org)?;
    if !REGIONS.iter().any(|(c, _)| *c == region) {
        return Err(format!("Unknown region: {region}"));
    }
    let v: Value = agent()
        .post(&format!("{API}/projects"))
        .set("Authorization", &bearer(token))
        .send_json(json!({
            "name": name.trim(),
            "organization_slug": org,
            "db_pass": db_password()?,
            "region": region,
        }))
        .map_err(err)?
        .into_json()
        .map_err(|e| e.to_string())?;
    Some(s(&v, "ref"))
        .filter(|x| !x.is_empty())
        .or_else(|| Some(s(&v, "id")).filter(|x| !x.is_empty()))
        .ok_or_else(|| "Supabase didn't return the new project.".into())
}

/// Waits until the project's database, auth and API answer. Gives up after 10 minutes.
pub fn wait_ready(token: &str, reference: &str) -> Result<(), String> {
    check_ref(reference)?;
    let start = Instant::now();
    loop {
        let healthy = get(
            token,
            &format!("/projects/{reference}/health?services=db,auth,rest"),
        )
        .ok()
        .and_then(|v| v.as_array().cloned())
        .map(|list| {
            !list.is_empty()
                && list.iter().all(|x| {
                    x["status"].as_str() == Some("ACTIVE_HEALTHY")
                        || x["healthy"].as_bool() == Some(true)
                })
        })
        .unwrap_or(false);
        if healthy {
            return Ok(());
        }
        if start.elapsed() > Duration::from_secs(600) {
            return Err(
                "The project is taking too long to start. Try again in a few minutes.".into(),
            );
        }
        std::thread::sleep(Duration::from_secs(5));
    }
}

/// Adds the tables, security rules and grants. Retries for a minute while a new project settles.
pub fn add_tables(token: &str, reference: &str) -> Result<(), String> {
    check_ref(reference)?;
    let start = Instant::now();
    loop {
        let renamed = exists(token, reference, "tokenusage_usage_hourly");
        let r = schema_for(renamed)
            .iter()
            .try_for_each(|sql| query(token, reference, sql, false).map(|_| ()));
        match r {
            Ok(()) => return Ok(()),
            Err(e) if start.elapsed() < Duration::from_secs(60) && !e.contains("didn't accept") => {
                std::thread::sleep(Duration::from_secs(5));
            }
            Err(e) => return Err(e),
        }
    }
}

struct Keys {
    publishable: String,
    /// Secret (or legacy service_role) key; used once to create the account, then dropped.
    secret: String,
    secret_is_jwt: bool,
}

fn keys(token: &str, reference: &str) -> Result<Keys, String> {
    let list = get(
        token,
        &format!("/projects/{reference}/api-keys?reveal=true"),
    )?
    .as_array()
    .cloned()
    .unwrap_or_default();
    let find = |kind: &str, legacy_name: &str| {
        list.iter()
            .find(|k| s(k, "type") == kind)
            .or_else(|| {
                list.iter()
                    .find(|k| s(k, "type") == "legacy" && s(k, "name") == legacy_name)
            })
            .map(|k| (s(k, "api_key"), s(k, "type") == "legacy"))
            .filter(|(key, _)| !key.is_empty())
    };
    let (publishable, _) =
        find("publishable", "anon").ok_or("The project has no publishable key.")?;
    let (secret, secret_is_jwt) =
        find("secret", "service_role").ok_or("The project has no secret key.")?;
    Ok(Keys {
        publishable,
        secret,
        secret_is_jwt,
    })
}

fn disable_signups(token: &str, reference: &str) -> Result<(), String> {
    agent()
        .request("PATCH", &format!("{API}/projects/{reference}/config/auth"))
        .set("Authorization", &bearer(token))
        .send_json(json!({ "disable_signup": true }))
        .map_err(err)?;
    Ok(())
}

/// Creates the sync account with the project's secret key. Ok(false) if it already exists.
fn create_user(
    cfg: &SupabaseConfig,
    k: &Keys,
    email: &str,
    password: &str,
) -> Result<bool, String> {
    let mut req = agent()
        .post(&format!(
            "{}/auth/v1/admin/users",
            cfg.url.trim_end_matches('/')
        ))
        .set("apikey", &k.secret);
    if k.secret_is_jwt {
        req = req.set("Authorization", &format!("Bearer {}", k.secret));
    }
    match req
        .send_json(json!({ "email": email.trim(), "password": password, "email_confirm": true }))
    {
        Ok(_) => Ok(true),
        Err(ureq::Error::Status(422, r)) => {
            let body = r.into_string().unwrap_or_default();
            let lower = body.to_lowercase();
            if lower.contains("email_exists") || lower.contains("already") {
                Ok(false)
            } else {
                let msg = serde_json::from_str::<Value>(&body)
                    .ok()
                    .and_then(|v| {
                        v["msg"]
                            .as_str()
                            .or(v["message"].as_str())
                            .map(String::from)
                    })
                    .unwrap_or_else(|| "Supabase didn't accept the email or password.".into());
                Err(msg)
            }
        }
        Err(e) => Err(err(e)),
    }
}

/// The last step: keys, sign-ups (only for a project the app created) and the sync account.
/// Returns the settings to save and the signed-in session.
pub fn finish(
    token: &str,
    reference: &str,
    created_here: bool,
    email: &str,
    password: &str,
) -> Result<(SupabaseConfig, AuthSession), String> {
    check_ref(reference)?;
    if email.trim().is_empty() || password.len() < 8 {
        return Err("Enter an email and a password of at least 8 characters.".into());
    }
    let k = keys(token, reference)?;
    let cfg = SupabaseConfig {
        url: format!("https://{reference}.supabase.co"),
        key: k.publishable.clone(),
    };
    // Leave the sign-up setting of an existing project alone: it may serve something else.
    if created_here {
        disable_signups(token, reference)?;
    }
    create_user(&cfg, &k, email, password)?;
    drop(k);
    let session = supabase::sign_in(&cfg, email, password).map_err(|e| {
        if e.contains("400") || e.to_lowercase().contains("invalid") {
            "This project already has an account with that email, and the password doesn't match."
                .into()
        } else {
            e
        }
    })?;
    Ok((cfg, session))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renamed_projects_only_run_the_rename() {
        assert_eq!(schema_for(false).len(), SCHEMA_SQL.len());
        assert_eq!(schema_for(true), &SCHEMA_SQL[4..]);
        assert!(schema_for(true)[0].contains("tokenusage_"));
    }

    #[test]
    fn schema_is_safe_to_run_twice() {
        for sql in SCHEMA_SQL {
            let lower = sql.to_lowercase();
            for line in lower.lines().map(str::trim) {
                if line.starts_with("create table ") {
                    assert!(line.starts_with("create table if not exists"), "{line}");
                }
                if line.starts_with("create index ") {
                    assert!(line.starts_with("create index if not exists"), "{line}");
                }
                if line.starts_with("create trigger ") {
                    let name = line.split_whitespace().nth(2).unwrap_or_default();
                    assert!(
                        lower.contains(&format!("drop trigger if exists {name}")),
                        "{line}"
                    );
                }
            }
            if lower.contains("create policy") {
                assert!(lower.contains("drop policy if exists"));
            }
        }
    }

    #[test]
    fn only_plain_project_references_pass() {
        assert!(check_ref("abcdefghijklmnopqrst").is_ok());
        for bad in ["", "abc/def", "abc.evil.com#", "user@host", "ABC", "a?b"] {
            assert!(check_ref(bad).is_err(), "{bad}");
        }
        assert!(check_slug("my-org_1").is_ok());
        assert!(check_slug("org/../x").is_err());
    }

    #[test]
    fn project_reference_from_what_was_pasted() {
        let r = "abcdefghijklmnopqrst";
        for input in [
            r,
            "https://abcdefghijklmnopqrst.supabase.co",
            "https://abcdefghijklmnopqrst.supabase.co/",
            "abcdefghijklmnopqrst.supabase.co",
            "https://supabase.com/dashboard/project/abcdefghijklmnopqrst/settings/api",
            " ABCDEFGHIJKLMNOPQRST ",
        ] {
            assert_eq!(parse_ref(input).unwrap(), r, "{input}");
        }
        for bad in ["", "https://evil.com/x", "https://a.b.supabase.co.evil.com"] {
            assert!(parse_ref(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn missing_permissions_are_named() {
        let body = json!({ "message": "Forbidden", "missing_permissions": ["organizations_read"] });
        let m = missing_permissions(&body).unwrap();
        assert!(m.contains("organizations read"), "{m}");
        assert!(missing_permissions(&json!({ "message": "x" })).is_none());
    }

    #[test]
    fn db_password_is_random_and_long() {
        let a = db_password().unwrap();
        assert!(a.len() >= 40);
        assert_ne!(a, db_password().unwrap());
    }
}
