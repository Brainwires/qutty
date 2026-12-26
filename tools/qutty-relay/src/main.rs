//! qutty-relay: the Qutty agent hub's shims as one small executable, for Windows (where the
//! bash + `nc -U` shims in resources/bin cannot run). Installed by Qutty as
//! `~/.qutty/bin/qutty-mcp.exe` and `~/.qutty/bin/qutty-hook.exe`, two copies of this program; it
//! picks what to be from its own name (argv0):
//!
//! - `qutty-mcp`: the hub's MCP server as a stdio command. It relays MCP's JSON-RPC lines between
//!   its stdin / stdout and the hub, both ways, until either side ends.
//! - `qutty-hook [harness]`: a Claude Code or Codex hook command. It sends the hook's JSON input
//!   (stdin) to the hub as one line and prints the hub's one-line JSON reply.
//! - `qutty-hook say <text...> [--wait] [...]`: the companion's `say` (see resources/bin/qutty-hook).
//! - `qutty-hook send [seconds]`: one line from stdin to the hub, every line back (the shell agent's
//!   client inside WSL, resources/bin/qutty-agent).
//! - `qutty-ctl status [--stdout] <working|blocked|done|idle> [message...]`: emit a Universal
//!   `OSC 7501` Agent Status escape sequence to the controlling terminal (or stdout).
//!
//! Under any other name the first argument says which: `qutty-relay mcp`, `qutty-relay hook claude`.
//!
//! Where the hub is: `QUTTY_HUB` (`host:port`) with the tile's `QUTTY_TILE_TOKEN`, sent as the
//! first line (the TCP endpoint on 127.0.0.1 every Windows tile gets, and the Docker sandbox's);
//! on macOS and Linux also `QUTTY_SOCK`, a unix socket, which wins when it exists. Outside Qutty
//! (none of them set) `qutty-mcp` and `qutty-hook` exit 0 at once and print nothing, so a
//! user-scope registration is harmless in other terminals; a hook that cannot reach the hub prints
//! nothing either, and the agent carries on as if there were no hook. The same behaviour as the
//! bash shims, which stay the macOS and Linux ones.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
use std::process::exit;
use std::thread;
use std::time::Duration;

/// How long a connect may take (the hub is on this machine).
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

/// Where the hub is, from the environment.
enum Hub {
    #[cfg(unix)]
    Unix(String),
    Tcp {
        addr: String,
        token: String,
    },
}

/// A non-empty environment variable.
fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

#[cfg(unix)]
fn is_socket(path: &str) -> bool {
    use std::os::unix::fs::FileTypeExt;
    std::fs::metadata(path)
        .map(|m| m.file_type().is_socket())
        .unwrap_or(false)
}

/// The hub this tile talks to, or `None` outside Qutty.
fn hub() -> Option<Hub> {
    #[cfg(unix)]
    if let Some(sock) = var("QUTTY_SOCK") {
        if is_socket(&sock) {
            return Some(Hub::Unix(sock));
        }
    }
    match (var("QUTTY_HUB"), var("QUTTY_TILE_TOKEN")) {
        (Some(addr), Some(token)) => Some(Hub::Tcp { addr, token }),
        _ => None,
    }
}

impl Hub {
    fn describe(&self) -> &str {
        match self {
            #[cfg(unix)]
            Hub::Unix(path) => path,
            Hub::Tcp { addr, .. } => addr,
        }
    }

    fn is_tcp(&self) -> bool {
        matches!(self, Hub::Tcp { .. })
    }

    /// A connection to the hub, the token already sent on TCP.
    fn connect(&self) -> io::Result<Conn> {
        match self {
            #[cfg(unix)]
            Hub::Unix(path) => Ok(Conn::Unix(std::os::unix::net::UnixStream::connect(path)?)),
            Hub::Tcp { addr, token } => {
                let mut last = io::Error::new(io::ErrorKind::NotFound, "no address");
                for sa in addr.to_socket_addrs()? {
                    match TcpStream::connect_timeout(&sa, CONNECT_TIMEOUT) {
                        Ok(mut s) => {
                            let _ = s.set_nodelay(true);
                            s.write_all(format!("{token}\n").as_bytes())?;
                            return Ok(Conn::Tcp(s));
                        }
                        Err(e) => last = e,
                    }
                }
                Err(last)
            }
        }
    }
}

