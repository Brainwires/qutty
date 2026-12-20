/**
 * Zero-dependency, XSS-safe LaTeX math tokenizer/AST & Markdown math splitter for Qutty's native
 * Jupyter notebook tile. Renders common university CS, linear algebra, probability, calculus, and
 * ML notation cleanly offline without external CDNs.
 *
 * Pure and client-safe.
 *
 * @module
 */

export type MathNode =
  | {
    readonly kind: "text";
    readonly value: string;
    readonly style?: "italic" | "bold" | "roman" | "bb";
  }
  | { readonly kind: "op"; readonly value: string }
  | {
    readonly kind: "frac";
    readonly num: readonly MathNode[];
    readonly den: readonly MathNode[];
  }
  | { readonly kind: "sqrt"; readonly body: readonly MathNode[] }
  | {
    readonly kind: "sup";
    readonly base: readonly MathNode[];
    readonly exp: readonly MathNode[];
  }
  | {
    readonly kind: "sub";
    readonly base: readonly MathNode[];
    readonly sub: readonly MathNode[];
  }
  | {
    readonly kind: "subsup";
    readonly base: readonly MathNode[];
    readonly sub: readonly MathNode[];
    readonly exp: readonly MathNode[];
  };

const LATEX_SYMBOLS: Readonly<Record<string, string>> = {
  // Lowercase Greek
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ε",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  vartheta: "ϑ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  pi: "π",
  rho: "ρ",
  sigma: "σ",
  tau: "τ",
  upsilon: "υ",
  phi: "φ",
  varphi: "φ",
  chi: "χ",
  psi: "ψ",
  omega: "ω",
  // Uppercase Greek
  Gamma: "Γ",
  Delta: "Δ",
  Theta: "Θ",
  Lambda: "Λ",
  Xi: "Ξ",
  Pi: "Π",
  Sigma: "Σ",
  Upsilon: "Υ",
  Phi: "Φ",
  Psi: "Ψ",
  Omega: "Ω",
  // Calculus, Linear Algebra, Logic, Set Theory
  infty: "∞",
  partial: "∂",
  nabla: "∇",
  sum: "∑",
  prod: "∏",
  int: "∫",
  iint: "∬",
  oint: "∮",
  pm: "±",
  mp: "∓",
  times: "×",
  cdot: "·",
  div: "÷",
  ast: "∗",
  star: "⋆",
  circ: "∘",
  bullet: "•",
  oplus: "⊕",
  otimes: "⊗",
  leq: "≤",
  le: "≤",
  geq: "≥",
  ge: "≥",
  neq: "≠",
  ne: "≠",
  approx: "≈",
  equiv: "≡",
  sim: "∼",
  simeq: "≃",
  propto: "∝",
  ll: "≪",
  gg: "≫",
  in: "∈",
  notin: "∉",
  ni: "∋",
  subset: "⊂",
  subseteq: "⊆",
  supset: "⊃",
  supseteq: "⊇",
  cup: "∪",
  cap: "∩",
  emptyset: "∅",
  varnothing: "∅",
  forall: "∀",
  exists: "∃",
  neg: "¬",
  land: "∧",
  lor: "∨",
  to: "→",
  rightarrow: "→",
  leftarrow: "←",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  Leftarrow: "⇐",
  Leftrightarrow: "⇔",
  mapsto: "↦",
  iff: "⟺",
  implies: "⟹",
  ldots: "…",
  cdots: "⋯",
  vdots: "⋮",
  ddots: "⋱",
  angle: "∠",
  perp: "⊥",
  parallel: "∥",
  prime: "′",
  deg: "°",
  langle: "⟨",
  rangle: "⟩",
  lceil: "⌈",
  rceil: "⌉",
  lfloor: "⌊",
  rfloor: "⌋",
  quad: "  ",
  qquad: "    ",
  ",": " ",
  ";": " ",
  "!": "",
  " ": " ",
  "{": "{",
  "}": "}",
  "%": "%",
  "_": "_",
};

const BLACKBOARD: Readonly<Record<string, string>> = {
  R: "ℝ",
  N: "ℕ",
  Z: "ℤ",
  Q: "ℚ",
  C: "ℂ",
  E: "𝔼",
  P: "ℙ",
  F: "𝔽",
};

const ROMAN_FUNCS = new Set([
  "sin",
  "cos",
  "tan",
  "cot",
  "sec",
  "csc",
  "arcsin",
  "arccos",
  "arctan",
  "sinh",
  "cosh",
  "tanh",
  "log",
  "ln",
  "exp",
  "lim",
  "min",
  "max",
  "arg",
  "argmin",
  "argmax",
  "det",
  "dim",
  "gcd",
  "hom",
  "inf",
  "ker",
  "sup",
  "Pr",
  "softmax",
  "ReLU",
]);

