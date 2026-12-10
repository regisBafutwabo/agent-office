//! Who may talk to the office. Mirrors bridge/auth.js; both servers share the same two files, so hooks and open
//! pages work with whichever is running. Each lives in the data folder, readable only by its owner:
//!   ui-token    the office page's key: read state, see code, answer permission requests (Authorization: Bearer …)
//!   hook-token  the hooks' key, kept as a curl header line: report events and ask for permission, nothing else
//! Requests must also name this office in Host (an IP address, localhost, a name you allowed, or its public address),
//! so a web page that rebinds its own domain to 127.0.0.1 can't reach it, and a browser's Origin must be the office itself.
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

pub const HOOK_HEADER: &str = "X-Agent-Office-Token";
pub const WS_PROTOCOL: &str = "agent-office";
const WS_TOKEN: &str = "agent-office.token.";

#[derive(Clone)]
pub struct Credentials {
    pub ui: String,
    pub hook: String,
    /// The data folder, where one-time sign-in codes are kept for whichever office holds the port.
    pub dir: PathBuf,
}

pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("AGENT_OFFICE_DATA").filter(|d| !d.is_empty()) {
        return dir.into();
    }
    let home = PathBuf::from(std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).unwrap_or_default());
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/Agent Office")
    } else if cfg!(windows) {
        home.join("AppData/Roaming/Agent Office")
    } else {
        home.join(".config/agent-office")
    }
}

pub fn random_hex() -> String {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf).expect("the system has no random source");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn is_token(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn wrap(name: &str, token: &str) -> String {
    if name == "hook-token" { format!("{HOOK_HEADER}: {token}\n") } else { format!("{token}\n") }
}

fn unwrap_token<'a>(name: &str, text: &'a str) -> &'a str {
    let t = text.trim();
    if name != "hook-token" { return t; }
    match t.split_once(':') {
        Some((h, v)) if h.trim().eq_ignore_ascii_case(HOOK_HEADER) => v.trim(),
        _ => t,
    }
}

#[cfg(unix)]
fn open_existing(file: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
    let f = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW).open(file)?;
    let meta = f.metadata()?;
    // SAFETY: getuid has no preconditions and cannot fail.
    if meta.uid() != unsafe { libc::getuid() } {
        return Err(std::io::Error::other(format!("{} belongs to another user", file.display())));
    }
    if meta.mode() & 0o077 != 0 {
        f.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(f)
}
#[cfg(not(unix))]
fn open_existing(file: &Path) -> std::io::Result<std::fs::File> {
    std::fs::File::open(file)
}

fn create_new(file: &Path) -> std::io::Result<std::fs::File> {
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    opts.open(file)
}

