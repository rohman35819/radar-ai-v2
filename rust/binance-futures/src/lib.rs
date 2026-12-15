//! Public Binance USD-M Futures data access for RADAR AI V2.
//!
//! New backend module is Rust (std-only, no crates, no network library). HTTPS is
//! delegated to the system `curl` binary; every request is built from an
//! environment-configured base URL, so no host, token or secret is embedded in
//! source. Public data only: no API key, no signed request, no order path.
//!
//! Configuration (all environment variables):
//!   RADAR_BINANCE_FUTURES_BASE   required proxy/direct base URL
//!   RADAR_BINANCE_FUTURES_MODE   `proxy` (default) or `direct`
//!   RADAR_BINANCE_TIMEOUT_SECS   per-attempt timeout (default 10)
//!   RADAR_BINANCE_MAX_RETRIES    bounded retries (default 2)
//!   RADAR_BINANCE_FRESHNESS_SECS freshness window (default 180)
//!   RADAR_BINANCE_SYMBOL         default symbol (default BTCUSDT)

use std::env;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::process::Command;
use std::thread;
use std::time::Duration;

/// Read-only public endpoints this client is allowed to request.
pub const ENDPOINTS: &[&str] = &[
    "/fapi/v1/klines",
    "/fapi/v1/premiumIndex",
    "/fapi/v1/exchangeInfo",
    "/fapi/v1/ticker/bookTicker",
    "/fapi/v1/ticker/24hr",
    "/fapi/v1/ticker/price",
    "/fapi/v1/depth",
];

const ALLOWED_PARAMS: &[&str] = &["symbol", "interval", "limit", "period", "startTime", "endTime"];

#[derive(Clone, Debug)]
pub struct Config {
    pub base_url: String,
    pub proxy_mode: bool,
    pub timeout_secs: u64,
    pub max_retries: u32,
    pub freshness_ms: u128,
    pub symbol: String,
}

fn env_u64(name: &str, default: u64) -> u64 {
    env::var(name).ok().and_then(|v| v.trim().parse::<u64>().ok()).unwrap_or(default)
}

/// Fail closed when the base URL is absent or uses an unexpected scheme.
pub fn config_from_env() -> Result<Config, String> {
    let base = env::var("RADAR_BINANCE_FUTURES_BASE").unwrap_or_default();
    let base = base.trim().trim_end_matches('/').to_string();
    if base.is_empty() {
        return Err("FUTURES_BASE_NOT_CONFIGURED".to_string());
    }
    let local = base.starts_with("http://127.0.0.1") || base.starts_with("http://localhost");
    if !base.starts_with("https://") && !local {
        return Err("FUTURES_BASE_SCHEME_INVALID".to_string());
    }
    let mode = env::var("RADAR_BINANCE_FUTURES_MODE").unwrap_or_default();
    let mode = mode.trim().to_ascii_lowercase();
    let proxy_mode = match mode.as_str() {
        "" | "proxy" => true,
        "direct" => false,
        _ => return Err("FUTURES_MODE_INVALID".to_string()),
    };
    let timeout_secs = env_u64("RADAR_BINANCE_TIMEOUT_SECS", 10).clamp(1, 30);
    let max_retries = env_u64("RADAR_BINANCE_MAX_RETRIES", 2) as u32;
    let max_retries = max_retries.min(4);
    let freshness_ms = (env_u64("RADAR_BINANCE_FRESHNESS_SECS", 180).clamp(1, 86400) as u128) * 1000;
    let symbol = env::var("RADAR_BINANCE_SYMBOL").unwrap_or_else(|_| "BTCUSDT".to_string()).to_ascii_uppercase();
    if !symbol.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()) {
        return Err("FUTURES_SYMBOL_INVALID".to_string());
    }
    Ok(Config { base_url: base, proxy_mode, timeout_secs, max_retries, freshness_ms, symbol })
}