/// One connection to the hub: TCP, or a unix socket on macOS and Linux.
enum Conn {
    #[cfg(unix)]
    Unix(std::os::unix::net::UnixStream),
    Tcp(TcpStream),
}

impl Conn {
    fn try_clone(&self) -> io::Result<Conn> {
        Ok(match self {
            #[cfg(unix)]
            Conn::Unix(s) => Conn::Unix(s.try_clone()?),
            Conn::Tcp(s) => Conn::Tcp(s.try_clone()?),
        })
    }

    fn shutdown_write(&self) {
        let _ = match self {
            #[cfg(unix)]
            Conn::Unix(s) => s.shutdown(Shutdown::Write),
            Conn::Tcp(s) => s.shutdown(Shutdown::Write),
        };
    }

    fn set_read_timeout(&self, t: Duration) {
        let _ = match self {
            #[cfg(unix)]
            Conn::Unix(s) => s.set_read_timeout(Some(t)),
            Conn::Tcp(s) => s.set_read_timeout(Some(t)),
        };
    }
}

impl Read for Conn {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            #[cfg(unix)]
            Conn::Unix(s) => s.read(buf),
            Conn::Tcp(s) => s.read(buf),
        }
    }
}

impl Write for Conn {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self {
            #[cfg(unix)]
            Conn::Unix(s) => s.write(buf),
            Conn::Tcp(s) => s.write(buf),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            #[cfg(unix)]
            Conn::Unix(s) => s.flush(),
            Conn::Tcp(s) => s.flush(),
        }
    }
}

// -------------------------------------------------------------------------------------------
// qutty-mcp
// -------------------------------------------------------------------------------------------

/// Relay stdin to the hub and the hub to stdout until the hub closes the connection.
fn mcp() -> ! {
    let Some(hub) = hub() else { exit(0) };
    let conn = match hub.connect() {
        Ok(c) => c,
        Err(_) => {
            eprintln!(
                "qutty-mcp: cannot reach the Qutty hub at {}",
                hub.describe()
            );
            exit(1);
        }
    };
    let Ok(mut up) = conn.try_clone() else {
        eprintln!("qutty-mcp: cannot use the connection to the Qutty hub");
        exit(1);
    };
    thread::spawn(move || {
        let mut stdin = io::stdin().lock();
        let mut buf = [0u8; 64 * 1024];
        loop {
            match stdin.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if up.write_all(&buf[..n]).is_err() {
                        break;
                    }
                }
            }
        }
        // The client is done: the hub ends the session and closes, which ends the main loop.
        up.shutdown_write();
    });
    let mut down = conn;
    let mut stdout = io::stdout().lock();
    let mut buf = [0u8; 64 * 1024];
    loop {
        match down.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if stdout
                    .write_all(&buf[..n])
                    .and_then(|_| stdout.flush())
                    .is_err()
                {
                    break;
                }
            }
        }
    }
    exit(0)
}

// -------------------------------------------------------------------------------------------
// qutty-hook
// -------------------------------------------------------------------------------------------

/// Send one line to the hub, return its first line back (`timeout`: how long it may stay idle).
/// `None` when the hub cannot be reached; on TCP a refused token's JSON-RPC error is dropped.
fn ask_hub(hub: &Hub, line: &str, timeout: Duration) -> Option<String> {
    let mut conn = hub.connect().ok()?;
    conn.write_all(format!("{line}\n").as_bytes()).ok()?;
    conn.set_read_timeout(timeout);
    let mut reply = Vec::new();
    BufReader::new(conn).read_until(b'\n', &mut reply).ok()?;
    let text = String::from_utf8_lossy(&reply);
    let text = text.trim_end_matches(['\n', '\r']).to_string();
    if text.is_empty() || (hub.is_tcp() && text.contains("\"jsonrpc\"")) {
        return None;
    }
    Some(text)
}

