// Settings → Agents → ACP Providers: universal Agent Client Protocol registry UI.
// Lets users one-click add community ACP harnesses (Aider ACP, Amp, Cline, Copilot CLI, Kiro CLI,
// Pi, Qwen Code) or configure any custom ACP-compliant binary + args + env vars + accent colour.

import { useRef, useState } from "denext";
import {
  ACP_CATALOG_TEMPLATES,
  type CustomAcpProvider,
  DEFAULT_ACP_COLOR,
  DEFAULT_ACP_GLYPH,
  formatAcpArgs,
  formatAcpEnv,
  MAX_ACP_LABEL,
  MAX_ACP_PROGRAM,
  MAX_ACP_PROVIDERS,
  nextAcpProviderId,
  parseAcpArgs,
  parseAcpEnv,
} from "../lib/agent/acp-registry.ts";

export function AcpProvidersSection(
  props: {
    providers: readonly CustomAcpProvider[];
    onChange(providers: CustomAcpProvider[]): void;
  },
) {
  const { providers } = props;
  const [selected, setSelected] = useState<string | null>(
    providers[0]?.id ?? null,
  );
  const [draft, setDraft] = useState<Record<string, string>>({});
  const current = providers.find((p) => p.id === selected) ?? providers[0];

  const latest = useRef(providers);
  latest.current = providers;
  const change = (next: CustomAcpProvider[]) => {
    latest.current = next;
    props.onChange(next);
  };

  const update = (patch: Partial<CustomAcpProvider>) => {
    if (!current) return;
    change(
      latest.current.map((p) => {
        if (p.id !== current.id) return p;
        const next: CustomAcpProvider = { ...p, ...patch };
        if (next.enabled === true) delete next.enabled;
        if (next.env && Object.keys(next.env).length === 0) delete next.env;
        if (!next.color) delete next.color;
        if (!next.glyph) delete next.glyph;
        return next;
      }),
    );
  };

  const commit = (
    field: "label" | "program" | "args" | "env" | "glyph",
    value: string,
  ) => {
    setDraft(({ [field]: _gone, ...rest }) => rest);
    if (field === "label") {
      if (value.trim()) update({ label: value.trim().slice(0, MAX_ACP_LABEL) });
    } else if (field === "program") {
      if (value.trim()) {
        update({ program: value.trim().slice(0, MAX_ACP_PROGRAM) });
      }
    } else if (field === "args") {
      update({ args: parseAcpArgs(value) });
    } else if (field === "env") {
      update({ env: parseAcpEnv(value) });
    } else if (field === "glyph") {
      const g = [...value.trim()].slice(0, 2).join("");
      update({ glyph: g || undefined });
    }
  };

  const addCustom = () => {
    if (latest.current.length >= MAX_ACP_PROVIDERS) return;
    const id = nextAcpProviderId(latest.current, "acp");
    const created: CustomAcpProvider = {
      id,
      label: `Custom ACP ${latest.current.length + 1}`,
      program: "my-acp-agent",
      args: ["acp"],
      color: DEFAULT_ACP_COLOR,
      glyph: DEFAULT_ACP_GLYPH,
    };
    change([...latest.current, created]);
    setSelected(id);
    setDraft({});
  };

  const addFromTemplate = (tpl: CustomAcpProvider) => {
    const existing = latest.current.find((p) => p.id === tpl.id);
    if (existing) {
      setSelected(existing.id);
      setDraft({});
      return;
    }
    if (latest.current.length >= MAX_ACP_PROVIDERS) return;
    const next: CustomAcpProvider = {
      ...tpl,
      args: [...tpl.args],
      ...(tpl.env ? { env: { ...tpl.env } } : {}),
    };
    change([...latest.current, next]);
    setSelected(next.id);
    setDraft({});
  };

  const remove = () => {
    if (!current) return;
    const rest = latest.current.filter((p) => p.id !== current.id);
    change(rest);
    setSelected(rest[0]?.id ?? null);
    setDraft({});
  };

  return (
    <div class="agent-presets" data-testid="acp-providers">
      <div class="field">
        <span class="field-label">Built-in ACP &amp; CLI harnesses</span>
        <span class="field-hint">
          Claude Code, Codex, Antigravity (<code>agy acp</code>), Gemini CLI (
          <code>gemini --acp</code>), OpenCode (<code>opencode acp</code>),
          Goose (<code>goose acp</code>), and Aider are built into the{" "}
          <code>+</code>{" "}
          → Coding menu automatically using your installed CLIs and
          subscriptions.
        </span>
      </div>

      <div class="field">
        <span class="field-label">Quick-add from ACP Registry</span>
        <div
          class="agent-preset-list"
          role="group"
          aria-label="ACP Registry templates"
          data-testid="acp-catalog"
        >
          {ACP_CATALOG_TEMPLATES.map((tpl) => {
            const added = providers.some((p) => p.id === tpl.id);
            return (
              <button
                type="button"
                class={`btn-quiet${added ? " is-active" : ""}`}
                data-testid={`acp-template-${tpl.id}`}
                key={tpl.id}
                title={`${tpl.program}${
                  tpl.args.length ? ` ${tpl.args.join(" ")}` : ""
                }${tpl.docs ? ` — ${tpl.docs}` : ""}`}
                onClick={() => addFromTemplate(tpl)}
              >
                {added ? "✓ " : "+ "}
                {tpl.label}
              </button>
            );
          })}
        </div>
      </div>

      <div class="field">
        <span class="field-label">Configured custom ACP providers</span>
        <div
          class="agent-preset-list"
          role="listbox"
          aria-label="Custom ACP providers"
        >
          {providers.map((p) => (
            <button
              type="button"
              role="option"
              aria-selected={p.id === current?.id}
              class={`agent-preset-item${
                p.id === current?.id ? " is-active" : ""
              }`}
              data-testid="acp-provider-item"
              data-id={p.id}
              key={p.id}
              onClick={() => {
                setSelected(p.id);
                setDraft({});
              }}
            >
              {p.label}
              {p.enabled === false ? " (off)" : ""}
            </button>
          ))}
          <button
            type="button"
            class="btn-quiet"
            data-testid="acp-provider-add"
            disabled={providers.length >= MAX_ACP_PROVIDERS}
            onClick={addCustom}
          >
            + Add custom
          </button>
        </div>
        <span class="field-hint">
          Any CLI speaking Agent Client Protocol (JSON-RPC 2.0 over stdio) can
          run inside a Qutty Coding tile.
        </span>
      </div>

      {current && (
        <div class="agent-preset-editor" data-testid="acp-provider-editor">
          <label class="field-check">
            <input
              type="checkbox"
              data-testid="acp-provider-enabled"
              checked={current.enabled !== false}
              onChange={(e) =>
                update({
                  enabled: (e.target as HTMLInputElement).checked
                    ? true
                    : false,
                })}
            />
            <span class="field-label">Show in + → Coding menu</span>
          </label>
          <label class="field">
            <span class="field-label">Display name</span>
            <input
              type="text"
              class="font-custom"
              data-testid="acp-provider-label"
              maxLength={MAX_ACP_LABEL}
              spellcheck={false}
              value={draft.label ?? current.label}
              onInput={(e) =>
                setDraft({
                  ...draft,
                  label: (e.target as HTMLInputElement).value,
                })}
              onBlur={(e) =>
                commit("label", (e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
          </label>
          <label class="field">
            <span class="field-label">Program (binary name or path)</span>
            <input
              type="text"
              class="font-custom"
              data-testid="acp-provider-program"
              maxLength={MAX_ACP_PROGRAM}
              spellcheck={false}
              autocomplete="off"
              placeholder="kiro-cli"
              value={draft.program ?? current.program}
              onInput={(e) =>
                setDraft({
                  ...draft,
                  program: (e.target as HTMLInputElement).value,
                })}
              onBlur={(e) =>
                commit("program", (e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
          </label>
          <label class="field">
            <span class="field-label">ACP arguments</span>
            <input
              type="text"
              class="font-custom"
              data-testid="acp-provider-args"
              spellcheck={false}
              autocomplete="off"
              placeholder="acp"
              value={draft.args ?? formatAcpArgs(current.args)}
              onInput={(e) =>
                setDraft({
                  ...draft,
                  args: (e.target as HTMLInputElement).value,
                })}
              onBlur={(e) =>
                commit("args", (e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
            <span class="field-hint">
              Space-separated flags passed to the binary to start ACP on stdio
              (e.g. <code>acp</code> or <code>--acp</code>).
            </span>
          </label>
          <label class="field">
            <span class="field-label">Extra environment variables</span>
            <textarea
              class="agent-preset-prompt"
              data-testid="acp-provider-env"
              rows={3}
              spellcheck={false}
              placeholder="KEY=VALUE (one per line)"
              value={draft.env ?? formatAcpEnv(current.env)}
              onInput={(e) =>
                setDraft({
                  ...draft,
                  env: (e.target as HTMLTextAreaElement).value,
                })}
              onBlur={(e) =>
                commit("env", (e.target as HTMLTextAreaElement).value)}
            />
          </label>
          <div
            class="field"
            style={{ display: "flex", gap: "12px", alignItems: "center" }}
          >
            <label
              style={{ display: "flex", gap: "6px", alignItems: "center" }}
            >
              <span class="field-label">Accent</span>
              <input
                type="color"
                data-testid="acp-provider-color"
                value={current.color ?? DEFAULT_ACP_COLOR}
                onChange={(e) =>
                  update({ color: (e.target as HTMLInputElement).value })}
              />
            </label>
            <label
              style={{ display: "flex", gap: "6px", alignItems: "center" }}
            >
              <span class="field-label">Glyph</span>
              <input
                type="text"
                class="font-custom"
                data-testid="acp-provider-glyph"
                style={{ width: "48px", textAlign: "center" }}
                maxLength={2}
                value={draft.glyph ?? current.glyph ?? DEFAULT_ACP_GLYPH}
                onInput={(e) =>
                  setDraft({
                    ...draft,
                    glyph: (e.target as HTMLInputElement).value,
                  })}
                onBlur={(e) =>
                  commit("glyph", (e.target as HTMLInputElement).value)}
              />
            </label>
          </div>
          <div class="agent-preset-actions">
            <button
              type="button"
              class="btn-quiet is-danger"
              data-testid="acp-provider-delete"
              onClick={remove}
            >
              Remove provider
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
