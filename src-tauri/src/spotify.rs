//! Spotify playlist import through the Web API.
//!
//! Uses the Authorization Code flow with PKCE, so only a Client ID is needed
//! (no secret is stored). The redirect is a one-shot listener on
//! http://127.0.0.1:8898/callback, which must be added to the Spotify app.
//! Playlist items are read from /playlists/{id}/items (the 2026 Web API).

use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

pub const REDIRECT_PORT: u16 = 8898;
pub const REDIRECT_PATH: &str = "/callback";
const SCOPES: &str = "playlist-read-private playlist-read-collaborative user-read-private";
const API: &str = "https://api.spotify.com/v1";

#[derive(Default, Serialize, Deserialize, Clone)]
struct Stored {
    client_id: String,
    access_token: String,
    refresh_token: String,
    expires_at: u64,
    user: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub connected: bool,
    pub user: Option<String>,
    pub client_id: String,
    pub redirect_uri: String,
}

#[derive(Serialize)]
pub struct PlaylistInfo {
    pub id: String,
    pub name: String,
    pub owner: String,
    pub total: u64,
    pub image: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotifyTrack {
    pub uri: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration: Option<f64>,
    pub track_no: Option<u32>,
}

pub fn redirect_uri() -> String {
    format!("http://127.0.0.1:{REDIRECT_PORT}{REDIRECT_PATH}")
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn store_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("spotify.json"))
}

fn load(app: &AppHandle) -> Stored {
    store_path(app)
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save(app: &AppHandle, s: &Stored) -> Result<(), String> {
    let p = store_path(app).ok_or("no data folder")?;
    std::fs::write(&p, serde_json::to_vec_pretty(s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn status(app: &AppHandle) -> Status {
    let s = load(app);
    Status { connected: !s.refresh_token.is_empty(), user: s.user, client_id: s.client_id, redirect_uri: redirect_uri() }
}

pub fn disconnect(app: &AppHandle) -> Result<(), String> {
    let s = load(app);
    save(app, &Stored { client_id: s.client_id, ..Default::default() })
}

fn b64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn query_param(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        (k == key).then(|| percent_encoding::percent_decode_str(&v.replace('+', " ")).decode_utf8_lossy().into_owned())
    })
}

/// Waits for the browser to come back to the loopback redirect.
fn wait_for_code(listener: TcpListener, state: &str) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        if Instant::now() > deadline {
            return Err("Timed out waiting for Spotify sign-in.".into());
        }
        let (mut stream, _) = match listener.accept() {
            Ok(c) => c,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            Err(e) => return Err(e.to_string()),
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut buf = [0u8; 4096];
        let n = stream.read(&mut buf).unwrap_or(0);
        let req = String::from_utf8_lossy(&buf[..n]);
        let target = req.split_whitespace().nth(1).unwrap_or("");
        let Some((path, query)) = target.split_once('?') else { continue };
        if path != REDIRECT_PATH {
            continue;
        }
        let ok = query_param(query, "state").as_deref() == Some(state);
        let code = query_param(query, "code");
        let err = query_param(query, "error");
        let msg = if ok && code.is_some() { "Llamp is connected to Spotify. You can close this tab." } else { "Spotify sign-in did not complete. You can close this tab and try again." };
        let body = format!("<!doctype html><meta charset=utf-8><title>Llamp</title><body style=\"font-family:sans-serif;background:#111317;color:#e9ebee;display:grid;place-items:center;height:90vh\"><p>{msg}</p></body>");
        let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        if !ok {
            return Err("Sign-in response did not match (state mismatch).".into());
        }
        return match (code, err) {
            (Some(c), _) => Ok(c),
            (None, Some(e)) => Err(format!("Spotify returned: {e}")),
            _ => Err("Spotify returned no code.".into()),
        };
    }
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: u64,
    refresh_token: Option<String>,
}

async fn token_request(form: &[(&str, &str)]) -> Result<TokenResponse, String> {
    let res = reqwest::Client::new()
        .post("https://accounts.spotify.com/api/token")
        .form(form)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        let body = res.text().await.unwrap_or_default();
        return Err(format!("Spotify token error: {body}"));
    }
    res.json().await.map_err(|e| e.to_string())
}

/// Full sign-in: opens the browser, waits for the redirect, stores tokens.
pub async fn connect(app: AppHandle, client_id: String) -> Result<Status, String> {
    let client_id = client_id.trim().to_string();
    if client_id.len() < 16 {
        return Err("Enter the Client ID from your Spotify developer app first.".into());
    }
    let verifier: String = rand::thread_rng().sample_iter(&rand::distributions::Alphanumeric).take(96).map(char::from).collect();
    let challenge = b64url(&Sha256::digest(verifier.as_bytes()));
    let state: String = rand::thread_rng().sample_iter(&rand::distributions::Alphanumeric).take(24).map(char::from).collect();
    // The registered port first; any loopback port is accepted with PKCE.
    let listener = TcpListener::bind(("127.0.0.1", REDIRECT_PORT)).or_else(|_| TcpListener::bind(("127.0.0.1", 0))).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = format!("http://127.0.0.1:{port}{REDIRECT_PATH}");
    let enc = |s: &str| percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string();
    let url = format!(
        "https://accounts.spotify.com/authorize?response_type=code&client_id={}&scope={}&redirect_uri={}&state={}&code_challenge_method=S256&code_challenge={}",
        enc(&client_id),
        enc(SCOPES),
        enc(&redirect),
        enc(&state),
        challenge
    );
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())?;
    let st = state.clone();
    let code = tauri::async_runtime::spawn_blocking(move || wait_for_code(listener, &st)).await.map_err(|e| e.to_string())??;
    let tok = token_request(&[
        ("grant_type", "authorization_code"),
        ("code", &code),
        ("redirect_uri", &redirect),
        ("client_id", &client_id),
        ("code_verifier", &verifier),
    ])
    .await?;
    let mut stored = Stored {
        client_id,
        access_token: tok.access_token,
        refresh_token: tok.refresh_token.unwrap_or_default(),
        expires_at: now() + tok.expires_in.saturating_sub(60),
        user: None,
    };
    save(&app, &stored)?;
    if let Ok(me) = get(&app, &format!("{API}/me")).await {
        stored = load(&app);
        stored.user = me.get("display_name").and_then(Value::as_str).or_else(|| me.get("id").and_then(Value::as_str)).map(String::from);
        save(&app, &stored)?;
    }
    Ok(status(&app))
}