/// A JSON string for `s` (control characters other than tab, newline and return are dropped).
fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            c if (c as u32) < 0x20 => {}
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The JSON string value of `"key":"…"` in `text`, unescaped (enough for the hub's replies).
fn json_field(text: &str, key: &str) -> Option<String> {
    let start = text.find(&format!("\"{key}\":\""))? + key.len() + 4;
    let mut out = String::new();
    let mut chars = text[start..].chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => return Some(out),
            '\\' => match chars.next()? {
                'n' => out.push('\n'),
                't' => out.push('\t'),
                'r' => out.push('\r'),
                'b' | 'f' => {}
                'u' => {
                    let hex: String = chars.by_ref().take(4).collect();
                    let code = u32::from_str_radix(&hex, 16).ok()?;
                    out.push(char::from_u32(code).unwrap_or('\u{fffd}'));
                }
                other => out.push(other),
            },
            c => out.push(c),
        }
    }
    None
}

/// `qutty-hook say …`: the companion says something; `--wait` prints the button pressed.
fn say(args: &[String]) -> ! {
    let Some(hub) = hub() else { exit(0) };
    let wait = args.iter().any(|a| a == "--wait");
    let list: Vec<String> = args.iter().map(|a| json_str(a)).collect();
    let line = format!("{{\"qutty\":\"say\",\"args\":[{}]}}", list.join(","));
    let timeout = Duration::from_secs(if wait { 130 } else { 10 });
    let Some(reply) = ask_hub(&hub, &line, timeout) else {
        exit(0)
    };
    if reply.contains("\"error\":") {
        let why = json_field(&reply, "error").unwrap_or_default();
        eprintln!("qutty-hook say: {why}");
        exit(1);
    }
    if let Some(action) = json_field(&reply, "action") {
        println!("{action}");
    }
    exit(0)
}

/// `qutty-hook send [seconds]`: the first line of stdin to the hub, then every line it answers to
/// stdout until it closes the connection (or stays silent for `seconds`, default 10). The shell
/// agent's client inside WSL (resources/bin/qutty-agent) reaches the hub on Windows through it.
fn send(args: &[String]) -> ! {
    let Some(hub) = hub() else { exit(0) };
    let secs = args
        .first()
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|n| *n > 0)
        .unwrap_or(10);
    let mut line = String::new();
    let _ = io::stdin().lock().read_line(&mut line);
    let line = line.trim_end_matches(['\r', '\n']);
    let Ok(mut conn) = hub.connect() else { exit(1) };
    if conn.write_all(format!("{line}\n").as_bytes()).is_err() {
        exit(1);
    }
    conn.set_read_timeout(Duration::from_secs(secs));
    let mut stdout = io::stdout().lock();
    let mut buf = [0u8; 64 * 1024];
    loop {
        match conn.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if stdout
                    .write_all(&buf[..n])
                    .and_then(|_| stdout.flush())
                    .is_err()
                {
                    break;
                }
            }
        }
    }
    exit(0)
}

/// One hook call: stdin (one JSON object) to the hub, its one-line reply to stdout.
fn hook(args: &[String]) -> ! {
    match args.first().map(String::as_str) {
        Some("say") => say(&args[1..]),
        Some("send") => send(&args[1..]),
        _ => {}
    }
    let Some(hub) = hub() else { exit(0) };
    let harness = args
        .first()
        .filter(|h| {
            !h.is_empty()
                && h.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
        })
        .map(String::as_str)
        .unwrap_or("");
    let mut raw = Vec::new();
    let _ = io::stdin().read_to_end(&mut raw);
    // One JSON object; a raw newline cannot occur inside a JSON string, so dropping them is safe.
    let input: String = String::from_utf8_lossy(&raw)
        .chars()
        .filter(|c| *c != '\r' && *c != '\n')
        .collect();
    let input = if input.trim().is_empty() {
        "null".to_string()
    } else {
        input
    };
    let line = format!("{{\"qutty\":\"hook\",\"harness\":\"{harness}\",\"input\":{input}}}");
    if let Some(reply) = ask_hub(&hub, &line, Duration::from_secs(10)) {
        if reply.starts_with('{') {
            let mut stdout = io::stdout().lock();
            let _ = writeln!(stdout, "{reply}");
            let _ = stdout.flush();
        }
    }
    exit(0)
}

// -------------------------------------------------------------------------------------------
// qutty-ctl (Universal OSC 7501 status helper)
// -------------------------------------------------------------------------------------------

