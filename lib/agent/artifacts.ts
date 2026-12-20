/**
 * Inline Live Artifacts parser & Playground bridge for Qutty Coding tiles.
 *
 * Extracts renderable artifacts from any Coding harness's markdown output:
 * - XML tags: `<artifact title="..." type="react|html|svg|mermaid|code" language="tsx">...</artifact>`
 * - Fenced artifact blocks: ```` ```tsx artifact title="..." ````
 * - Standalone complete HTML (`<!DOCTYPE html>` / `<html`) or `<svg ...>...</svg>` fenced blocks
 *
 * Converts extracted artifacts directly into Qutty's offline Playground tile (`PlaygroundTile`)
 * or builds a safe sandboxed `srcdoc` for inline iframe preview inside the transcript.
 *
 * Pure and client-safe.
 *
 * @module
 */

import {
  buildPreviewSrcdoc,
  type PlaygroundScriptMode,
  type PlaygroundTile,
  transpileLightTsJsx,
} from "../playground/templates.ts";

export type AgentArtifactKind = "html" | "svg" | "react" | "mermaid" | "code";

export interface AgentArtifact {
  id: string;
  title: string;
  kind: AgentArtifactKind;
  language: string;
  code: string;
  lineCount: number;
  dependencies: string[];
}

const XML_ARTIFACT_RE = /<artifact\b([^>]*)>([\s\S]*?)<\/artifact>/gi;

const FENCED_BLOCK_RE = /```([\w+-]+)(?:[ \t]+([^\n]*))?\n([\s\S]*?)```/g;

const ATTR_RE = /(\w+)\s*=\s*["']([^"']+)["']/g;

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ATTR_RE.exec(raw)) !== null) {
    attrs[m[1].toLowerCase()] = m[2].trim();
  }
  return attrs;
}

function detectDeps(code: string): string[] {
  const deps = new Set<string>();
  const re = /import\s+(?:[^'"]+\s+from\s+)?['"]([^'"./][^'"]*)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    const spec = m[1];
    const pkg = spec.startsWith("@")
      ? spec.split("/").slice(0, 2).join("/")
      : spec.split("/")[0];
    if (pkg) deps.add(pkg);
  }
  return [...deps];
}

function inferKind(
  lang: string,
  code: string,
  explicitType?: string,
): AgentArtifactKind {
  const t = (explicitType ?? "").toLowerCase();
  if (
    t === "html" || t === "svg" || t === "react" || t === "mermaid" ||
    t === "code"
  ) {
    return t;
  }
  const l = lang.toLowerCase();
  if (l === "svg" || /^\s*<svg[\s>]/i.test(code)) return "svg";
  if (l === "mermaid") return "mermaid";
  if (
    l === "html" || l === "htm" || /<!DOCTYPE\s+html|<html[\s>]/i.test(code)
  ) {
    return "html";
  }
  if (l === "tsx" || l === "jsx" || /from\s+['"]react['"]/.test(code)) {
    return "react";
  }
  return "code";
}

function defaultTitle(kind: AgentArtifactKind, index: number): string {
  switch (kind) {
    case "html":
      return `HTML Artifact ${index + 1}`;
    case "svg":
      return `SVG Graphic ${index + 1}`;
    case "react":
      return `React Component ${index + 1}`;
    case "mermaid":
      return `Diagram ${index + 1}`;
    case "code":
      return `Code Artifact ${index + 1}`;
  }
}

/**
 * Extract all renderable artifacts from an assistant message's Markdown text.
 * Deduplicates identical snippets and caps at 8 artifacts per message.
 */
export function parseAgentArtifacts(markdown: string): AgentArtifact[] {
  if (
    !markdown || (!markdown.includes("<artifact") && !markdown.includes("```"))
  ) {
    return [];
  }
  const out: AgentArtifact[] = [];
  const seen = new Set<string>();

  const pushArtifact = (
    codeRaw: string,
    lang: string,
    title?: string,
    explicitType?: string,
  ) => {
    const code = codeRaw.trim();
    if (!code || code.length > 200_000) return;
    const key = `${lang.toLowerCase()}::${code.slice(0, 256)}::${code.length}`;
    if (seen.has(key) || out.length >= 8) return;
    seen.add(key);
    const kind = inferKind(lang, code, explicitType);
    out.push({
      id: `art-${out.length + 1}`,
      title: (title?.trim() || defaultTitle(kind, out.length)).slice(0, 80),
      kind,
      language: lang.toLowerCase() || (kind === "react" ? "tsx" : kind),
      code,
      lineCount: code.split("\n").length,
      dependencies: detectDeps(code),
    });
  };

  // 1. Explicit XML <artifact ...>...</artifact> tags
  XML_ARTIFACT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = XML_ARTIFACT_RE.exec(markdown)) !== null) {
    const attrs = parseAttrs(m[1] ?? "");
    pushArtifact(
      m[2] ?? "",
      attrs.language || attrs.lang || attrs.type || "html",
      attrs.title,
      attrs.type,
    );
  }

  // 2. Fenced code blocks: explicit `artifact` marker OR standalone renderable HTML/SVG/Mermaid
  FENCED_BLOCK_RE.lastIndex = 0;
  while ((m = FENCED_BLOCK_RE.exec(markdown)) !== null) {
    const lang = (m[1] ?? "").toLowerCase();
    const meta = (m[2] ?? "").trim();
    const code = m[3] ?? "";
    const isExplicit = /\bartifact\b/i.test(meta);
    const isStandaloneHtml = (lang === "html" || lang === "htm") &&
      (/<!DOCTYPE\s+html|<html[\s>]|<body[\s>]|<style[\s>]/i.test(code) ||
        code.split("\n").length >= 6);
    const isStandaloneSvg = (lang === "svg" || lang === "xml") &&
      /^\s*<svg[\s>][\s\S]*<\/svg>\s*$/i.test(code.trim());
    const isMermaid = lang === "mermaid" && code.trim().length > 8;
    if (!isExplicit && !isStandaloneHtml && !isStandaloneSvg && !isMermaid) {
      continue;
    }
    const attrs = parseAttrs(meta);
    pushArtifact(code, lang, attrs.title, attrs.type);
  }

  return out;
}