/// Percent-encode every byte that is not RFC 3986 unreserved.
pub fn pct(value: &str) -> String {
    let mut out = String::new();
    for b in value.as_bytes() {
        if b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_' || *b == b'.' || *b == b'~' {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// Build a proxy-style (`?path=...`) or direct-style (`/fapi/v1/...`) URL.
/// Only allowlisted endpoints and simple query parameters are admitted.
pub fn build_url(config: &Config, endpoint: &str, params: &[(&str, String)]) -> Result<String, String> {
    if !ENDPOINTS.contains(&endpoint) {
        return Err("ENDPOINT_NOT_ALLOWED".to_string());
    }
    let mut query: Vec<String> = Vec::new();
    if config.proxy_mode {
        query.push(format!("path={}", pct(endpoint)));
    }
    let mut has_symbol = false;
    for (key, value) in params {
        if !ALLOWED_PARAMS.contains(key) {
            return Err("PARAM_NOT_ALLOWED".to_string());
        }
        if value.is_empty() || value.len() > 64
            || !value.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '/' || c == '=')
        {
            return Err("PARAM_VALUE_INVALID".to_string());
        }
        if *key == "symbol" {
            has_symbol = true;
        }
        query.push(format!("{}={}", key, pct(value)));
    }
    if !has_symbol {
        query.push(format!("symbol={}", pct(&config.symbol)));
    }
    if config.proxy_mode {
        Ok(format!("{}?{}", config.base_url, query.join("&")))
    } else {
        Ok(format!("{}{}?{}", config.base_url, endpoint, query.join("&")))
    }
}

// ---------------------------------------------------------------------------
// Minimal JSON reader (std-only): objects, arrays, strings, numbers, literals.
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(items) => items.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn as_arr(&self) -> Option<&[Json]> {
        match self { Json::Arr(v) => Some(v.as_slice()), _ => None }
    }
    pub fn as_f64(&self) -> Option<f64> {
        match self { Json::Num(n) => Some(*n), _ => None }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self { Json::Str(s) => Some(s.as_str()), _ => None }
    }
    pub fn compact(&self) -> String {
        match self {
            Json::Null => "null".to_string(),
            Json::Bool(b) => b.to_string(),
            Json::Num(n) => n.to_string(),
            Json::Str(s) => format!("\"{}\"", s),
            Json::Arr(v) => format!("[{}]", v.iter().map(Json::compact).collect::<Vec<_>>().join(",")),
            Json::Obj(v) => format!("{{{}}}", v.iter().map(|(k, val)| format!("\"{}\":{}", k, val.compact())).collect::<Vec<_>>().join(",")),
        }
    }
}