function readGroup(
  src: string,
  pos: number,
): { content: string; next: number } {
  let i = pos;
  while (i < src.length && src[i] === " ") i++;
  if (i >= src.length) return { content: "", next: i };
  if (src[i] === "{") {
    let depth = 1;
    let j = i + 1;
    while (j < src.length && depth > 0) {
      if (src[j] === "\\" && j + 1 < src.length) {
        j += 2;
        continue;
      }
      if (src[j] === "{") depth++;
      else if (src[j] === "}") depth--;
      j++;
    }
    return { content: src.slice(i + 1, Math.max(i + 1, j - 1)), next: j };
  }
  if (src[i] === "\\") {
    let j = i + 1;
    if (j < src.length && /[A-Za-z]/.test(src[j])) {
      while (j < src.length && /[A-Za-z]/.test(src[j])) j++;
    } else if (j < src.length) {
      j++;
    }
    return { content: src.slice(i, j), next: j };
  }
  return { content: src[i], next: i + 1 };
}

/** Parse a LaTeX math expression into structured {@linkcode MathNode} items. */
export function parseLatexMath(raw: string): MathNode[] {
  const src = raw.trim().replace(/^\\\[|\\\]$/g, "").replace(/^\$\$|\$\$$/g, "")
    .trim();
  const nodes: MathNode[] = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Superscript / subscript attached to previous node
    if ((ch === "^" || ch === "_") && nodes.length > 0) {
      const base = [nodes.pop()!];
      let sub: MathNode[] | undefined;
      let exp: MathNode[] | undefined;
      while (i < src.length && (src[i] === "^" || src[i] === "_")) {
        const kind = src[i];
        const g = readGroup(src, i + 1);
        i = g.next;
        const parsed = parseLatexMath(g.content);
        if (kind === "^") exp = parsed;
        else sub = parsed;
        while (i < src.length && src[i] === " ") i++;
      }
      if (sub && exp) nodes.push({ kind: "subsup", base, sub, exp });
      else if (exp) nodes.push({ kind: "sup", base, exp });
      else if (sub) nodes.push({ kind: "sub", base, sub });
      continue;
    }

    if (ch === "{") {
      const g = readGroup(src, i);
      i = g.next;
      nodes.push(...parseLatexMath(g.content));
      continue;
    }

    if (ch === "\\") {
      let j = i + 1;
      let cmd = "";
      if (j < src.length && /[A-Za-z]/.test(src[j])) {
        while (j < src.length && /[A-Za-z]/.test(src[j])) j++;
        cmd = src.slice(i + 1, j);
      } else if (j < src.length) {
        cmd = src[j];
        j++;
      }
      i = j;

      if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
        const num = readGroup(src, i);
        const den = readGroup(src, num.next);
        i = den.next;
        nodes.push({
          kind: "frac",
          num: parseLatexMath(num.content),
          den: parseLatexMath(den.content),
        });
        continue;
      }
      if (cmd === "sqrt") {
        // Optional root index [n]
        while (i < src.length && src[i] === " ") i++;
        if (src[i] === "[") {
          const end = src.indexOf("]", i);
          if (end > i) i = end + 1;
        }
        const body = readGroup(src, i);
        i = body.next;
        nodes.push({ kind: "sqrt", body: parseLatexMath(body.content) });
        continue;
      }
      if (cmd === "text" || cmd === "mathrm" || cmd === "operatorname") {
        const g = readGroup(src, i);
        i = g.next;
        nodes.push({ kind: "text", value: g.content, style: "roman" });
        continue;
      }
      if (cmd === "mathbf" || cmd === "boldsymbol" || cmd === "vec") {
        const g = readGroup(src, i);
        i = g.next;
        nodes.push({ kind: "text", value: g.content, style: "bold" });
        continue;
      }
      if (cmd === "mathbb") {
        const g = readGroup(src, i);
        i = g.next;
        const mapped = g.content.split("").map((c) => BLACKBOARD[c] ?? c).join(
          "",
        );
        nodes.push({ kind: "text", value: mapped, style: "bb" });
        continue;
      }
      if (cmd === "hat" || cmd === "bar" || cmd === "tilde") {
        const g = readGroup(src, i);
        i = g.next;
        const comb = cmd === "hat"
          ? "\u0302"
          : cmd === "bar"
          ? "\u0304"
          : "\u0303";
        nodes.push({
          kind: "text",
          value: `${g.content}${comb}`,
          style: "italic",
        });
        continue;
      }
      if (cmd === "left" || cmd === "right") {
        const g = readGroup(src, i);
        i = g.next;
        if (g.content !== ".") {
          const sym = g.content.startsWith("\\")
            ? (LATEX_SYMBOLS[g.content.slice(1)] ?? g.content.slice(1))
            : g.content;
          nodes.push({ kind: "op", value: sym });
        }
        continue;
      }
      if (ROMAN_FUNCS.has(cmd)) {
        nodes.push({ kind: "text", value: cmd, style: "roman" });
        continue;
      }
      if (cmd in LATEX_SYMBOLS) {
        const sym = LATEX_SYMBOLS[cmd];
        if (sym) nodes.push({ kind: "op", value: sym });
        continue;
      }
      if (cmd === "\\") {
        nodes.push({ kind: "op", value: " ; " });
        continue;
      }
      if (cmd) nodes.push({ kind: "text", value: cmd, style: "roman" });
      continue;
    }

    if (/[A-Za-z]/.test(ch)) {
      nodes.push({ kind: "text", value: ch, style: "italic" });
      i++;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      nodes.push({ kind: "text", value: src.slice(i, j), style: "roman" });
      i = j;
      continue;
    }

    nodes.push({ kind: "op", value: ch === "-" ? "−" : ch });
    i++;
  }
  return nodes;
}

