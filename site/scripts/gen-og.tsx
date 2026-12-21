// The Open Graph share image (public/og.png, 1200x630), drawn with Denext's own ImageResponse
// (satori + resvg, bundled font: offline). Modelled on Denext's docs site. Run once; commit the PNG.
//
//   deno task og
//
// Referenced site-wide from app/layout.tsx (openGraph.images / twitter.images). The picture is
// the hero's idea: a cascade of tiles, the focused one largest, in Qutty's Sea Glass colours.

import type { ReactNode } from "denext";
import { ImageResponse as ImageResponseValue } from "denext/server";
import { encodeBase64 } from "@std/encoding/base64";

// ImageResponse is exported with a non-constructable public type; it IS a class at runtime.
const ImageResponse = ImageResponseValue as unknown as new (
  element: unknown,
  options: Record<string, unknown>,
) => { arrayBuffer(): Promise<ArrayBuffer> };

const OUT = new URL("../public/og.png", import.meta.url).pathname;
const ICON = await Deno.readFile(new URL("../public/icons/icon-192.png", import.meta.url));
const iconSrc = `data:image/png;base64,${encodeBase64(ICON)}`;

const C = {
  ink: "#0d1015",
  tile: "#0d1117",
  head: "#141a22",
  line: "#222a35",
  text: "#d9e0e8",
  text2: "#8e99a8",
  accent: "#7fd8c2",
  amber: "#f3c37a",
  green: "#8fd19e",
};

function Tile(
  { title, focused, flex, children, dot }: {
    title: string;
    focused?: boolean;
    flex: number;
    children?: ReactNode;
    dot?: string;
  },
) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex,
        background: C.tile,
        border: `2px solid ${focused ? C.accent : C.line}`,
        borderRadius: 12,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          height: 34,
          padding: "0 16px",
          background: C.head,
          color: focused ? C.text : C.text2,
          fontSize: 15,
        }}
      >
        {dot
          ? (
            <div
              style={{ width: 9, height: 9, borderRadius: 9, background: dot, marginRight: 10 }}
            />
          )
          : null}
        {title}
      </div>
      <div style={{ display: "flex", flexDirection: "column", flex: 1, padding: "0 36px" }}>
        {children}
      </div>
    </div>
  );
}

const card = (
  <div
    style={{
      width: "100%",
      height: "100%",
      display: "flex",
      background: C.ink,
      padding: 28,
      fontFamily: "sans-serif",
      color: C.text,
    }}
  >
    <div style={{ display: "flex", flex: 1, gap: 10 }}>
      <Tile title="qutty — ~/workspace" focused dot={C.accent} flex={1.75}>
        <div style={{ display: "flex", alignItems: "center", marginTop: 34 }}>
          <img src={iconSrc} width={64} height={64} style={{ borderRadius: 14 }} />
          <span style={{ fontSize: 44, fontWeight: 700, marginLeft: 18, letterSpacing: "-0.02em" }}>
            Qutty
          </span>
          <span
            style={{
              marginLeft: 16,
              fontSize: 17,
              color: C.accent,
              background: "rgba(127,216,194,0.12)",
              border: "1px solid rgba(127,216,194,0.35)",
              borderRadius: 999,
              padding: "4px 12px",
            }}
          >
            MIT · macOS &amp; Linux
          </span>
        </div>
        <div
          style={{
            display: "flex",
            fontSize: 54,
            fontWeight: 700,
            lineHeight: 1.07,
            letterSpacing: "-0.03em",
            marginTop: 30,
          }}
        >
          One workspace for every agent, shell, and tool.
        </div>
        <div
          style={{ display: "flex", fontSize: 23, color: C.text2, marginTop: 22, lineHeight: 1.35 }}
        >
          Claude Code, Codex, Antigravity, Gemini &amp; Ollama tiled beside your editor, Git,
          browser, Jupyter &amp; DB tools.
        </div>
      </Tile>
      <div style={{ display: "flex", flexDirection: "column", flex: 0.95, gap: 10 }}>
        <Tile title="coding — claude · codex · agy" flex={1.3} dot={C.amber}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              marginTop: 22,
              fontSize: 18,
              color: C.text2,
            }}
          >
            <span style={{ color: C.text, fontWeight: 700, marginBottom: 8 }}>
              Bring your own subs
            </span>
            <span>Git-ref turn rewind, live artifacts &amp; offline Private RAG</span>
          </div>
        </Tile>
        <div style={{ display: "flex", flex: 1, gap: 10 }}>
          <Tile title="editor + git" flex={1.1} dot={C.accent} />
          <div style={{ display: "flex", flexDirection: "column", flex: 0.9, gap: 10 }}>
            <Tile title="jupyter" flex={1} dot={C.green} />
            <Tile title="qutty.org" flex={1} />
          </div>
        </div>
      </div>
    </div>
  </div>
);

const png = new Uint8Array(
  await new ImageResponse(card, { width: 1200, height: 630 }).arrayBuffer(),
);
await Deno.writeFile(OUT, png);
console.log(`og: wrote ${OUT} (${png.byteLength} bytes)`);