struct Parser<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Parser<'a> {
    fn new(input: &'a str) -> Self { Self { bytes: input.as_bytes(), at: 0 } }

    fn ws(&mut self) {
        while self.at < self.bytes.len() && self.bytes[self.at].is_ascii_whitespace() { self.at += 1; }
    }

    fn value(&mut self) -> Result<Json, String> {
        self.ws();
        let b = *self.bytes.get(self.at).ok_or("JSON_TRUNCATED")?;
        match b {
            b'{' => self.object(),
            b'[' => self.array(),
            b'"' => Ok(Json::Str(self.string()?)),
            b't' => { self.literal("true")?; Ok(Json::Bool(true)) }
            b'f' => { self.literal("false")?; Ok(Json::Bool(false)) }
            b'n' => { self.literal("null")?; Ok(Json::Null) }
            b'-' | b'0'..=b'9' => self.number(),
            _ => Err("JSON_UNEXPECTED_TOKEN".to_string()),
        }
    }

    fn literal(&mut self, word: &str) -> Result<(), String> {
        for expected in word.as_bytes() {
            if self.bytes.get(self.at) != Some(expected) { return Err("JSON_INVALID_LITERAL".to_string()); }
            self.at += 1;
        }
        Ok(())
    }

    fn number(&mut self) -> Result<Json, String> {
        let start = self.at;
        if self.bytes.get(self.at) == Some(&b'-') { self.at += 1; }
        while self.at < self.bytes.len() && self.bytes[self.at].is_ascii_digit() { self.at += 1; }
        if self.bytes.get(self.at) == Some(&b'.') {
            self.at += 1;
            while self.at < self.bytes.len() && self.bytes[self.at].is_ascii_digit() { self.at += 1; }
        }
        if matches!(self.bytes.get(self.at), Some(b'e') | Some(b'E')) {
            self.at += 1;
            if matches!(self.bytes.get(self.at), Some(b'+') | Some(b'-')) { self.at += 1; }
            while self.at < self.bytes.len() && self.bytes[self.at].is_ascii_digit() { self.at += 1; }
        }
        let text = std::str::from_utf8(&self.bytes[start..self.at]).map_err(|_| "JSON_INVALID_NUMBER".to_string())?;
        text.parse::<f64>().map(Json::Num).map_err(|_| "JSON_INVALID_NUMBER".to_string())
    }

    fn string(&mut self) -> Result<String, String> {
        if self.bytes.get(self.at) != Some(&b'"') { return Err("JSON_INVALID_STRING".to_string()); }
        self.at += 1;
        let mut out = String::new();
        while self.at < self.bytes.len() {
            let b = self.bytes[self.at];
            self.at += 1;
            if b == b'"' { return Ok(out); }
            if b == b'\\' {
                let esc = *self.bytes.get(self.at).ok_or("JSON_INVALID_ESCAPE")?;
                self.at += 1;
                match esc {
                    b'"' => out.push('"'), b'\\' => out.push('\\'), b'/' => out.push('/'),
                    b'n' => out.push('\n'), b'r' => out.push('\r'), b't' => out.push('\t'),
                    b'b' => out.push('\u{0008}'), b'f' => out.push('\u{000C}'),
                    b'u' => {
                        if self.at + 4 > self.bytes.len() { return Err("JSON_INVALID_UNICODE".to_string()); }
                        self.at += 4;
                        out.push('\u{FFFD}');
                    }
                    _ => return Err("JSON_INVALID_ESCAPE".to_string()),
                }
            } else if b < 0x20 {
                return Err("JSON_INVALID_STRING".to_string());
            } else {
                out.push(b as char);
            }
        }
        Err("JSON_UNTERMINATED_STRING".to_string())
    }

    fn array(&mut self) -> Result<Json, String> {
        self.at += 1;
        let mut items = Vec::new();
        self.ws();
        if self.bytes.get(self.at) == Some(&b']') { self.at += 1; return Ok(Json::Arr(items)); }
        loop {
            items.push(self.value()?);
            self.ws();
            match self.bytes.get(self.at) {
                Some(b',') => { self.at += 1; }
                Some(b']') => { self.at += 1; return Ok(Json::Arr(items)); }
                _ => return Err("JSON_INVALID_ARRAY".to_string()),
            }
        }
    }

    fn object(&mut self) -> Result<Json, String> {
        self.at += 1;
        let mut items: Vec<(String, Json)> = Vec::new();
        self.ws();
        if self.bytes.get(self.at) == Some(&b'}') { self.at += 1; return Ok(Json::Obj(items)); }
        loop {
            self.ws();
            let key = self.string()?;
            self.ws();
            if self.bytes.get(self.at) != Some(&b':') { return Err("JSON_INVALID_OBJECT".to_string()); }
            self.at += 1;
            let value = self.value()?;
            items.push((key, value));
            self.ws();
            match self.bytes.get(self.at) {
                Some(b',') => { self.at += 1; }
                Some(b'}') => { self.at += 1; return Ok(Json::Obj(items)); }
                _ => return Err("JSON_INVALID_OBJECT".to_string()),
            }
        }
    }
}

pub fn parse(input: &str) -> Result<Json, String> {
    let mut parser = Parser::new(input);
    let value = parser.value()?;
    parser.ws();
    if parser.at != parser.bytes.len() { return Err("JSON_TRAILING_DATA".to_string()); }
    Ok(value)
}

/// Binance returns most price/quantity/timestamp fields as JSON strings.
/// Accept both numbers and finite numeric strings; reject everything else.
fn num(value: Option<&Json>) -> Result<f64, String> {
    match value {
        Some(Json::Num(n)) if n.is_finite() => Ok(*n),
        Some(Json::Str(s)) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite())
            .ok_or_else(|| "FIELD_NOT_NUMERIC".to_string()),
        _ => Err("FIELD_NOT_NUMERIC".to_string()),
    }
}