/// The secret in <dir>/<name>, created on first use. Only its owner may read it; looser permissions are tightened.
pub fn secret(dir: &Path, name: &str) -> std::io::Result<String> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir)?;
    let file = dir.join(name);
    for _ in 0..3 {
        match open_existing(&file) {
            Ok(mut f) => {
                let mut text = String::new();
                if f.read_to_string(&mut text).is_ok() && is_token(unwrap_token(name, &text)) {
                    return Ok(unwrap_token(name, &text).to_string());
                }
                std::fs::remove_file(&file)?; // unreadable or not one of ours: replace it
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        let token = random_hex();
        match create_new(&file) {
            Ok(mut f) => {
                f.write_all(wrap(name, &token).as_bytes())?;
                return Ok(token);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue, // the other server made it first
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::other(format!("Could not create {}", file.display())))
}

pub fn credentials(dir: &Path) -> std::io::Result<Credentials> {
    Ok(Credentials { ui: secret(dir, "ui-token")?, hook: secret(dir, "hook-token")?, dir: dir.to_path_buf() })
}

/// Keys that last only as long as this app, when the data folder can't be written. The window still opens with
/// its key; hooks can't report until the folder is fixed.
pub fn ephemeral() -> Credentials {
    Credentials { ui: random_hex(), hook: random_hex(), dir: data_dir() }
}

/// Constant-time, so how long a wrong key takes says nothing about the right one.
pub fn same(given: Option<&str>, expected: &str) -> bool {
    let Some(given) = given else { return false };
    let (a, b) = (given.as_bytes(), expected.as_bytes());
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// "localhost:4747", "127.0.0.1:4747", "[::1]:4747", a LAN address, or a name listed in `extra`, on this port.
/// A rebinding attack needs its own domain name in Host, so IP literals and localhost are safe to accept.
pub fn host_ok(host: Option<&str>, port: u16, extra: &[String]) -> bool {
    let Some(host) = host else { return false };
    let (name, p) = if let Some(rest) = host.strip_prefix('[') {
        let Some((ip, tail)) = rest.split_once(']') else { return false };
        if ip.parse::<std::net::Ipv6Addr>().is_err() { return false; }
        (format!("[{ip}]"), tail)
    } else {
        let (n, tail) = host.find(':').map_or((host, ""), |i| (&host[..i], &host[i..]));
        if n.is_empty() || !n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') { return false; }
        (n.to_ascii_lowercase(), tail)
    };
    let p = match p {
        "" => 80,
        t => match t.strip_prefix(':').filter(|d| !d.is_empty() && d.len() <= 5 && d.bytes().all(|b| b.is_ascii_digit())) {
            Some(d) => d.parse::<u32>().unwrap_or(0),
            None => return false,
        },
    };
    p == u32::from(port) && (name == "localhost" || name.starts_with('[') || name.parse::<std::net::Ipv4Addr>().is_ok() || extra.contains(&name))
}

/// Browsers name the page in Origin; it must be this office, as the page itself addressed it. Hooks send none.
pub fn origin_ok(origin: Option<&str>, host: Option<&str>) -> bool {
    match (origin, host) {
        (None, _) => true,
        (Some(o), Some(h)) => o.eq_ignore_ascii_case(&format!("http://{h}")),
        _ => false,
    }
}

/// The office's address on the internet, when a tunnel such as Cloudflare's forwards it here (docs/remote-access.md):
/// AGENT_OFFICE_PUBLIC_URL, else the public-url file the office page saves (an app opened from Finder gets no
/// environment). The tunnel connects from this computer, so only Host and Origin tell its requests apart. https only:
/// the page's key travels with every request, so it must cross the internet encrypted. bridge/auth.js reads the same file.
#[derive(Clone, Debug, PartialEq)]
pub struct PublicUrl {
    /// "https://office.example.com", as a browser sends it in Origin.
    pub origin: String,
    /// "office.example.com", as a browser sends it in Host; a port only when it isn't 443.
    pub host: String,
}
const PUBLIC_URL_FILE: &str = "public-url";

pub fn parse_public_url(text: &str) -> Option<PublicUrl> {
    let text = text.trim();
    let rest = text.get(..8).filter(|s| s.eq_ignore_ascii_case("https://")).and_then(|_| text.get(8..))?;
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let (name, port) = rest.split_once(':').map_or((rest, None), |(n, p)| (n, Some(p)));
    let name_ok = name.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    let port = match port {
        None => 443,
        Some(p) if !p.is_empty() && p.len() <= 5 && p.bytes().all(|b| b.is_ascii_digit()) => p.parse::<u32>().ok()?,
        Some(_) => return None,
    };
    if !name_ok || !(1..=65535).contains(&port) { return None; }
    let host = if port == 443 { name.to_ascii_lowercase() } else { format!("{}:{port}", name.to_ascii_lowercase()) };
    Some(PublicUrl { origin: format!("https://{host}"), host })
}

/// `local(host)` says whether the office already answers that Host as this computer (host_ok). Such an address is
/// ignored: a visitor through the tunnel would pass for you, and reach what only this computer may.
pub fn public_url(dir: &Path, local: impl Fn(&str) -> bool) -> Option<PublicUrl> {
    let file = dir.join(PUBLIC_URL_FILE);
    let raw = match std::env::var("AGENT_OFFICE_PUBLIC_URL").ok().filter(|v| !v.is_empty()) {
        Some(v) => v,
        None => read_own_file(&file).unwrap_or_else(|e| {
            if e.kind() != std::io::ErrorKind::NotFound {
                ignore(format!("the file {}: it must be a plain file of yours, not a link. Save the address again from Connect a device.", file.display()));
            }
            String::new()
        }),
    };
    let url = parse_public_url(&raw);
    let mine = url.as_ref().is_some_and(|u| local(&u.host));
    if mine {
        ignore(format!("the public address \"{}\": the office already answers it as this computer, so a visitor through the tunnel would pass for you. Use the address of your tunnel, such as https://office.example.com.", raw.trim()));
    } else if url.is_none() && !raw.trim().is_empty() {
        ignore(format!("the public address \"{}\": it must look like https://office.example.com. The office's key must not cross the internet unencrypted.", raw.trim()));
    }
    url.filter(|_| !mine)
}

/// Says why the public address was ignored, once, not on every request.
fn ignore(why: String) {
    static SAID: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
    let mut said = SAID.lock().unwrap();
    if *said != why {
        eprintln!("Ignored {why}");
        *said = why;
    }
}

/// Only a plain file of this user's: never through a link someone left in its place, and never another user's file.
pub fn read_own_file(file: &Path) -> std::io::Result<String> {
    let meta = std::fs::symlink_metadata(file)?;
    let not_plain = || std::io::Error::other(format!("{} is not this user's plain file", file.display()));
    if !meta.is_file() || !owned_by_me(&meta) { return Err(not_plain()); }
    let mut f = open_existing(file)?; // O_NOFOLLOW, in case a link took its place since
    if !f.metadata()?.is_file() { return Err(not_plain()); }
    let mut text = String::new();
    f.read_to_string(&mut text)?;
    Ok(text)
}

/// Written to a new private file, then renamed into place: a link left at the name is replaced, never written
/// through, and a reader never sees half a file.
pub fn write_own_file(dir: &Path, name: &str, text: &str) -> std::io::Result<()> {
    let temp = dir.join(format!(".{name}-{}", &random_hex()[..12]));
    let written = create_new(&temp).and_then(|mut f| f.write_all(text.as_bytes())).and_then(|_| std::fs::rename(&temp, dir.join(name)));
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    written
}
pub fn save_public_url(dir: &Path, text: &str) -> std::io::Result<Option<PublicUrl>> {
    let Some(url) = parse_public_url(text) else { return Ok(None) };
    write_own_file(dir, PUBLIC_URL_FILE, &format!("{}\n", url.origin))?;
    Ok(Some(url))
}

/// A request through the tunnel names the public address in Host, and a browser's Origin is that address too.
pub fn public_ok(host: Option<&str>, origin: Option<&str>, url: Option<&PublicUrl>) -> bool {
    let (Some(host), Some(url)) = (host, url) else { return false };
    host.eq_ignore_ascii_case(&url.host) && origin.is_none_or(|o| o.eq_ignore_ascii_case(&url.origin))
}

/// Whether the visitor reached Cloudflare over https. Cloudflare's edge sets X-Forwarded-Proto ("the protocol a visitor
/// used to connect to Cloudflare", replacing any value the client sent) and Cf-Visitor ({"scheme":"https"}), and
/// cloudflared passes both on unchanged. Without "Always Use HTTPS" a visitor can come in over plain http, and the key
/// and pairing codes would cross the internet readable. wss is encrypted too, in case a WebSocket upgrade is named so.
/// bridge/auth.js checks the same.
pub fn visitor_https(forwarded_proto: Option<&str>, cf_visitor: Option<&str>) -> bool {
    let encrypted = |s: &str| s.trim().eq_ignore_ascii_case("https") || s.trim().eq_ignore_ascii_case("wss");
    forwarded_proto.is_some_and(encrypted)
        || cf_visitor.and_then(|v| serde_json::from_str::<serde_json::Value>(v).ok()).is_some_and(|v| v["scheme"].as_str().is_some_and(encrypted))
}

pub fn bearer(authorization: Option<&str>) -> Option<&str> {
    let (scheme, token) = authorization?.trim().split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then(|| token.trim())
}

/// Browsers can't set headers on a WebSocket, so the page offers its key as a second subprotocol.
pub fn ws_token(protocols: Option<&str>) -> Option<&str> {
    protocols?.split(',').map(str::trim).find_map(|p| p.strip_prefix(WS_TOKEN))
}

/// One-time codes that trade for the page's key at POST /api/login. Whichever office holds the port must redeem them
/// (this app, or `npm start`'s bridge), so they live in the data folder, not in this process: <folder>/<sha256 of the
/// code>, an empty file made 0600 in a folder kept 0700. Redeeming deletes the file, and only one deletion can
/// succeed, so a code works once, and only for its life after the file's modification time. bridge/auth.js reads the
/// same files.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum CodeKind {
    /// The "Open in browser" link. It passes through `open`'s command line, which other users can read, so it carries
    /// a code instead of the key: 64 hex characters, for a minute.
    Login,
    /// A phone, tablet or TV that signs in through the tunnel: 8 characters a person reads on this Mac and types,
    /// shown as ABCD-EFGH, from letters and digits nobody mixes up, for 5 minutes. Any case, dash or not.
    Pair,
}
const PAIR_ALPHABET: &[u8; 31] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";

impl CodeKind {
    const ALL: [CodeKind; 2] = [CodeKind::Login, CodeKind::Pair];
    /// The kind of code `given` looks like, without touching any file, so a caller can refuse a kind before using it up.
    pub fn of(given: &str) -> Option<CodeKind> {
        CodeKind::ALL.into_iter().find(|k| k.read(given).is_some())
    }
    fn folder(self) -> &'static str {
        match self { CodeKind::Login => "login-codes", CodeKind::Pair => "pair-codes" }
    }
    pub fn life(self) -> Duration {
        match self { CodeKind::Login => Duration::from_secs(60), CodeKind::Pair => Duration::from_secs(5 * 60) }
    }
    fn make(self) -> String {
        match self {
            CodeKind::Login => random_hex(),
            CodeKind::Pair => {
                let mut code = String::new();
                while code.len() < 8 {
                    let mut buf = [0u8; 16];
                    getrandom::fill(&mut buf).expect("the system has no random source");
                    // 248 is 8 × 31: dropping larger bytes keeps every character equally likely.
                    code.extend(buf.iter().filter(|&&b| b < 248).map(|&b| PAIR_ALPHABET[usize::from(b) % 31] as char).take(8 - code.len()));
                }
                code
            }
        }
    }
    /// The code as stored, if `given` is one of this kind.
    fn read(self, given: &str) -> Option<String> {
        match self {
            CodeKind::Login => is_token(given).then(|| given.to_string()),
            CodeKind::Pair => {
                let code: String = given.chars().filter(|c| !c.is_whitespace() && *c != '-').collect::<String>().to_ascii_uppercase();
                (code.len() == 8 && code.bytes().all(|b| PAIR_ALPHABET.contains(&b))).then_some(code)
            }
        }
    }
}

/// Wrong pairing codes typed at /api/login, counted for each client (pairing_client). Five from one client within a
/// code's life make that client wait a minute (429), so a stranger who guesses can't lock out the device a person is
/// signing in, or this computer. The codes are kept, so a guesser can't wipe the one a person is about to type. Only
/// well-formed pairing codes count: a garbled request or a launch code says nothing about guessing.
/// A guesser with many internet addresses gets 5 tries from each, so wrong codes from every client through the tunnel
/// count together too: 50 of them pause pairing through the tunnel for a minute. That is about 50 guesses a minute at
/// most, however many addresses they have: against 31^8 codes that each live 5 minutes, about one chance in three
/// billion for each code. It is high enough that one guesser can't set it off alone, and it never pauses this
/// computer. Clients are forgotten once they have nothing left to count; at most MAX_CLIENTS are kept, and the one
/// heard from longest ago goes first, so a flood of addresses can't fill the memory. Kept in memory, which is enough:
/// only the office holding the port sees the guesses, and resetting the count means restarting the office on this
/// computer. bridge/auth.js counts the same.
#[derive(Default)]
pub struct WrongCodes {
    clients: HashMap<String, Count>,
    /// Wrong codes from every client through the tunnel.
    tunnel: Count,
}
#[derive(Default)]
struct Count {
    times: Vec<Instant>,
    until: Option<Instant>,
    /// When this client was last heard from.
    last: Option<Instant>,
}
impl Count {
    /// Counts one; true when that starts a pause, and the count starts over.
    fn add(&mut self, max: usize, now: Instant) -> bool {
        self.times.retain(|t| now.saturating_duration_since(*t) < CodeKind::Pair.life());
        self.times.push(now);
        if self.times.len() < max { return false; }
        self.times.clear();
        self.until = Some(now + WrongCodes::PAUSE);
        true
    }
    fn paused(&self, now: Instant) -> Option<Duration> {
        self.until.map(|u| u.saturating_duration_since(now)).filter(|d| !d.is_zero())
    }
    fn idle(&self, now: Instant) -> bool {
        self.paused(now).is_none() && self.times.iter().all(|t| now.saturating_duration_since(*t) >= CodeKind::Pair.life())
    }
}
/// Which pause a wrong pairing code started.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Pause {
    /// The client that typed it waits a minute.
    Client,
    /// Every client through the tunnel waits a minute.
    Tunnel,
}
impl WrongCodes {
    const LIMIT: usize = 5;
    pub const TUNNEL_LIMIT: usize = 50;
    const MAX_CLIENTS: usize = 1024;
    pub const PAUSE: Duration = Duration::from_secs(60);
    /// How long until `client` may type a pairing code again; None when it may now.
    pub fn paused(&self, client: &str, now: Instant) -> Option<Duration> {
        let own = self.clients.get(client).and_then(|c| c.paused(now));
        let all = client.starts_with("tunnel").then(|| self.tunnel.paused(now)).flatten();
        own.max(all)
    }
    /// Counts one wrong pairing code from `client`, and says which pause it started, if any.
    pub fn add(&mut self, client: &str, now: Instant) -> Option<Pause> {
        if !self.clients.contains_key(client) && self.clients.len() >= Self::MAX_CLIENTS {
            self.clients.retain(|_, c| !c.idle(now));
            while self.clients.len() >= Self::MAX_CLIENTS {
                let Some(oldest) = self.clients.iter().min_by_key(|(_, c)| c.last).map(|(k, _)| k.clone()) else { break };
                self.clients.remove(&oldest);
            }
        }
        let count = self.clients.entry(client.to_string()).or_default();
        count.last = Some(now);
        let mine = count.add(Self::LIMIT, now);
        let all = client.starts_with("tunnel") && self.tunnel.add(Self::TUNNEL_LIMIT, now);
        if all { Some(Pause::Tunnel) } else if mine { Some(Pause::Client) } else { None }
    }
    #[cfg(test)]
    fn len(&self) -> usize { self.clients.len() }
}

/// Who typed a pairing code, for WrongCodes: this computer, or a visitor through the tunnel, told apart by the address
/// Cloudflare puts in Cf-Connecting-IP. Only the tunnel reaches the public address (the office listens on this
/// computer only), and Cloudflare sets that header itself. Without it, or with something that isn't an address,
/// visitors share one count. bridge/auth.js tells them apart the same way.
pub fn pairing_client(public: bool, cf_connecting_ip: Option<&str>) -> String {
    if !public { return "local".into(); }
    let ip = cf_connecting_ip.unwrap_or("").trim().to_ascii_lowercase();
    let ok = (2..=45).contains(&ip.len()) && ip.bytes().all(|b| b.is_ascii_hexdigit() || b == b':' || b == b'.');
    if ok { format!("tunnel:{ip}") } else { "tunnel".into() }
}

pub fn code_file(dir: &Path, kind: CodeKind, code: &str) -> PathBuf {
    use sha2::Digest;
    let hash = sha2::Sha256::digest(code.as_bytes());
    dir.join(kind.folder()).join(hash.iter().map(|b| format!("{b:02x}")).collect::<String>())
}

#[cfg(unix)]
fn owned_by_me(meta: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    // SAFETY: getuid has no preconditions and cannot fail.
    meta.uid() == unsafe { libc::getuid() }
}
#[cfg(not(unix))]
fn owned_by_me(_: &std::fs::Metadata) -> bool { true }

fn codes_dir(dir: &Path, kind: CodeKind) -> std::io::Result<PathBuf> {
    let d = dir.join(kind.folder());
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(&d)?;
    let meta = std::fs::symlink_metadata(&d)?;
    if !meta.is_dir() || !owned_by_me(&meta) {
        return Err(std::io::Error::other(format!("{} is not this user's folder", d.display())));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(d)
}

/// How long ago the file was made; a time more than a few seconds ahead counts as too old for any code.
fn age(meta: &std::fs::Metadata) -> Option<Duration> {
    let modified = meta.modified().ok()?;
    Some(SystemTime::now().duration_since(modified).unwrap_or_else(|e| if e.duration() < Duration::from_secs(5) { Duration::ZERO } else { Duration::MAX }))
}

/// Removes the codes of this kind that are at least `older_than` old: Duration::ZERO removes all of them.
pub fn forget(dir: &Path, kind: CodeKind, older_than: Duration) -> std::io::Result<()> {
    for entry in std::fs::read_dir(codes_dir(dir, kind)?)?.flatten() {
        if entry.metadata().ok().and_then(|m| age(&m)).is_none_or(|a| a >= older_than) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    Ok(())
}

pub fn issue(dir: &Path, kind: CodeKind) -> std::io::Result<String> {
    forget(dir, kind, kind.life())?; // forget codes nobody used
    let code = kind.make();
    create_new(&code_file(dir, kind, &code))?;
    Ok(code)
}

/// The kind of code this was, once; None for anything else.
pub fn redeem(dir: &Path, given: &str) -> Option<CodeKind> {
    let (kind, code) = CodeKind::ALL.into_iter().find_map(|k| k.read(given).map(|c| (k, c)))?;
    codes_dir(dir, kind).ok()?;
    let file = code_file(dir, kind, &code);
    let meta = std::fs::symlink_metadata(&file).ok()?;
    std::fs::remove_file(&file).ok()?; // someone else redeemed it first
    (meta.is_file() && owned_by_me(&meta) && age(&meta).is_some_and(|a| a < kind.life())).then_some(kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn keys_are_made_once_kept_private_and_the_hook_key_is_a_curl_header_line() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("office-auth-{}-{}", std::process::id(), crate::store::now_ms())).join("data");
        let first = credentials(&dir).unwrap();
        assert!(is_token(&first.ui) && is_token(&first.hook) && first.ui != first.hook);
        let again = credentials(&dir).unwrap();
        assert_eq!((again.ui, again.hook), (first.ui.clone(), first.hook.clone()));
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&dir.join("ui-token")), mode(&dir.join("hook-token")), mode(&dir)), (0o600, 0o600, 0o700));
        assert_eq!(std::fs::read_to_string(dir.join("hook-token")).unwrap(), format!("X-Agent-Office-Token: {}\n", first.hook));
        std::fs::set_permissions(dir.join("ui-token"), std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(secret(&dir, "ui-token").unwrap(), first.ui);
        assert_eq!(mode(&dir.join("ui-token")), 0o600);
        std::fs::write(dir.join("ui-token"), "garbage").unwrap();
        assert_ne!(secret(&dir, "ui-token").unwrap(), first.ui);
        std::fs::remove_file(dir.join("ui-token")).unwrap();
        std::os::unix::fs::symlink(dir.join("hook-token"), dir.join("ui-token")).unwrap();
        assert!(secret(&dir, "ui-token").is_err(), "a symlinked key file is not followed");
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn host_must_name_this_office_and_origin_must_be_the_office_itself() {
        for h in ["localhost:4747", "127.0.0.1:4747", "[::1]:4747", "192.168.1.20:4747", "LOCALHOST:4747"] {
            assert!(host_ok(Some(h), 4747, &[]), "{h}");
        }
        for h in ["", "evil.example:4747", "localhost.evil.example:4747", "localhost:4748", "localhost", "127.0.0.1:4747:1", "a b:4747", "localhost:4747/x", "[zz]:4747", "localhost:"] {
            assert!(!host_ok(Some(h), 4747, &[]), "{h}");
        }
        assert!(!host_ok(None, 4747, &[]));
        assert!(host_ok(Some("my-mac.local:4747"), 4747, &["my-mac.local".into()]));
        assert!(origin_ok(None, Some("localhost:4747")));
        assert!(origin_ok(Some("http://localhost:4747"), Some("localhost:4747")));
        for o in ["http://localhost:5000", "http://evil.example", "null", "https://localhost:4747", "http://127.0.0.1:4747"] {
            assert!(!origin_ok(Some(o), Some("localhost:4747")), "{o}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_public_address_is_an_https_origin_saved_in_a_private_file() {
        use std::os::unix::fs::PermissionsExt;
        let office = PublicUrl { origin: "https://office.example.com".into(), host: "office.example.com".into() };
        for t in ["https://office.example.com", " HTTPS://Office.Example.com/\n", "https://office.example.com:443"] {
            assert_eq!(parse_public_url(t), Some(office.clone()), "{t}");
        }
        assert_eq!(parse_public_url("https://office.example.com:8443").unwrap().host, "office.example.com:8443");
        for t in ["http://office.example.com", "office.example.com", "https://office.example.com/office", "https://me@office.example.com", "https://office.example.com?x=1",
            "https://office.example.com#k=1", "https://office.example.com:0", "https://office.example.com:70000", "https://", "ws://office.example.com", "", "https://é.example"] {
            assert_eq!(parse_public_url(t), None, "{t}");
        }
        // Not public_url(): tests share this process's environment, and the bridge's test covers AGENT_OFFICE_PUBLIC_URL.
        let dir = std::env::temp_dir().join(format!("office-public-{}-{}", std::process::id(), random_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(save_public_url(&dir, "http://office.example.com").unwrap(), None);
        assert!(!dir.join("public-url").exists(), "an http address is never saved");
        assert_eq!(save_public_url(&dir, "https://Office.Example.com/").unwrap(), Some(office.clone()));
        assert_eq!(std::fs::read_to_string(dir.join("public-url")).unwrap(), "https://office.example.com\n");
        assert_eq!(std::fs::metadata(dir.join("public-url")).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(parse_public_url(&std::fs::read_to_string(dir.join("public-url")).unwrap()), Some(office));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn the_public_url_file_is_read_only_when_it_is_a_plain_file_and_saved_over_a_link_without_writing_through_it() {
        use std::os::unix::fs::PermissionsExt;
        if std::env::var_os("AGENT_OFFICE_PUBLIC_URL").is_some() { return; }
        let dir = std::env::temp_dir().join(format!("office-public-link-{}-{}", std::process::id(), random_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let (file, elsewhere) = (dir.join("public-url"), dir.join("elsewhere"));
        std::fs::write(&elsewhere, "https://planted.example.com\n").unwrap();
        std::os::unix::fs::symlink(&elsewhere, &file).unwrap();
        assert_eq!(public_url(&dir, |_| false), None, "a link is not followed");
        std::fs::remove_file(&file).unwrap();
        std::fs::create_dir(&file).unwrap();
        assert_eq!(public_url(&dir, |_| false), None, "nor is a folder read");
        std::fs::remove_dir(&file).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &file).unwrap();
        assert_eq!(save_public_url(&dir, "https://office.example.com").unwrap(), parse_public_url("https://office.example.com"));
        assert_eq!(std::fs::read_to_string(&elsewhere).unwrap(), "https://planted.example.com\n", "the file the link named is untouched");
        assert!(std::fs::symlink_metadata(&file).unwrap().is_file(), "the link was replaced by a plain file");
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        let mut names: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        assert_eq!(names, ["elsewhere", "public-url"], "no file is left behind");
        assert_eq!(public_url(&dir, |_| false), parse_public_url("https://office.example.com"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_public_address_this_computer_already_answers_to_is_ignored() {
        // Not through AGENT_OFFICE_PUBLIC_URL: tests share this process's environment, and the bridge's test covers it.
        if std::env::var_os("AGENT_OFFICE_PUBLIC_URL").is_some() { return; }
        let dir = std::env::temp_dir().join(format!("office-public-mine-{}-{}", std::process::id(), random_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let extra = vec!["my-mac.local".to_string()];
        let local = |h: &str| host_ok(Some(h), 4747, &extra);
        for t in ["https://localhost:4747", "https://127.0.0.1:4747", "https://192.168.1.20:4747", "https://My-Mac.local:4747"] {
            std::fs::write(dir.join("public-url"), format!("{t}\n")).unwrap();
            assert_eq!(public_url(&dir, local), None, "{t}");
            assert!(public_url(&dir, |_| false).is_some(), "{t} is a valid address otherwise");
        }
        for t in ["https://office.example.com", "https://localhost", "https://my-mac.local:8443"] {
            std::fs::write(dir.join("public-url"), format!("{t}\n")).unwrap();
            assert_eq!(public_url(&dir, local), parse_public_url(t), "{t}: not this computer's address on the office's port");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn through_the_tunnel_host_must_be_the_public_address_and_origin_that_https_origin() {
        let url = parse_public_url("https://office.example.com");
        for (host, origin) in [("office.example.com", None), ("Office.Example.com", Some("https://office.example.com")), ("office.example.com", Some("HTTPS://OFFICE.EXAMPLE.COM"))] {
            assert!(public_ok(Some(host), origin, url.as_ref()), "{host} {origin:?}");
        }
        for (host, origin) in [(Some("office.example.com"), Some("http://office.example.com")), (Some("office.example.com"), Some("https://evil.example")), (Some("office.example.com"), Some("null")),
            (Some("office.example.com:4747"), None), (Some("evil.example"), None), (Some("evil.example"), Some("https://office.example.com")), (None, None)] {
            assert!(!public_ok(host, origin, url.as_ref()), "{host:?} {origin:?}");
        }
        assert!(!public_ok(Some("office.example.com"), None, None), "no public address: nothing reaches the office through it");
    }

    #[test]
    fn through_the_tunnel_the_visitor_must_have_reached_cloudflare_over_https() {
        for (proto, visitor) in [(Some("https"), None), (Some(" HTTPS "), None), (None, Some(r#"{"scheme":"https"}"#)), (Some("wss"), None), (Some("http"), Some(r#"{"scheme":"https"}"#))] {
            assert!(visitor_https(proto, visitor), "{proto:?} {visitor:?}");
        }
        for (proto, visitor) in [(None, None), (Some("http"), None), (Some("https, http"), None), (None, Some(r#"{"scheme":"http"}"#)), (None, Some("https")),
            (None, Some(r#"{"scheme":["https"]}"#)), (None, Some("null"))] {
            assert!(!visitor_https(proto, visitor), "{proto:?} {visitor:?}");
        }
    }

    #[test]
    fn keys_compare_exactly_and_launch_codes_work_once() {
        assert!(same(Some("abc"), "abc"));
        assert!(!same(Some("abd"), "abc") && !same(Some("ab"), "abc") && !same(None, "abc"));
        assert_eq!(bearer(Some("Bearer k1")), Some("k1"));
        assert_eq!(bearer(Some("Basic k1")), None);
        assert_eq!(ws_token(Some("agent-office, agent-office.token.k1")), Some("k1"));
        assert_eq!(ws_token(Some("agent-office")), None);
    }

    #[test]
    fn launch_codes_are_files_any_office_can_redeem_once_within_a_minute() {
        let dir = std::env::temp_dir().join(format!("office-codes-{}-{}", std::process::id(), random_hex())).join("data");
        let code = issue(&dir, CodeKind::Login).unwrap();
        assert!(is_token(&code));
        assert_eq!((redeem(&dir, "nope"), redeem(&dir, &"0".repeat(64))), (None, None));
        assert_eq!([CodeKind::of(&code), CodeKind::of(" abcd-efgh "), CodeKind::of("nope")], [Some(CodeKind::Login), Some(CodeKind::Pair), None]);
        assert!(code_file(&dir, CodeKind::Login, &code).exists(), "telling its kind uses no code up");
        assert_eq!(redeem(&dir, &code), Some(CodeKind::Login));
        assert_eq!(redeem(&dir, &code), None, "a code works once");
        // The file format bridge/auth.js reads: the name is the code's SHA-256 (a fixed vector both test suites check).
        assert_eq!(code_file(Path::new("/d"), CodeKind::Login, &"ab".repeat(32)), Path::new("/d/login-codes/271a413bd339c5709fdceaec41f14f11e9fbfb5042d72d331c65f32b284cd09a"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dir.join("login-codes")).unwrap().permissions().mode() & 0o777, 0o700);
            let stale = issue(&dir, CodeKind::Login).unwrap();
            let old = SystemTime::now() - Duration::from_secs(120);
            std::fs::File::options().write(true).open(code_file(&dir, CodeKind::Login, &stale)).unwrap().set_modified(old).unwrap();
            assert_eq!(redeem(&dir, &stale), None, "an expired code is refused");
            let linked = random_hex();
            std::os::unix::fs::symlink(dir.join("ui-token"), code_file(&dir, CodeKind::Login, &linked)).unwrap();
            assert_eq!(redeem(&dir, &linked), None, "a symlink is not a code");
        }
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn five_wrong_pairing_codes_from_one_client_within_a_codes_life_pause_that_client_for_a_minute_then_the_count_starts_over() {
        let (mut wrong, t, me) = (WrongCodes::default(), Instant::now(), "tunnel:203.0.113.7");
        let at = |ms: u64| t + Duration::from_millis(ms);
        for i in 0..4 { assert_eq!(wrong.add(me, at(i)), None); }
        assert_eq!(wrong.paused(me, at(4)), None, "four wrong codes pause nothing");
        assert_eq!(wrong.add(me, at(5)), Some(Pause::Client), "the fifth starts a pause");
        assert_eq!(wrong.paused(me, at(5)), Some(Duration::from_secs(60)));
        assert_eq!(wrong.paused(me, at(5 + 59_999)), Some(Duration::from_millis(1)));
        assert_eq!(wrong.paused(me, at(5 + 60_000)), None, "over after a minute");
        for other in ["tunnel:203.0.113.8", "tunnel", "local"] { assert_eq!(wrong.paused(other, at(5)), None, "{other} is not paused"); }
        assert_eq!(wrong.add(me, at(60_005)), None, "and the count starts over");
        let mut old = WrongCodes::default();
        for _ in 0..4 { old.add(me, t); }
        assert_eq!(old.add(me, t + CodeKind::Pair.life()), None, "wrong codes older than a code's life no longer count");
    }

    #[test]
    fn wrong_codes_from_many_clients_through_the_tunnel_pause_the_tunnel_never_this_computer() {
        let (mut wrong, t) = (WrongCodes::default(), Instant::now());
        for i in 0..WrongCodes::TUNNEL_LIMIT - 1 { assert_eq!(wrong.add(&format!("tunnel:10.0.{}.{}", i / 200, i % 200), t), None, "each client typed only one"); }
        for _ in 0..4 { assert_eq!(wrong.add("local", t), None, "this computer does not count toward the tunnel"); }
        assert_eq!(wrong.add("tunnel:10.9.9.9", t), Some(Pause::Tunnel), "the fiftieth from the tunnel pauses the tunnel");
        for c in ["tunnel:10.0.0.1", "tunnel:192.0.2.1", "tunnel"] { assert_eq!(wrong.paused(c, t), Some(WrongCodes::PAUSE), "{c}"); }
        assert_eq!(wrong.paused("local", t), None, "this computer can still sign in");
        assert_eq!(wrong.paused("tunnel:192.0.2.1", t + WrongCodes::PAUSE), None, "over after a minute");
    }

    #[test]
    fn at_most_max_clients_are_kept_and_a_flood_of_addresses_never_grows_the_count() {
        let (mut wrong, t, life) = (WrongCodes::default(), Instant::now(), CodeKind::Pair.life());
        wrong.add("tunnel:first", t);
        for i in 1..WrongCodes::MAX_CLIENTS { wrong.add(&format!("tunnel:{i}"), t + life); }
        for _ in 0..3 { wrong.add("tunnel:1", t + life + Duration::from_millis(1)); }   // heard from again: 4 wrong codes
        assert_eq!(wrong.len(), WrongCodes::MAX_CLIENTS);
        wrong.add("tunnel:new", t + life + Duration::from_millis(2));                   // tunnel:first had nothing left to count: it goes
        assert_eq!(wrong.len(), WrongCodes::MAX_CLIENTS);
        for i in 0..5000 { wrong.add(&format!("tunnel:flood{i}"), t + life + Duration::from_millis(3)); }
        assert_eq!(wrong.len(), WrongCodes::MAX_CLIENTS, "a flood of addresses never grows it");
        let mut kept = WrongCodes::default();
        for i in 0..WrongCodes::MAX_CLIENTS { kept.add(&format!("tunnel:{i}"), t + Duration::from_millis(i as u64)); }
        for _ in 0..3 { kept.add("tunnel:0", t + Duration::from_secs(2)); }            // the first one, heard from last
        kept.add("tunnel:new", t + Duration::from_secs(3));                              // none idle: tunnel:1 goes, not tunnel:0
        assert_eq!(kept.add("tunnel:0", t + Duration::from_secs(4)), Some(Pause::Client), "tunnel:0 kept its count");
    }

    #[test]
    fn a_pairing_client_is_this_computer_or_a_visitor_through_the_tunnel_by_the_address_cloudflare_gives() {
        assert_eq!(pairing_client(false, Some("203.0.113.7")), "local", "the header means nothing on this computer");
        assert_eq!(pairing_client(true, Some("203.0.113.7")), "tunnel:203.0.113.7");
        assert_eq!(pairing_client(true, Some(" 2001:DB8::1 ")), "tunnel:2001:db8::1");
        let long = "x".repeat(100);
        for bad in [None, Some(""), Some("evil"), Some(long.as_str()), Some("1.2.3.4, 5.6.7.8"), Some(&"1".repeat(46))] {
            assert_eq!(pairing_client(true, bad), "tunnel", "{bad:?}");
        }
    }

    #[test]
    fn pairing_codes_are_8_characters_nobody_mixes_up_typed_any_way_once_for_5_minutes() {
        let dir = std::env::temp_dir().join(format!("office-pair-{}-{}", std::process::id(), random_hex())).join("data");
        assert_eq!(code_file(Path::new("/d"), CodeKind::Pair, "ABCDEFGH"), Path::new("/d/pair-codes/9ac2197d9258257b1ae8463e4214e4cd0a578bc1517f2415928b91be4283fc48"));
        let mut seen = std::collections::HashSet::new();
        for _ in 0..300 {
            let c = issue(&dir, CodeKind::Pair).unwrap();
            assert!(c.len() == 8 && c.bytes().all(|b| b.is_ascii_uppercase() || (b'2'..=b'9').contains(&b)), "{c}");
            seen.extend(c.chars());
        }
        for ch in "01ILO".chars() { assert!(!seen.contains(&ch), "{ch} is never shown"); }
        assert_eq!(seen.len(), 31, "every other letter and digit is used");
        forget(&dir, CodeKind::Pair, Duration::ZERO).unwrap();
        assert_eq!(std::fs::read_dir(dir.join("pair-codes")).unwrap().count(), 0);

        let typed = |c: &str| format!("  {}-{} ", c[..4].to_ascii_lowercase(), &c[4..]);
        let (a, b) = (issue(&dir, CodeKind::Pair).unwrap(), issue(&dir, CodeKind::Pair).unwrap());
        assert_eq!(redeem(&dir, &typed(&a)), Some(CodeKind::Pair));
        assert_eq!(redeem(&dir, &a), None, "a code works once");
        for c in ["ABCD-EFG", "ABCD-EFGHJ", "ABCD-EFG0", "ABCD-EFGI", ""] { assert_eq!(redeem(&dir, c), None, "{c}"); }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dir.join("pair-codes")).unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(std::fs::metadata(code_file(&dir, CodeKind::Pair, &b)).unwrap().permissions().mode() & 0o777, 0o600);
            let set_age = |code: &str, secs: u64| std::fs::File::options().write(true).open(code_file(&dir, CodeKind::Pair, code)).unwrap()
                .set_modified(SystemTime::now() - Duration::from_secs(secs)).unwrap();
            set_age(&b, 4 * 60);
            assert_eq!(redeem(&dir, &b), Some(CodeKind::Pair), "still good after 4 minutes");
            let late = issue(&dir, CodeKind::Pair).unwrap();
            set_age(&late, 5 * 60 + 1);
            assert_eq!(redeem(&dir, &late), None, "an expired code is refused");
        }
        let (login, gone) = (issue(&dir, CodeKind::Login).unwrap(), issue(&dir, CodeKind::Pair).unwrap());
        forget(&dir, CodeKind::Pair, Duration::ZERO).unwrap();
        assert_eq!(redeem(&dir, &gone), None, "forgotten");
        assert_eq!(redeem(&dir, &login), Some(CodeKind::Login), "forgetting pairing codes keeps sign-in links");
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }
}
