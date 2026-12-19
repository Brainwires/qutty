/**
 * Zero-config Ghostty-style shell integration auto-injection for `zsh`, `bash`, and `fish`.
 *
 * Emits lightweight OSC 133 (`A`/`B`/`C`/`D;<exit>`) prompt/command marks and OSC 7 CWD reports
 * automatically when Qutty launches a login shell—without modifying the user's `~/.zshrc`,
 * `~/.bashrc`, or `~/.config/fish/config.fish`.
 *
 * - **zsh:** sets `ZDOTDIR` to `<injectDir>/zsh` and preserves the user's original `ZDOTDIR` in
 *   `QUTTY_USER_ZDOTDIR`; our `.zshenv`/`.zprofile`/`.zshrc`/`.zlogin` restore `ZDOTDIR` before
 *   sourcing the user's own startup files and skip hooking if Qutty's full shell-agent script
 *   (`__qutty_precmd`) is already loaded.
 * - **fish:** prepends `<injectDir>/fish` to `XDG_DATA_DIRS` so fish automatically loads
 *   `<injectDir>/fish/fish/vendor_conf.d/qutty-auto.fish` without touching user config.
 * - **bash:** sets `ENV` / `BASH_ENV` or injects a safe `PROMPT_COMMAND` guard when unset.
 *
 * Set `QUTTY_SHELL_INTEGRATION=0` in the environment to opt out.
 *
 * Client-safe and pure (file materialization happens in `desktop/pty.ts`).
 *
 * @module
 */

export type AutoInjectShell = "zsh" | "bash" | "fish";

/** Identify the POSIX shell family from an executable path (`/bin/zsh`, `/opt/homebrew/bin/fish`). */
export function detectInjectShell(shellPath: string): AutoInjectShell | null {
  const base = shellPath.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ??
    "";
  if (base === "zsh" || base === "-zsh") return "zsh";
  if (base === "bash" || base === "-bash") return "bash";
  if (base === "fish" || base === "-fish") return "fish";
  return null;
}