fn check_fresh(timestamp: f64, now_ms: u128, window_ms: u128) -> Result<(), String> {
    if !timestamp.is_finite() || timestamp <= 0.0 { return Err("TIMESTAMP_INVALID".to_string()); }
    let now = now_ms as f64;
    if timestamp > now + 60_000.0 { return Err("TIMESTAMP_FUTURE".to_string()); }
    if now - timestamp > window_ms as f64 { return Err("DATA_STALE".to_string()); }
    Ok(())
}

/// Fail-closed schema / freshness / duplicate validation for every endpoint.
pub fn validate(
    endpoint: &str,
    payload: &Json,
    symbol: &str,
    now_ms: u128,
    freshness_ms: u128,
    interval_ms: u128,
) -> Result<(), String> {
    match endpoint {
        "/fapi/v1/klines" => {
            let rows = payload.as_arr().ok_or("KLINE_SCHEMA_INVALID")?;
            if rows.is_empty() { return Err("KLINE_EMPTY".to_string()); }
            let mut previous_open = 0.0;
            let mut last_close = 0.0;
            let mut closed = 0usize;
            for row in rows {
                let cells = row.as_arr().ok_or("KLINE_SCHEMA_INVALID")?;
                if cells.len() < 7 { return Err("KLINE_SCHEMA_INVALID".to_string()); }
                let open_time = num(cells.get(0))?;
                let open = num(cells.get(1))?;
                let high = num(cells.get(2))?;
                let low = num(cells.get(3))?;
                let close = num(cells.get(4))?;
                let close_time = num(cells.get(6))?;
                if !open_time.is_finite() || open_time <= 0.0 || close_time <= open_time
                    || ![open, high, low, close].iter().all(|v| v.is_finite() && *v > 0.0)
                    || high < low.max(open).max(close)
                    || low > [open, high, close].iter().cloned().fold(f64::INFINITY, f64::min)
                {
                    return Err("KLINE_VALUE_INVALID".to_string());
                }
                // The last Binance row can be the still-open candle; its close
                // time is in the future. Closed-candle-only is a project rule.
                if close_time >= now_ms as f64 { continue; }
                if open_time <= previous_open { return Err("KLINE_DUPLICATE_OR_UNORDERED".to_string()); }
                previous_open = open_time;
                last_close = close_time;
                closed += 1;
            }
            if closed == 0 { return Err("KLINE_NO_CLOSED_CANDLES".to_string()); }
            let window = freshness_ms.max(interval_ms.saturating_mul(3));
            check_fresh(last_close, now_ms, window).map_err(|e| format!("KLINE_{}", e))
        }
        "/fapi/v1/premiumIndex" | "/fapi/v1/ticker/price" => {
            let mark = num(payload.get("markPrice").or_else(|| payload.get("price")))?;
            let index = payload.get("indexPrice").map(|v| num(Some(v))).transpose()?.unwrap_or(mark);
            if mark <= 0.0 || index <= 0.0 { return Err("MARK_PRICE_INVALID".to_string()); }
            let timestamp = num(payload.get("time").or_else(|| payload.get("timestamp")))?;
            check_fresh(timestamp, now_ms, freshness_ms).map_err(|e| format!("MARK_PRICE_{}", e))
        }
        "/fapi/v1/exchangeInfo" => {
            let symbols = payload.get("symbols").and_then(Json::as_arr).ok_or("EXCHANGE_INFO_INVALID")?;
            let found = symbols.iter().find(|s| s.get("symbol").and_then(Json::as_str) == Some(symbol))
                .ok_or("SYMBOL_FILTER_MISSING")?;
            let filters = found.get("filters").and_then(Json::as_arr).ok_or("SYMBOL_FILTER_MISSING")?;
            let mut tick = false;
            let mut step = false;
            for filter in filters {
                let kind = filter.get("filterType").and_then(Json::as_str).unwrap_or("");
                if kind == "PRICE_FILTER" && num(filter.get("tickSize"))? > 0.0 { tick = true; }
                if kind == "LOT_SIZE" && num(filter.get("stepSize"))? > 0.0 { step = true; }
            }
            if !tick || !step { return Err("SYMBOL_FILTER_INVALID".to_string()); }
            Ok(())
        }
        "/fapi/v1/ticker/bookTicker" => {
            let bid = num(payload.get("bidPrice"))?;
            let ask = num(payload.get("askPrice"))?;
            if bid <= 0.0 || ask <= 0.0 || ask < bid { return Err("BOOK_TICKER_INVALID".to_string()); }
            let timestamp = num(payload.get("time"))?;
            check_fresh(timestamp, now_ms, freshness_ms).map_err(|e| format!("BOOK_TICKER_{}", e))
        }
        "/fapi/v1/ticker/24hr" => {
            let price = num(payload.get("lastPrice"))?;
            if price <= 0.0 { return Err("TICKER_24HR_INVALID".to_string()); }
            let close_time = num(payload.get("closeTime").or_else(|| payload.get("time")))?;
            check_fresh(close_time, now_ms, freshness_ms.max(300_000)).map_err(|e| format!("TICKER_24HR_{}", e))
        }
        "/fapi/v1/depth" => {
            let event_time = num(payload.get("E").or_else(|| payload.get("T")))?;
            check_fresh(event_time, now_ms, freshness_ms).map_err(|e| format!("DEPTH_{}", e))?;
            let bids = payload.get("bids").and_then(Json::as_arr).ok_or("ORDER_BOOK_INVALID")?;
            let asks = payload.get("asks").and_then(Json::as_arr).ok_or("ORDER_BOOK_INVALID")?;
            if bids.is_empty() || asks.is_empty() { return Err("ORDER_BOOK_EMPTY".to_string()); }
            let mut previous_bid = f64::INFINITY;
            for level in bids {
                let cells = level.as_arr().ok_or("ORDER_BOOK_INVALID")?;
                let price = num(cells.get(0))?;
                if price <= 0.0 || price > previous_bid { return Err("ORDER_BOOK_UNSORTED".to_string()); }
                previous_bid = price;
            }
            let mut previous_ask = 0.0;
            for level in asks {
                let cells = level.as_arr().ok_or("ORDER_BOOK_INVALID")?;
                let price = num(cells.get(0))?;
                if price <= 0.0 || price < previous_ask { return Err("ORDER_BOOK_UNSORTED".to_string()); }
                previous_ask = price;
            }
            Ok(())
        }
        _ => Err("ENDPOINT_NOT_ALLOWED".to_string()),
    }
}

