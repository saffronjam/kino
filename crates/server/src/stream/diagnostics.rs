use super::*;
use std::time::Instant;

pub(super) fn device(tv: bool, h: &HeaderMap) -> String {
    if tv {
        return "Samsung TV".into();
    }
    let ua = h
        .get("user-agent")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let browser = [
        ("Edg/", "Edge"),
        ("Firefox", "Firefox"),
        ("Chrome", "Chrome"),
        ("Safari", "Safari"),
    ]
    .into_iter()
    .find(|(k, _)| ua.contains(k))
    .map_or("Browser", |(_, v)| v);
    let os = ["Android", "iPhone", "iPad", "Windows", "Macintosh", "Linux"]
        .into_iter()
        .find(|s| ua.contains(s));
    os.map_or(browser.into(), |os| format!("{browser} · {os}"))
}
// Stream IDs and TV URLs are credentials. Keep diagnostics independent of
// both. Scope the client's random play nonce to this viewer and title.
pub(super) fn player(user: &str, media: &str, v: &Value) -> String {
    let nonce = field(v, "player");
    if nonce.len() != 32 || !nonce.bytes().all(|c| c.is_ascii_hexdigit()) {
        return id();
    }
    digest(&format!("{user}:{media}:{nonce}"))[..32].to_owned()
}

// Both clients and the server use the same error code vocabulary.
static PLAYER_ERRORS: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../web/shared/player-errors.json"
    )))
    .expect("player error labels")
});

// Only accept known events and bounded diagnostic fields. In particular never write
// native player error messages, URLs or arbitrary browser strings to disk.
fn client_event(v: &Value) -> Option<Value> {
    let kind = field(v, "kind");
    if !matches!(
        kind,
        "playing"
            | "progressing"
            | "pause"
            | "resume"
            | "waiting"
            | "buffered"
            | "stalled"
            | "skip_intro"
            | "next_episode"
            | "autoplay"
            | "seek"
            | "seeked"
            | "ended"
            | "subtitle"
            | "subtitle_error"
            | "audio"
            | "quality"
            | "volume"
            | "suspend"
            | "retry"
            | "fallback"
            | "avplay"
            | "html"
            | "hls"
            | "player_error"
            | "open_error"
            | "hls_error"
            | "heartbeat_error"
            | "av_error"
            | "av_audio_track"
            | "av_http"
            | "av_bitrate"
            | "av_resolution"
            | "av_audio_error"
            | "av_connection_error"
            | "av_stream_error"
            | "av_video_error"
    ) {
        return None;
    }
    let mut event = json!({"kind":kind, "at":v["at"].as_u64()?, "seq":v["seq"].as_i64()?.max(0),
        "position":v["position"].as_f64()?.clamp(0.,1e8)});
    if matches!(kind, "next_episode" | "autoplay") {
        for key in ["nextEpisode", "nextSeason"] {
            if let Some(n) = v[key].as_u64().filter(|n| *n <= 99999) {
                event[key] = json!(n);
            }
        }
    }
    let family = match kind {
        "player_error" => Some("media"),
        "hls_error" => Some("hls"),
        _ if kind.starts_with("av_") && kind.ends_with("_error") => Some("av"),
        _ => None,
    };
    if let Some(family) = family {
        let code = field(v, "code");
        if PLAYER_ERRORS[family][code].is_string() {
            event["code"] = json!(code);
        }
        if let Some(fatal) = v["fatal"].as_bool() {
            event["fatal"] = json!(fatal);
        }
    } else if kind != "av_http" {
        event["value"] = json!(v["value"].as_f64().filter(|x| x.abs() <= 1e12));
    }
    if kind == "open_error" {
        event["fatal"] = json!(true);
    } else if kind == "av_http" {
        event["http_status"] = json!(
            v["http_status"]
                .as_u64()
                .filter(|s| (400..=599).contains(s))?
        );
        event["fatal"] = json!(false);
    } else if kind == "hls_error"
        && let Some(status) = v["http_status"]
            .as_u64()
            .filter(|s| (100..=599).contains(s))
    {
        event["http_status"] = json!(status);
    }
    Some(event)
}

// A stop or final batch can race the next play request. Retain only the
// correlation keys, never playback grants or a second copy of the session.
pub(super) struct Closed {
    history: history::Recorder,
    player: String,
    login: String,
    id: String,
    playout: String,
    job: String,
    generation: i64,
    at: Instant,
}
impl Pool {
    pub(super) fn remember(&mut self, s: &Session) {
        if self.closed.len() >= 128 {
            self.closed.pop_front();
        }
        self.closed.push_back(Closed {
            history: s.history.clone(),
            player: s.player.clone(),
            login: s.login.clone(),
            id: s.id.clone(),
            playout: s.cmd.playout.clone(),
            job: s.job.clone(),
            generation: s.generation,
            at: Instant::now(),
        });
    }
    pub(super) fn recent_player(&self, player: &str) -> Option<(String, i64)> {
        self.closed
            .iter()
            .rev()
            .take_while(|r| r.at.elapsed().as_secs() < 60)
            .find(|r| r.player == player)
            .map(|r| (r.playout.clone(), r.generation))
    }