/** Files materialized under `<injectRoot>` once per launch by `desktop/pty.ts`. */
export const AUTO_INJECT_FILES: Readonly<Record<string, string>> = {
  "zsh/.zshenv":
    `# Qutty zero-config shell integration wrapper (restores user ZDOTDIR immediately).
if [[ -n "$QUTTY_USER_ZDOTDIR" ]]; then
  ZDOTDIR="$QUTTY_USER_ZDOTDIR"
else
  unset ZDOTDIR
fi
if [[ -f "\${ZDOTDIR:-$HOME}/.zshenv" ]]; then
  builtin source "\${ZDOTDIR:-$HOME}/.zshenv"
fi
export QUTTY_ORIG_ZDOTDIR="\${ZDOTDIR:-}"
ZDOTDIR="$QUTTY_INJECT_ZDOTDIR"
`,
  "zsh/.zprofile": `if [[ -n "$QUTTY_ORIG_ZDOTDIR" ]]; then
  ZDOTDIR="$QUTTY_ORIG_ZDOTDIR"
else
  unset ZDOTDIR
fi
if [[ -f "\${ZDOTDIR:-$HOME}/.zprofile" ]]; then
  builtin source "\${ZDOTDIR:-$HOME}/.zprofile"
fi
ZDOTDIR="$QUTTY_INJECT_ZDOTDIR"
`,
  "zsh/.zshrc": `if [[ -n "$QUTTY_ORIG_ZDOTDIR" ]]; then
  ZDOTDIR="$QUTTY_ORIG_ZDOTDIR"
else
  unset ZDOTDIR
fi
if [[ -f "\${ZDOTDIR:-$HOME}/.zshrc" ]]; then
  builtin source "\${ZDOTDIR:-$HOME}/.zshrc"
fi
if [[ "$QUTTY_SHELL_INTEGRATION" != "0" && -z "\${__QUTTY_AUTO_LOADED:-}" ]] && ! (( $+functions[__qutty_precmd] )); then
  __QUTTY_AUTO_LOADED=1
  __qutty_auto_cmd_active=0
  __qutty_auto_preexec() {
    __qutty_auto_cmd_active=1
    builtin printf '\\e]133;C\\a'
  }
  __qutty_auto_precmd() {
    local ec=$?
    if (( __qutty_auto_cmd_active )); then
      builtin printf '\\e]133;D;%d\\a' "$ec"
      __qutty_auto_cmd_active=0
    fi
    builtin printf '\\e]7;file://%s%s\\a' "\${HOST:-localhost}" "$PWD"
    builtin printf '\\e]133;A\\a'
  }
  autoload -Uz add-zsh-hook 2>/dev/null && {
    add-zsh-hook precmd __qutty_auto_precmd
    add-zsh-hook preexec __qutty_auto_preexec
  }
fi
unset QUTTY_INJECT_ZDOTDIR QUTTY_USER_ZDOTDIR QUTTY_ORIG_ZDOTDIR
`,
  "zsh/.zlogin": `if [[ -f "\${ZDOTDIR:-$HOME}/.zlogin" ]]; then
  builtin source "\${ZDOTDIR:-$HOME}/.zlogin"
fi
`,
  "fish/fish/vendor_conf.d/qutty-auto.fish":
    `# Qutty zero-config shell integration for fish (OSC 133 + OSC 7).
if status is-interactive; and test "$QUTTY_SHELL_INTEGRATION" != "0"
  if not functions -q __qutty_precmd; and not set -q __qutty_auto_loaded
    set -g __qutty_auto_loaded 1
    set -g __qutty_auto_active 0
    function __qutty_auto_preexec --on-event fish_preexec
      set -g __qutty_auto_active 1
      printf '\\e]133;C\\a'
    end
    function __qutty_auto_prompt --on-event fish_prompt
      set -l ec $status
      if test "$__qutty_auto_active" = "1"
        printf '\\e]133;D;%d\\a' $ec
        set -g __qutty_auto_active 0
      end
      printf '\\e]7;file://%s%s\\a' (hostname) "$PWD"
      printf '\\e]133;A\\a'
    end
  end
end
`,
  "bash/init.bash":
    `# Qutty zero-config shell integration for bash (OSC 133 + OSC 7).
if [[ "$QUTTY_SHELL_INTEGRATION" != "0" && -z "\${__QUTTY_AUTO_LOADED:-}" ]] && ! declare -F __qutty_precmd >/dev/null 2>&1; then
  __QUTTY_AUTO_LOADED=1
  __qutty_auto_active=0
  __qutty_auto_debug() {
    if [[ "$BASH_COMMAND" != "$PROMPT_COMMAND" && "$__qutty_auto_active" -eq 0 ]]; then
      __qutty_auto_active=1
      printf '\\e]133;C\\a'
    fi
  }
  __qutty_auto_prompt() {
    local ec=$?
    if [[ "$__qutty_auto_active" -eq 1 ]]; then
      printf '\\e]133;D;%d\\a' "$ec"
      __qutty_auto_active=0
    fi
    printf '\\e]7;file://%s%s\\a' "\${HOSTNAME:-localhost}" "$PWD"
    printf '\\e]133;A\\a'
  }
  trap '__qutty_auto_debug' DEBUG
  PROMPT_COMMAND="__qutty_auto_prompt\${PROMPT_COMMAND:+;\$PROMPT_COMMAND}"
fi
`,
};

/**
 * Compute environment overrides to enable zero-config shell integration for `shellPath` without
 * mutating the user's own dotfiles. Returns `null` when unsupported or opted out.
 */
export function shellAutoInjectEnv(
  shellPath: string,
  injectRoot: string,
  env: Readonly<Record<string, string>>,
): Record<string, string> | null {
  if (env.QUTTY_SHELL_INTEGRATION === "0") return null;
  const kind = detectInjectShell(shellPath);
  if (!kind) return null;
  const root = injectRoot.replace(/\/+$/, "");

  if (kind === "zsh") {
    const zshDir = `${root}/zsh`;
    return {
      ...(env.ZDOTDIR ? { QUTTY_USER_ZDOTDIR: env.ZDOTDIR } : {}),
      QUTTY_INJECT_ZDOTDIR: zshDir,
      ZDOTDIR: zshDir,
    };
  }
  if (kind === "fish") {
    const fishData = `${root}/fish`;
    const prev = env.XDG_DATA_DIRS || "/usr/local/share:/usr/share";
    const parts = prev.split(":").filter(Boolean);
    const next = parts.includes(fishData) ? prev : `${fishData}:${prev}`;
    return { XDG_DATA_DIRS: next };
  }
  if (kind === "bash") {
    const bashScript = `${root}/bash/init.bash`;
    const prev = env.PROMPT_COMMAND ?? "";
    const loader =
      `[[ -z "\${__QUTTY_AUTO_LOADED:-}" && -r "${bashScript}" ]] && source "${bashScript}"`;
    return {
      PROMPT_COMMAND: prev ? `${loader}; ${prev}` : loader,
    };
  }
  return null;
}