async fn access_token(app: &AppHandle) -> Result<String, String> {
    let mut s = load(app);
    if s.refresh_token.is_empty() {
        return Err("Not connected to Spotify. Connect in Settings › Spotify.".into());
    }
    if now() < s.expires_at && !s.access_token.is_empty() {
        return Ok(s.access_token);
    }
    let tok = token_request(&[("grant_type", "refresh_token"), ("refresh_token", &s.refresh_token), ("client_id", &s.client_id)]).await?;
    s.access_token = tok.access_token;
    if let Some(r) = tok.refresh_token {
        s.refresh_token = r;
    }
    s.expires_at = now() + tok.expires_in.saturating_sub(60);
    save(app, &s)?;
    Ok(s.access_token)
}

async fn get(app: &AppHandle, url: &str) -> Result<Value, String> {
    let token = access_token(app).await?;
    let res = reqwest::Client::new().get(url).bearer_auth(token).send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    if status.as_u16() == 403 {
        return Err("Spotify refused access (403). Apps in development mode can only read playlists you own or collaborate on, and your account must be added under User Management in the Spotify dashboard.".into());
    }
    if status.as_u16() == 429 {
        return Err("Spotify is rate-limiting requests. Try again in a minute.".into());
    }
    if !status.is_success() {
        return Err(format!("Spotify error {status}: {}", res.text().await.unwrap_or_default()));
    }
    res.json().await.map_err(|e| e.to_string())
}

pub async fn playlists(app: AppHandle) -> Result<Vec<PlaylistInfo>, String> {
    let mut out = Vec::new();
    let mut url = Some(format!("{API}/me/playlists?limit=50"));
    while let Some(u) = url {
        let page = get(&app, &u).await?;
        for p in page["items"].as_array().into_iter().flatten() {
            if p.is_null() {
                continue;
            }
            // 2026 API: the count lives under "items"; older responses used "tracks".
            let total = p["items"]["total"].as_u64().or_else(|| p["tracks"]["total"].as_u64()).unwrap_or(0);
            out.push(PlaylistInfo {
                id: p["id"].as_str().unwrap_or_default().to_string(),
                name: p["name"].as_str().unwrap_or("Untitled").to_string(),
                owner: p["owner"]["display_name"].as_str().or_else(|| p["owner"]["id"].as_str()).unwrap_or("").to_string(),
                total,
                image: p["images"].as_array().and_then(|a| a.first()).and_then(|i| i["url"].as_str()).map(String::from),
            });
        }
        url = page["next"].as_str().map(String::from);
    }
    Ok(out)
}

pub async fn playlist_tracks(app: AppHandle, id: String) -> Result<Vec<SpotifyTrack>, String> {
    let mut out = Vec::new();
    let mut url = Some(format!("{API}/playlists/{id}/items?limit=100"));
    while let Some(u) = url {
        let page = get(&app, &u).await?;
        for it in page["items"].as_array().into_iter().flatten() {
            let t = if it["item"].is_object() { &it["item"] } else { &it["track"] };
            if !t.is_object() || t["type"].as_str().is_some_and(|ty| ty != "track") {
                continue; // podcast episodes and removed tracks
            }
            let artists: Vec<&str> = t["artists"].as_array().into_iter().flatten().filter_map(|a| a["name"].as_str()).collect();
            out.push(SpotifyTrack {
                uri: t["uri"].as_str().unwrap_or_default().to_string(),
                title: t["name"].as_str().unwrap_or("Unknown").to_string(),
                artist: (!artists.is_empty()).then(|| artists.join(", ")),
                album: t["album"]["name"].as_str().map(String::from),
                duration: t["duration_ms"].as_f64().map(|ms| ms / 1000.0),
                track_no: t["track_number"].as_u64().map(|n| n as u32),
            });
        }
        url = page["next"].as_str().map(String::from);
    }
    Ok(out)
}

/// Opens a spotify: URI (or web link) in the Spotify app or browser.
pub fn open_uri(app: &AppHandle, uri: &str) -> Result<(), String> {
    let url = if let Some(id) = uri.strip_prefix("spotify:track:") { format!("https://open.spotify.com/track/{id}") } else { uri.to_string() };
    // Try the desktop app first, then the web player.
    if uri.starts_with("spotify:") && app.opener().open_url(uri, None::<&str>).is_ok() {
        return Ok(());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}