    pub(super) fn late_heartbeat(&self, login: &str, v: &Value) {
        if let Some(old) = self
            .closed
            .iter()
            .rev()
            .take_while(|r| r.at.elapsed().as_secs() < 60)
            .find(|r| r.login == login && r.id == field(v, "id"))
        {
            for event in client_events(v) {
                playback::record(&old.playout, &old.job, "client", event.clone());
                old.history.record(
                    &old.playout,
                    &old.player,
                    &old.job,
                    0.,
                    "late_client",
                    event,
                );
            }
            playback::record(
                &old.playout,
                &old.job,
                "late_heartbeat",
                json!({"stop":v["stop"]==true,"position":v["position"].as_f64()}),
            );
        }
    }
}

fn client_events(v: &Value) -> impl Iterator<Item = Value> + '_ {
    v["events"]
        .as_array()
        .into_iter()
        .flatten()
        .take(32)
        .filter_map(client_event)
}

impl Session {
    pub(super) fn log(&self, event: &'static str, mut data: Value) {
        if event == "client" {
            data["server_buffer"] = json!(self.buffer);
            data["speed"] = json!(self.speed);
            data["bytes"] = json!(self.bytes);
        }
        self.history.record(
            &self.playout,
            &self.player,
            &self.job,
            self.position,
            event,
            data.clone(),
        );
        playback::record(&self.playout, &self.job, event, data);
    }
    pub(super) fn client_events(&self, v: &Value) {
        for mut event in client_events(v) {
            event["client_buffer"] = json!(v["buffer"].as_f64());
            self.log("client", event);
        }
    }
}

// Hyper can drop a response mid-transfer. Count the bytes handed to it and
// distinguish cancelled range requests from storage and HTTP errors.
pub(super) struct Delivery {
    history: history::Recorder,
    player: String,
    position: f64,
    start: Instant,
    playout: String,
    job: String,
    file: String,
    status: u16,
    expected: Option<u64>,
    pub bytes: u64,
    pub failed: bool,
    pub complete: bool,
}
impl Delivery {
    pub fn new(s: &Session, file: String, status: u16, expected: Option<u64>) -> Self {
        Self {
            history: s.history.clone(),
            player: s.player.clone(),
            position: s.position,
            start: Instant::now(),
            playout: s.cmd.playout.clone(),
            job: s.job.clone(),
            file,
            status,
            expected,
            bytes: 0,
            failed: false,
            complete: false,
        }
    }
}
impl Drop for Delivery {
    fn drop(&mut self) {
        if self.failed || self.status >= 500 {
            self.history.record(
                &self.playout,
                &self.player,
                &self.job,
                self.position,
                "delivery_failed",
                json!({"http":self.status,"bytes":self.bytes}),
            );
        }
        playback::record(
            &self.playout,
            &self.job,
            "delivery",
            json!({
                "file":self.file,"http":self.status,"bytes":self.bytes,"elapsed_ms":self.start.elapsed().as_millis(),
                "complete":!self.failed && self.expected.map_or(self.complete, |expected|self.bytes==expected),
                "read_error":self.failed
            }),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_single_viewer_and_title_share_the_same_player() {
        let v = json!({"player":"abcdef0123456789abcdef0123456789"});
        let p = player("a", "m", &v);
        assert_eq!(p, player("a", "m", &v));
        assert_ne!(p, player("b", "m", &v));
        assert_ne!(p, player("a", "n", &v));
        assert_ne!(
            player("a", "m", &Value::Null),
            player("a", "m", &Value::Null)
        );
    }
    #[test]
    fn only_known_error_codes_and_http_statuses_reach_history_and_logs() {
        let mut v = json!({"kind":"av_audio_error","code":"PLAYER_ERROR_NOT_SUPPORTED_AUDIO_CODEC",
            "at":123,"seq":1,"position":1.5,"fatal":false,"message":"secret","value":1,"http_status":401});
        let row = client_event(&v).unwrap();
        assert_eq!(row["code"], v["code"]);
        assert_eq!(row["fatal"], false);
        assert!(row["message"].is_null() && row["http_status"].is_null() && row["value"].is_null());
        v["kind"] = json!("hls_error");
        assert!(client_event(&v).unwrap()["code"].is_null());
        v["code"] = json!("fragLoadError");
        let row = client_event(&v).unwrap();
        assert_eq!(row["code"], v["code"]);
        assert_eq!(row["http_status"], 401);
        v["http_status"] = json!(900);
        v["code"] = json!("fragLoadError?secret");
        v["fatal"] = json!("secret");
        let row = client_event(&v).unwrap();
        assert!(row["http_status"].is_null() && row["code"].is_null() && row["fatal"].is_null());
        v["kind"] = json!("player_error");
        v["code"] = json!("MEDIA_ERR_DECODE");
        assert_eq!(client_event(&v).unwrap()["code"], v["code"]);
    }
    #[test]
    fn drops_client_text_and_unknown_events() {
        let mut v = json!({"at":123,"seq":1,"kind":"waiting","position":42.1,"value":"secret","url":"secret"});
        let row = client_event(&v).unwrap();
        assert_eq!(row["position"], 42.1);
        assert!(!row.to_string().contains("secret"));
        v["kind"] = json!("secret");
        assert!(client_event(&v).is_none());
    }
}
