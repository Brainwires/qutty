// Renders every built-in companion look (lib/companion/looks.ts BUILTIN_LOOKS) in every mood, and
// its hot, asleep, listening and speaking faces, to standalone SVG files, so the art can be looked
// at without the app: no build, no browser, no window. Each file is the face's own render
// (app/companion/companion-face.tsx, through Denext's renderToString) with the companion's CSS from
// public/styles.css and a theme's colours inlined, moves stopped (each file is a still). One file
// per look × face × theme (light: Paper; dark: Sea Glass), and an index.html contact sheet.
//
//   deno run -A scripts/render-looks.ts [out-dir]   (default: ./looks-preview)

import { renderToString } from "denext";
import { jsx } from "denext/jsx-runtime";
import { join } from "@std/path";
import {
  COMPANION_SCALE,
  COMPANION_VIEWBOX,
  CompanionFace,
  type CompanionFaceProps,
} from "../app/companion/companion-face.tsx";
import { MOODS } from "../lib/companion/face-machine.ts";
import { BUILTIN_LOOKS } from "../lib/companion/looks.ts";
import { applyChromeTheme, themeById } from "../lib/workspace/themes.ts";

const ROOT = new URL("../", import.meta.url);
const out = Deno.args[0] ?? "looks-preview";

/** The companion's CSS: from the face's block to the end of the built-in looks' block. */
async function companionCss(): Promise<string> {
  const css = await Deno.readTextFile(new URL("public/styles.css", ROOT));
  const start = css.indexOf("/* ---- The companion's face");
  const end = css.indexOf(
    "/* Settings → Companion → Look: the picker",
  );
  if (start < 0 || end < start) {
    throw new Error("the companion's CSS in public/styles.css");
  }
  return css.slice(start, end);
}

/** A theme's custom properties, as the app sets them on the document. */
function themeVars(id: string): string {
  const props: string[] = [];
  const theme = themeById(id);
  applyChromeTheme({
    style: {
      setProperty: (k: string, v: string) => props.push(`${k}: ${v};`),
      colorScheme: "",
    },
    setAttribute() {},
  } as never, theme);
  return `color-scheme: ${theme.scheme}; ${props.join(" ")}`;
}

/** Every face to draw: each mood, then the hot, asleep and voice-turn faces. */
const FACES: [string, Partial<CompanionFaceProps>][] = [
  ...MOODS.map((mood): [string, Partial<CompanionFaceProps>] => [mood, {
    mood,
  }]),
  ["hot", { hot: true }],
  ["asleep", { mood: "sleepy", asleep: true }],
  ["listening", { voice: "listening", level: 3 }],
  ["speaking", { voice: "speaking", level: 3 }],
];

const THEMES = [["light", "paper"], ["dark", "sea-glass"]] as const;

const [, , VB_W, VB_H] = COMPANION_VIEWBOX;
/** The file's box: the avatar with room round it for the extras beside the head. */
const PAD = 40;
const W = VB_W * COMPANION_SCALE + 2 * PAD;
const H = VB_H * COMPANION_SCALE + 2 * PAD;

async function main() {
  const css = await companionCss();
  await Deno.mkdir(out, { recursive: true });
  const index: string[] = [];
  for (const [scheme, themeId] of THEMES) {
    const vars = themeVars(themeId);
    for (const look of BUILTIN_LOOKS) {
      const row: string[] = [];
      for (const [name, props] of FACES) {
        const face = await renderToString(
          jsx(CompanionFace as never, {
            state: "idle",
            builtin: look.id,
            ...props,
          }) as never,
        );
        const svg =
          `<svg xmlns="http://www.w3.org/2000/svg" class="companion-overlay" width="${
            2 * W
          }" height="${2 * H}" viewBox="0 0 ${W} ${H}">
<style><![CDATA[
svg.companion-overlay { ${vars} }
${css}
svg.companion-overlay * { animation: none !important; transition: none !important; }
]]></style>
<rect width="100%" height="100%" style="fill: var(--bg, ${
            scheme === "dark" ? "#1b2228" : "#f6f3ec"
          })"/>
<g transform="translate(${PAD} ${PAD})">${
            face.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ')
          }</g>
</svg>
`;
        const file = `${look.id}-${name}-${scheme}.svg`;
        await Deno.writeTextFile(join(out, file), svg);
        row.push(
          `<figure><img src="${file}" width="${W}" height="${H}"><figcaption>${name}</figcaption></figure>`,
        );
      }
      index.push(`<h2>${look.name} (${scheme})</h2><div>${row.join("")}</div>`);
    }
  }
  await Deno.writeTextFile(
    join(out, "index.html"),
    `<!doctype html><meta charset="utf-8"><title>Companion looks</title>
<style>body{font:13px system-ui;margin:16px;background:#888}div{display:flex;flex-wrap:wrap;gap:6px}
figure{margin:0;text-align:center}figcaption{color:#fff}</style>
${index.join("\n")}
`,
  );
  console.log(
    `${BUILTIN_LOOKS.length * FACES.length * THEMES.length} files in ${out}`,
  );
}

await main();
