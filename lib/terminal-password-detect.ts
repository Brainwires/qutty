// Password prompt detection & macOS terminal header helpers (#37).
//
// Detects interactive password/passphrase/PIN/OTP prompts from PTY output so Qutty can:
// 1. Display a Secure Input lock badge in the tile header while sensitive entry is active.
// 2. Automatically redact keystrokes in the I/O inspector (lib/terminal-inspector.ts) until
//    the user submits (Enter) or cancels (Ctrl-C / Ctrl-D) or the shell returns to its prompt.

const MAX_TAIL = 256;

// Strip CSI, OSC, DCS/APC, and single-char ESC sequences so prompts colored by sudo/ssh still match.
const ANSI_RE =
  // deno-lint-ignore no-control-regex
  /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[@-Z\\-_])/g;

const PASSWORD_PROMPT_RE =
  /^(?:(?:\[sudo\]\s*)?password(?:\s+for\s+[^:\r\n]{1,64})?|[^:\s]{1,64}@[^:\s]{1,96}'s\s+password|enter\s+(?:passphrase|password|pin|passcode)(?:\s+for\s+[^:\r\n]{1,120})?|(?:current|new|old|retype\s+new|confirm\s+new|root|user|sudo|ssh|gpg|key|vault|disk|login|kerberos|smb)\s+(?:password|passphrase)|passphrase(?:\s+for\s+[^:\r\n]{1,120})?|verification\s+code|one-time\s+password|2fa\s+code|mfa\s+code|otp|pin|passcode|security\s+token|access\s+token)\s*:\s*$/i;

/** Strip ANSI escape codes and control chars (keeping CR/LF) from terminal output. */
function stripAnsiForPrompt(raw: string): string {
  return raw.replace(ANSI_RE, "");
}

/** True when the trailing line of `text` looks like an interactive password/passphrase prompt. */
export function isPasswordPrompt(text: string): boolean {
  const clean = stripAnsiForPrompt(text);
  // Look at the active (last) line after the most recent newline/CR.
  const idx = Math.max(clean.lastIndexOf("\n"), clean.lastIndexOf("\r"));
  const line = (idx >= 0 ? clean.slice(idx + 1) : clean).trim();
  if (!line || line.length > 180) return false;
  return PASSWORD_PROMPT_RE.test(line);
}

/** Per-tile tracker for active password prompts. */
export class PasswordPromptTracker {
  #tails = new Map<string, string>();
  #secure = new Set<string>();

  /** Feed PTY output for tile `id`; returns whether tile `id` is now at a password prompt. */
  onOutput(id: string, data: string): boolean {
    const clean = stripAnsiForPrompt(data);
    const prev = this.#tails.get(id) ?? "";
    const combined = (prev + clean).slice(-MAX_TAIL);
    this.#tails.set(id, combined);

    if (isPasswordPrompt(combined)) {
      this.#secure.add(id);
      return true;
    }
    // If substantial non-empty output arrived on a fresh line (e.g., command resumed output),
    // clear secure mode.
    if (this.#secure.has(id) && /[\r\n]/.test(clean)) {
      const idx = Math.max(
        combined.lastIndexOf("\n"),
        combined.lastIndexOf("\r"),
      );
      const tailLine = combined.slice(idx + 1).trim();
      if (tailLine.length > 0 && !isPasswordPrompt(tailLine)) {
        this.#secure.delete(id);
      }
    }
    return this.#secure.has(id);
  }

  /** Feed user input sent to tile `id`; Enter, Ctrl-C, or Ctrl-D ends the password prompt. */
  onInput(id: string, data: string): boolean {
    if (!this.#secure.has(id)) return false;
    if (
      data.includes("\r") || data.includes("\n") || data.includes("\x03") ||
      data.includes("\x04")
    ) {
      this.#secure.delete(id);
      this.#tails.set(id, "");
      return false;
    }
    return true;
  }

  /** Explicitly clear secure state for tile `id` (e.g., OSC 133 command done). */
  clear(id: string): boolean {
    const had = this.#secure.delete(id);
    this.#tails.set(id, "");
    return had;
  }

  /** Remove all state for a closed tile. */
  remove(id: string): void {
    this.#secure.delete(id);
    this.#tails.delete(id);
  }

  isSecure(id: string): boolean {
    return this.#secure.has(id);
  }

  /** Snapshot of all tile IDs currently in secure prompt state. */
  secureIds(): ReadonlySet<string> {
    return new Set(this.#secure);
  }
}

/**
 * Compact folder label for the tile header's folder proxy button (macOS Finder / file manager).
 * Returns the leaf folder name (or `~` for home, `/` for root).
 */
export function proxyFolderName(cwd: string, home?: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  if (!trimmed) return cwd.startsWith("/") ? "/" : cwd;
  if (home) {
    const normHome = home.replace(/[\\/]+$/, "");
    if (trimmed === normHome) return "~";
  }
  const sep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return sep >= 0 ? trimmed.slice(sep + 1) || "/" : trimmed;
}