export type MathSegment =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "inline-math"; readonly tex: string }
  | { readonly kind: "display-math"; readonly tex: string };

/**
 * Split a Markdown string into plain text and LaTeX math segments (`$$...$$` and `$...$`),
 * preserving inline code spans (`` `...` ``) and avoiding false positives on currency (`$100`).
 */
export function splitMarkdownMath(input: string): MathSegment[] {
  const out: MathSegment[] = [];
  let buf = "";
  const flush = () => {
    if (buf) {
      out.push({ kind: "text", value: buf });
      buf = "";
    }
  };

  let i = 0;
  while (i < input.length) {
    // Keep backtick code spans untouched so `$var` inside code stays literal.
    if (input[i] === "`") {
      let ticks = 1;
      while (input[i + ticks] === "`") ticks++;
      const close = input.indexOf("`".repeat(ticks), i + ticks);
      if (close >= 0) {
        buf += input.slice(i, close + ticks);
        i = close + ticks;
        continue;
      }
    }
    if (input[i] === "\\" && input[i + 1] === "$") {
      buf += "$";
      i += 2;
      continue;
    }
    // Display math $$...$$
    if (input[i] === "$" && input[i + 1] === "$") {
      const close = input.indexOf("$$", i + 2);
      if (close > i + 2) {
        flush();
        out.push({
          kind: "display-math",
          tex: input.slice(i + 2, close).trim(),
        });
        i = close + 2;
        continue;
      }
    }
    // Inline math $...$ (must not start/end with space, must not cross blank line,
    // and ignores currency tokens like `$50,` or `$19.99 `).
    if (
      input[i] === "$" && input[i + 1] && !/\s/.test(input[i + 1]) &&
      input[i + 1] !== "$" &&
      !/^\$\d[\d,.]*(?:[,.;:!?]?(?:\s|$))/.test(input.slice(i))
    ) {
      let j = i + 1;
      let found = -1;
      while (j < input.length) {
        if (input[j] === "\n" && input[j + 1] === "\n") break;
        if (input[j] === "\\" && j + 1 < input.length) {
          j += 2;
          continue;
        }
        if (input[j] === "$") {
          if (!/\s/.test(input[j - 1]) && !/\d/.test(input[j + 1] ?? "")) {
            found = j;
          }
          break;
        }
        j++;
      }
      if (found > i + 1) {
        const candidate = input.slice(i + 1, found);
        if (!/^\d[\d,.]*$/.test(candidate)) {
          flush();
          out.push({ kind: "inline-math", tex: candidate });
          i = found + 1;
          continue;
        }
      }
    }
    buf += input[i];
    i++;
  }
  flush();
  return out;
}

function escapeMathHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderNodesHtml(nodes: readonly MathNode[]): string {
  return nodes.map((n) => {
    switch (n.kind) {
      case "text":
        return `<span class="jup-math-t${n.style ? ` is-${n.style}` : ""}">${
          escapeMathHtml(n.value)
        }</span>`;
      case "op":
        return `<span class="jup-math-op">${escapeMathHtml(n.value)}</span>`;
      case "frac":
        return `<span class="jup-math-frac"><span class="jup-math-num">${
          renderNodesHtml(n.num)
        }</span><span class="jup-math-den">${
          renderNodesHtml(n.den)
        }</span></span>`;
      case "sqrt":
        return `<span class="jup-math-sqrt"><span class="jup-math-rad">√</span><span class="jup-math-rad-body">${
          renderNodesHtml(n.body)
        }</span></span>`;
      case "sup":
        return `<span class="jup-math-script">${
          renderNodesHtml(n.base)
        }<sup class="jup-math-sup">${renderNodesHtml(n.exp)}</sup></span>`;
      case "sub":
        return `<span class="jup-math-script">${
          renderNodesHtml(n.base)
        }<sub class="jup-math-sub">${renderNodesHtml(n.sub)}</sub></span>`;
      case "subsup":
        return `<span class="jup-math-script">${
          renderNodesHtml(n.base)
        }<span class="jup-math-stack"><sup class="jup-math-sup">${
          renderNodesHtml(n.exp)
        }</sup><sub class="jup-math-sub">${
          renderNodesHtml(n.sub)
        }</sub></span></span>`;
    }
  }).join("");
}

/** Render a LaTeX math string into XSS-safe semantic HTML for Markdown Preview & WYSIWYG. */
export function renderLatexMathHtml(tex: string, display = false): string {
  const inner = renderNodesHtml(parseLatexMath(tex));
  const attr = escapeMathHtml(tex.trim());
  return display
    ? `<div class="jup-math-display" data-math-display="1" data-tex="${attr}">${inner}</div>`
    : `<span class="jup-math-inline" data-math-inline="1" data-tex="${attr}">${inner}</span>`;
}