fn normalize_osc_state(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "working" | "busy" | "running" => Some("working"),
        "blocked" | "waiting" | "needs_input" | "needs-input" | "permission" | "input" => {
            Some("blocked")
        }
        "done" | "complete" | "completed" | "finished" => Some("done"),
        "idle" | "clear" | "reset" => Some("idle"),
        _ => None,
    }
}

fn sanitize_osc_message(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_space = false;
    for ch in raw.chars() {
        let code = ch as u32;
        if ch == '\t' || ch == '\n' || ch == '\r' || ch == ' ' {
            if !out.is_empty() && !prev_space {
                out.push(' ');
                prev_space = true;
            }
            continue;
        }
        if code < 0x20 || code == 0x7f || (0x80..=0x9f).contains(&code) {
            continue;
        }
        out.push(ch);
        prev_space = false;
        if out.chars().count() >= 160 {
            break;
        }
    }
    out.trim().to_string()
}

fn ctl_status(args: &[String]) -> ! {
    let mut idx = 0;
    let mut to_stdout = false;
    if args.first().map(String::as_str) == Some("--stdout") {
        to_stdout = true;
        idx = 1;
    }
    let Some(raw_state) = args.get(idx) else {
        eprintln!("usage: qutty-ctl status [--stdout] <working|blocked|done|idle> [message...]");
        exit(2);
    };
    let Some(canonical) = normalize_osc_state(raw_state) else {
        eprintln!(
            "qutty-ctl status: unknown state '{raw_state}' (expected working|blocked|done|idle)"
        );
        exit(2);
    };
    let msg = if args.len() > idx + 1 {
        sanitize_osc_message(&args[idx + 1..].join(" "))
    } else {
        String::new()
    };
    let seq = if msg.is_empty() {
        format!("\x1b]7501;{canonical}\x07")
    } else {
        format!("\x1b]7501;{canonical};{msg}\x07")
    };
    if !to_stdout {
        #[cfg(unix)]
        if let Ok(mut tty) = std::fs::OpenOptions::new().write(true).open("/dev/tty") {
            let _ = tty.write_all(seq.as_bytes()).and_then(|_| tty.flush());
            exit(0);
        }
        #[cfg(windows)]
        if let Ok(mut tty) = std::fs::OpenOptions::new().write(true).open("CONOUT$") {
            let _ = tty.write_all(seq.as_bytes()).and_then(|_| tty.flush());
            exit(0);
        }
    }
    let mut stdout = io::stdout().lock();
    let _ = stdout.write_all(seq.as_bytes()).and_then(|_| stdout.flush());
    exit(0)
}

fn ctl(args: &[String]) -> ! {
    match args.first().map(String::as_str) {
        Some("status") => ctl_status(&args[1..]),
        _ => {
            eprintln!("usage: qutty-ctl status [--stdout] <working|blocked|done|idle> [message...]");
            exit(2);
        }
    }
}

// -------------------------------------------------------------------------------------------
// main
// -------------------------------------------------------------------------------------------

/// What this program was started as: its file name without a directory or `.exe`.
fn invoked_as(argv0: &str) -> String {
    let name = argv0.rsplit(['/', '\\']).next().unwrap_or(argv0);
    let lower = name.to_ascii_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
}

fn main() {
    let mut args: Vec<String> = std::env::args_os()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let name = invoked_as(args.first().map(String::as_str).unwrap_or(""));
    if !args.is_empty() {
        args.remove(0);
    }
    match name.as_str() {
        "qutty-mcp" => mcp(),
        "qutty-hook" => hook(&args),
        "qutty-ctl" => ctl(&args),
        _ => match args.first().map(String::as_str) {
            Some("mcp") => mcp(),
            Some("hook") => hook(&args[1..]),
            Some("ctl") => ctl(&args[1..]),
            _ => {
                eprintln!(
                    "usage: qutty-relay mcp | qutty-relay hook [harness] | qutty-relay hook say <text...>\n\
                     \x20      | qutty-relay hook send [seconds] (one line from stdin, every line back)\n\
                     \x20      | qutty-relay ctl status [--stdout] <working|blocked|done|idle> [message...]\n\
                     (installed as qutty-mcp.exe, qutty-hook.exe, and qutty-ctl.exe, it picks the mode from its name)"
                );
                exit(2);
            }
        },
    }
}