fn backoff(attempt: u32) {
    let multiplier = 1u64 << attempt.min(3);
    let millis = (250u64.saturating_mul(multiplier)).min(2000);
    thread::sleep(Duration::from_millis(millis));
}

/// Log only reason codes: no URL, header, key or payload can reach the log.
pub fn log_failure(reason: &str, endpoint: &str, attempt: u32) {
    eprintln!("BINANCE_FUTURES fail reason={} endpoint={} attempt={}", reason, endpoint, attempt);
}

fn interval_from_params(params: &[(&str, String)]) -> u128 {
    params.iter().find(|(k, _)| *k == "interval")
        .and_then(|(_, v)| match v.as_str() {
            "5m" => Some(300_000), "15m" => Some(900_000), "30m" => Some(1_800_000),
            "1h" => Some(3_600_000), "2h" => Some(7_200_000), "4h" => Some(14_400_000),
            "6h" => Some(21_600_000), "12h" => Some(43_200_000), "1d" => Some(86_400_000),
            "1w" => Some(604_800_000), _ => None,
        }).unwrap_or(300_000)
}

/// Minimal std-only HTTP/1.1 GET for local mock/CI endpoints. HTTPS is handled
/// by the system curl binary; no TLS implementation or crate is needed here.
fn http_get(url: &str, timeout_secs: u64) -> Result<(u16, String), String> {
    let rest = url.strip_prefix("http://").ok_or("HTTP_SCHEME_INVALID")?;
    let cut = rest.find(|c| c == '/' || c == '?').unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(cut);
    let target = if tail.is_empty() {
        "/".to_string()
    } else if tail.starts_with('/') {
        tail.to_string()
    } else {
        format!("/{}", tail)
    };
    if authority.is_empty() || authority.len() > 255 { return Err("HTTP_HOST_INVALID".to_string()); }
    let address = if authority.contains(':') { authority.to_string() } else { format!("{}:80", authority) };
    let timeout = Duration::from_secs(timeout_secs);
    let mut stream = TcpStream::connect_timeout(
        &address.to_socket_addrs().map_err(|_| "TRANSPORT_UNAVAILABLE")?.next().ok_or("TRANSPORT_UNAVAILABLE")?,
        timeout,
    ).map_err(|_| "TRANSPORT_UNAVAILABLE".to_string())?;
    stream.set_read_timeout(Some(timeout)).ok();
    stream.set_write_timeout(Some(timeout)).ok();
    let request = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
        target, authority
    );
    stream.write_all(request.as_bytes()).map_err(|_| "HTTP_WRITE_FAILED".to_string())?;
    let mut head: Vec<u8> = Vec::new();
    let mut one = [0u8; 1];
    loop {
        let read = stream.read(&mut one).map_err(|_| "HTTP_READ_HEADER_FAILED".to_string())?;
        if read == 0 { return Err("TRANSPORT_UNAVAILABLE".to_string()); }
        head.push(one[0]);
        if head.len() >= 4 && &head[head.len() - 4..] == b"\r\n\r\n" { break; }
        if head.len() > 65_536 { return Err("HTTP_RESPONSE_INVALID".to_string()); }
    }
    let header_text = String::from_utf8_lossy(&head).to_string();
    let status_line = header_text.lines().next().ok_or("HTTP_RESPONSE_INVALID")?;
    let code = status_line.split_whitespace().nth(1).ok_or("HTTP_STATUS_INVALID")?
        .parse::<u16>().map_err(|_| "HTTP_STATUS_INVALID".to_string())?;
    let chunked = header_text.to_ascii_lowercase().contains("transfer-encoding: chunked");
    let content_length = header_text.lines()
        .find(|line| line.to_ascii_lowercase().starts_with("content-length:"))
        .and_then(|line| line.split_once(':').and_then(|(_, value)| value.trim().parse::<usize>().ok()))
        .unwrap_or(0);
    if content_length > 8 * 1024 * 1024 { return Err("HTTP_RESPONSE_TOO_LARGE".to_string()); }
    let body = if chunked {
        let mut assembled: Vec<u8> = Vec::new();
        loop {
            let mut line = Vec::new();
            loop {
                let read = stream.read(&mut one).map_err(|_| "HTTP_READ_CHUNK_SIZE_FAILED".to_string())?;
                if read == 0 { return Err("TRANSPORT_UNAVAILABLE".to_string()); }
                line.push(one[0]);
                if line.len() >= 2 && &line[line.len() - 2..] == b"\r\n" { break; }
                if line.len() > 64 { return Err("HTTP_RESPONSE_INVALID".to_string()); }
            }
            let size_text = String::from_utf8_lossy(&line[..line.len() - 2]).trim().to_string();
            let size = usize::from_str_radix(&size_text, 16).map_err(|_| "HTTP_RESPONSE_INVALID".to_string())?;
            if size == 0 { break; }
            if assembled.len() + size > 8 * 1024 * 1024 { return Err("HTTP_RESPONSE_TOO_LARGE".to_string()); }
            let mut chunk = vec![0u8; size];
            stream.read_exact(&mut chunk).map_err(|_| "HTTP_READ_CHUNK_FAILED".to_string())?;
            assembled.extend_from_slice(&chunk);
            let mut crlf = [0u8; 2];
            stream.read_exact(&mut crlf).map_err(|_| "HTTP_READ_CRLF_FAILED".to_string())?;
        }
        assembled
    } else {
        let mut raw = vec![0u8; content_length];
        stream.read_exact(&mut raw).map_err(|_| "HTTP_READ_BODY_FAILED".to_string())?;
        raw
    };
    Ok((code, String::from_utf8_lossy(&body).to_string()))
}

