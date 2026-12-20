// Safe, structured Markdown renderer shared by agent tiles (app/agent-tile.tsx) and web Reader
// mode (app/reader-view.tsx). No raw HTML passes through: every block and inline run is rendered
// as JSX from lib/agent/markdown.ts.

import type { ReactNode } from "denext";
import {
  highlight,
  type MdBlock,
  type MdInline,
  parseInline,
  parseMarkdown,
} from "../lib/agent/markdown.ts";
import {
  type MathNode,
  parseLatexMath,
  splitMarkdownMath,
} from "../lib/jupyter/math.ts";

type OpenUrl = (url: string, e: { metaKey: boolean; ctrlKey: boolean }) => void;

function renderMathNodes(nodes: readonly MathNode[]): ReactNode[] {
  return nodes.map((n, idx): ReactNode => {
    switch (n.kind) {
      case "text":
        return (
          <span
            key={idx}
            class={`jup-math-t${n.style ? ` is-${n.style}` : ""}`}
          >
            {n.value}
          </span>
        );
      case "op":
        return <span key={idx} class="jup-math-op">{n.value}</span>;
      case "frac":
        return (
          <span key={idx} class="jup-math-frac">
            <span class="jup-math-num">{renderMathNodes(n.num)}</span>
            <span class="jup-math-den">{renderMathNodes(n.den)}</span>
          </span>
        );
      case "sqrt":
        return (
          <span key={idx} class="jup-math-sqrt">
            <span class="jup-math-rad">√</span>
            <span class="jup-math-rad-body">{renderMathNodes(n.body)}</span>
          </span>
        );
      case "sup":
        return (
          <span key={idx} class="jup-math-script">
            {renderMathNodes(n.base)}
            <sup class="jup-math-sup">{renderMathNodes(n.exp)}</sup>
          </span>
        );
      case "sub":
        return (
          <span key={idx} class="jup-math-script">
            {renderMathNodes(n.base)}
            <sub class="jup-math-sub">{renderMathNodes(n.sub)}</sub>
          </span>
        );
      case "subsup":
        return (
          <span key={idx} class="jup-math-script">
            {renderMathNodes(n.base)}
            <span class="jup-math-stack">
              <sup class="jup-math-sup">{renderMathNodes(n.exp)}</sup>
              <sub class="jup-math-sub">{renderMathNodes(n.sub)}</sub>
            </span>
          </span>
        );
    }
  });
}

/** Render an offline LaTeX math expression cleanly into JSX (zero raw HTML, zero CDN). */
export function LatexMath(props: {
  tex: string;
  display?: boolean;
  testid?: string;
}) {
  const nodes = parseLatexMath(props.tex);
  return props.display
    ? (
      <div
        class="jup-math-display"
        data-testid={props.testid ?? "md-math-display"}
      >
        {renderMathNodes(nodes)}
      </div>
    )
    : (
      <span
        class="jup-math-inline"
        data-testid={props.testid ?? "md-math-inline"}
      >
        {renderMathNodes(nodes)}
      </span>
    );
}

function Inline(props: { text: string; openUrl: OpenUrl }) {
  const segs = props.text.includes("$")
    ? splitMarkdownMath(props.text)
    : [{ kind: "text" as const, value: props.text }];
  return (
    <>
      {segs.map((seg, si) => {
        if (seg.kind === "inline-math") {
          return <LatexMath key={si} tex={seg.tex} />;
        }
        if (seg.kind === "display-math") {
          return <LatexMath key={si} tex={seg.tex} display />;
        }
        return parseInline(seg.value).map((r: MdInline, i) => {
          const key = `${si}-${i}`;
          switch (r.kind) {
            case "text":
              return r.text;
            case "code":
              return <code key={key} class="md-code">{r.text}</code>;
            case "strong":
              return <strong key={key}>{r.text}</strong>;
            case "em":
              return <em key={key}>{r.text}</em>;
            case "link":
              return (
                <a
                  key={key}
                  href={r.href}
                  class="md-link"
                  title={r.href}
                  onClick={(e) => {
                    e.preventDefault();
                    props.openUrl(r.href, {
                      metaKey: e.metaKey,
                      ctrlKey: e.ctrlKey,
                    });
                  }}
                >
                  {r.text}
                </a>
              );
          }
        });
      })}
    </>
  );
}

/** Render pre-parsed Markdown blocks safely into JSX. */
export function MarkdownBlocks(
  props: { blocks: readonly MdBlock[]; openUrl: OpenUrl; className?: string },
) {
  return (
    <div class={props.className ? `md ${props.className}` : "md"}>
      {props.blocks.map((b, i): ReactNode => {
        switch (b.kind) {
          case "heading":
            return (
              <div key={i} class={`md-h md-h${Math.min(b.level, 3)}`}>
                <Inline text={b.text} openUrl={props.openUrl} />
              </div>
            );
          case "paragraph":
            return (
              <p key={i} class="md-p">
                <Inline text={b.text} openUrl={props.openUrl} />
              </p>
            );
          case "list":
            return (
              <div key={i} class="md-list">
                {b.items.map((item, j) => (
                  <div class="md-li" key={j}>
                    <span class="md-li-mark">
                      {b.ordered ? `${b.start + j}.` : "-"}
                    </span>
                    <span>
                      <Inline text={item} openUrl={props.openUrl} />
                    </span>
                  </div>
                ))}
              </div>
            );
          case "quote":
            return (
              <div key={i} class="md-quote">
                <Inline text={b.text} openUrl={props.openUrl} />
              </div>
            );
          case "rule":
            return <div key={i} class="md-rule" />;
          case "code":
            return (
              <pre key={i} class="md-pre" data-lang={b.lang || undefined}>
                {highlight(b.text, b.lang).map((tok, j) =>
                  tok.t === "plain"
                    ? tok.s
                    : <span key={j} class={`hl-${tok.t}`}>{tok.s}</span>
                )}
              </pre>
            );
        }
      })}
    </div>
  );
}

/** Parse and render a Markdown string safely into JSX. */
export function Markdown(props: { text: string; openUrl(url: string): void }) {
  return (
    <MarkdownBlocks
      blocks={parseMarkdown(props.text)}
      openUrl={(url) => props.openUrl(url)}
    />
  );
}