/** Convert an extracted artifact into a `PlaygroundTile` patch ready for `openPlaygroundTile()`. */
export function artifactToPlaygroundPatch(
  artifact: AgentArtifact,
): Partial<PlaygroundTile> {
  if (artifact.kind === "svg") {
    return {
      title: artifact.title,
      tab: "editor",
      html:
        `<div style="display:grid;place-items:center;min-height:100vh;padding:16px;">\n${artifact.code}\n</div>`,
      css: "body { margin: 0; background: #0f1419; color: #e6edf3; }",
      script: "",
      scriptMode: "js",
    };
  }
  if (artifact.kind === "html") {
    // Extract inline <style> / <script> if simple, or pass entire markup into HTML pane.
    const styleMatch = /<style[^>]*>([\s\S]*?)<\/style>/i.exec(artifact.code);
    const scriptMatch = /<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/i.exec(
      artifact.code,
    );
    const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(artifact.code);
    if (bodyMatch) {
      const htmlBody = bodyMatch[1]
        .replace(/<script(?:\s+[^>]*)?>[\s\S]*?<\/script>/gi, "")
        .trim();
      return {
        title: artifact.title,
        tab: "editor",
        html: htmlBody,
        css: styleMatch ? styleMatch[1].trim() : "",
        script: scriptMatch ? scriptMatch[1].trim() : "",
        scriptMode: "js",
      };
    }
    return {
      title: artifact.title,
      tab: "editor",
      html: artifact.code,
      css: "",
      script: "",
      scriptMode: "js",
    };
  }
  if (artifact.kind === "react") {
    const mode: PlaygroundScriptMode = artifact.language === "jsx" ||
        artifact.language === "tsx"
      ? "jsx"
      : "ts";
    return {
      title: artifact.title,
      tab: "editor",
      html: '<div id="app"></div>',
      css:
        "body { margin: 0; padding: 16px; font-family: system-ui, sans-serif; background: #0f1419; color: #e6edf3; }",
      script: artifact.code,
      scriptMode: mode,
    };
  }
  if (artifact.kind === "mermaid") {
    const escaped = artifact.code
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    return {
      title: artifact.title,
      tab: "editor",
      html: `<pre class="mermaid-src">${escaped}</pre>`,
      css:
        ".mermaid-src { font-family: ui-monospace, monospace; background: #141a21; color: #c9d1d9; padding: 16px; border-radius: 8px; overflow: auto; }",
      script: "",
      scriptMode: "js",
    };
  }
  const scriptMode: PlaygroundScriptMode = artifact.language === "ts" ||
      artifact.language === "typescript"
    ? "ts"
    : "js";
  return {
    title: artifact.title,
    tab: "editor",
    html: '<div id="app"></div>',
    css: "",
    script: artifact.code,
    scriptMode,
  };
}

/** Build a sandboxed HTML `srcdoc` string suitable for inline iframe preview of an artifact. */
export function buildArtifactPreviewHtml(artifact: AgentArtifact): string {
  const patch = artifactToPlaygroundPatch(artifact);
  const mode = patch.scriptMode ?? "js";
  const compiledJs = patch.script
    ? (mode === "js" ? patch.script : transpileLightTsJsx(patch.script, mode))
    : "";
  return buildPreviewSrcdoc({
    channelId: artifact.id,
    html: patch.html ?? "",
    css: patch.css ?? "",
    compiledJs,
    includeJsxRuntime: mode === "jsx",
  });
}