/// HTTPS GET through the system curl binary. Only fixed, non-secret options are
/// used; no credential, cookie or arbitrary header is ever forwarded.
fn curl_get(url: &str, timeout_secs: u64) -> Result<(u16, String), String> {
    let output = Command::new("curl")
        .arg("--silent")
        .arg("--show-error")
        .arg("--connect-timeout").arg("3")
        .arg("--max-time").arg(timeout_secs.to_string())
        .arg("--write-out").arg("\n%{http_code}")
        .arg(url)
        .output()
        .map_err(|_| "TRANSPORT_UNAVAILABLE".to_string())?;
    let text = String::from_utf8_lossy(&output.stdout).to_string();
    let status = text.rsplit('\n').next().unwrap_or("").trim();
    let body = text.strip_suffix(&format!("\n{}", status)).unwrap_or(&text).to_string();
    let code = status.parse::<u16>().map_err(|_| "TRANSPORT_UNAVAILABLE".to_string())?;
    if code == 0 { return Err("TRANSPORT_UNAVAILABLE".to_string()); }
    Ok((code, body))
}

/// Fetch with bounded retry, capped exponential backoff and 429 handling.
/// Any empty, stale, duplicate, malformed or inconsistent payload is rejected.
pub fn fetch(
    config: &Config,
    endpoint: &str,
    params: &[(&str, String)],
    now_ms: u128,
) -> Result<Json, String> {
    let url = build_url(config, endpoint, params)?;
    let interval_ms = interval_from_params(params);
    let mut last_reason = "FETCH_FAILED".to_string();
    for attempt in 0..=config.max_retries {
        let response = if url.starts_with("http://") {
            http_get(&url, config.timeout_secs)
        } else {
            curl_get(&url, config.timeout_secs)
        };
        match response {
            Ok((code, body)) => {
                if code == 429 {
                    last_reason = "HTTP_429_RATE_LIMITED".to_string();
                    log_failure(&last_reason, endpoint, attempt);
                    backoff(attempt);
                    continue;
                }
                if code >= 500 {
                    last_reason = format!("HTTP_{}", code);
                    log_failure(&last_reason, endpoint, attempt);
                    backoff(attempt);
                    continue;
                }
                if code != 200 {
                    last_reason = format!("HTTP_{}", code);
                    log_failure(&last_reason, endpoint, attempt);
                    return Err(last_reason);
                }
                let value = parse(&body).map_err(|reason| format!("RESPONSE_MALFORMED_{}", reason))?;
                if let Err(reason) = validate(endpoint, &value, &config.symbol, now_ms, config.freshness_ms, interval_ms) {
                    last_reason = format!("VALIDATION_{}", reason);
                    log_failure(&last_reason, endpoint, attempt);
                    return Err(last_reason);
                }
                return Ok(value);
            }
            Err(reason) => {
                last_reason = reason;
                log_failure(&last_reason, endpoint, attempt);
                backoff(attempt);
            }
        }
    }
    Err(last_reason)
}

/// Cheap liveness probe used by health checks and CI diagnostics.
pub fn health(config: &Config, now_ms: u128) -> String {
    match fetch(config, "/fapi/v1/ticker/bookTicker", &[], now_ms) {
        Ok(_) => "HEALTHY".to_string(),
        Err(reason) => format!("DEGRADED reason={}", reason),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(base: &str, proxy: bool) -> Config {
        Config { base_url: base.to_string(), proxy_mode: proxy, timeout_secs: 10,
            max_retries: 0, freshness_ms: 180_000, symbol: "BTCUSDT".to_string() }
    }

    #[test]
    fn proxy_url_uses_path_allowlist_and_never_forwards_credentials() {
        let cfg = config("https://proxy.example/api/quant/binance", true);
        let url = build_url(&cfg, "/fapi/v1/klines",
            &[("symbol", "ETHUSDT".into()), ("interval", "5m".into()), ("limit", "120".into())]).unwrap();
        assert!(url.starts_with("https://proxy.example/api/quant/binance?path=%2Ffapi%2Fv1%2Fklines"));
        assert!(url.contains("symbol=ETHUSDT") && url.contains("interval=5m"));
        assert!(!url.to_ascii_lowercase().contains("apikey"));
        assert_eq!(build_url(&cfg, "/fapi/v1/account", &[]), Err("ENDPOINT_NOT_ALLOWED".to_string()));
        assert_eq!(build_url(&cfg, "/fapi/v1/klines", &[("apiKey", "leak".into())]), Err("PARAM_NOT_ALLOWED".to_string()));
    }

    #[test]
    fn direct_url_appends_allowlisted_endpoint() {
        let cfg = config("https://fapi.example", false);
        let url = build_url(&cfg, "/fapi/v1/exchangeInfo", &[]).unwrap();
        assert_eq!(url, "https://fapi.example/fapi/v1/exchangeInfo?symbol=BTCUSDT");
    }

    #[test]
    fn parser_reads_nested_market_payload() {
        let value = parse("{\"bids\":[[\"10\", \"2\"]],\"E\":1797288901218,\"ok\":true,\"x\":null}").unwrap();
        assert_eq!(value.get("E").and_then(Json::as_f64), Some(1797288901218.0));
        assert_eq!(num(value.get("bids").and_then(Json::as_arr).unwrap()[0].as_arr().unwrap().get(0)), Ok(10.0));
        assert_eq!(value.get("x"), Some(&Json::Null));
    }

    #[test]
    fn validation_rejects_duplicate_and_stale_klines() {
        let now = 1797288900000u128;
        let good = format!("[[{}, \"100\",\"110\",\"90\",\"105\",\"1\",{}]]", now - 240_000, now - 230_000);
        let payload = parse(&good).unwrap();
        assert!(validate("/fapi/v1/klines", &payload, "BTCUSDT", now, 180_000, 300_000).is_ok());
        let duplicate = format!("[[{}, \"100\",\"110\",\"90\",\"105\",\"1\",{}],[{}, \"100\",\"110\",\"90\",\"105\",\"1\",{}]]",
            now - 240_000, now - 230_000, now - 240_000, now - 230_000);
        assert_eq!(validate("/fapi/v1/klines", &parse(&duplicate).unwrap(), "BTCUSDT", now, 180_000, 300_000),
            Err("KLINE_DUPLICATE_OR_UNORDERED".to_string()));
        let stale = format!("[[{}, \"100\",\"110\",\"90\",\"105\",\"1\",{}]]", now - 7_200_000, now - 7_190_000);
        assert_eq!(validate("/fapi/v1/klines", &parse(&stale).unwrap(), "BTCUSDT", now, 180_000, 300_000),
            Err("KLINE_DATA_STALE".to_string()));
    }

    #[test]
    fn validation_ignores_the_still_open_candle() {
        let now = 1797288900000u128;
        let payload = format!(
            "[[{}, \"100\",\"110\",\"90\",\"105\",\"1\",{}],[{}, \"100\",\"110\",\"90\",\"105\",\"1\",{}]]",
            now - 300_000, now - 1, now, now + 299_999,
        );
        assert!(validate("/fapi/v1/klines", &parse(&payload).unwrap(), "BTCUSDT", now, 180_000, 300_000).is_ok());
        let only_open = format!("[[{}, \"100\",\"110\",\"90\",\"105\",\"1\",{}]]", now, now + 299_999);
        assert_eq!(validate("/fapi/v1/klines", &parse(&only_open).unwrap(), "BTCUSDT", now, 180_000, 300_000),
            Err("KLINE_NO_CLOSED_CANDLES".to_string()));
    }

    #[test]
    fn exchange_info_requires_symbol_filters() {
        let now = 1797288900000u128;
        let good = "{\"symbols\":[{\"symbol\":\"BTCUSDT\",\"filters\":[{\"filterType\":\"PRICE_FILTER\",\"tickSize\":\"0.01\"},{\"filterType\":\"LOT_SIZE\",\"stepSize\":\"0.001\"}]}]}";
        assert!(validate("/fapi/v1/exchangeInfo", &parse(good).unwrap(), "BTCUSDT", now, 180_000, 300_000).is_ok());
        let bad = "{\"symbols\":[{\"symbol\":\"BTCUSDT\",\"filters\":[]}]}";
        assert_eq!(validate("/fapi/v1/exchangeInfo", &parse(bad).unwrap(), "BTCUSDT", now, 180_000, 300_000),
            Err("SYMBOL_FILTER_INVALID".to_string()));
    }
}
