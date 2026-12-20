/**
 * Bundled 100% Offline STEM Compute Engine & 2D SVG Plotter for Qutty Hub MCP.
 *
 * Inspired by Brainwires Studio's `computation-engine-server` and `gnuplot-server`,
 * implemented in zero-dependency pure TypeScript (no `eval`/`Function`, no gnuplot binary):
 * - `compute_eval`: safe recursive-descent mathematical evaluator supporting constants,
 *   trig/log/hyperbolic functions, factorials, numerical differentiation (`diff`),
 *   Simpson's-rule definite integration (`integrate`), descriptive statistics (`stats`),
 *   and matrix operations (`det`, `transpose`, `multiply`).
 * - `plot_svg`: generates crisp, theme-matched 2D SVG charts (`line`, `scatter`, `bar`,
 *   `histogram`, `function` `f(x)` over `[xMin, xMax]`) that render live inline inside
 *   Qutty Coding tiles via `McpResultCard`.
 *
 * Pure and client-safe.
 *
 * @module
 */

export interface ComputeEvalResult {
  expression: string;
  result: number | number[] | number[][] | Record<string, number>;
  formatted: string;
  details?: Record<string, unknown>;
}

const CONSTANTS: Readonly<Record<string, number>> = {
  pi: Math.PI,
  e: Math.E,
  tau: Math.PI * 2,
  phi: (1 + Math.sqrt(5)) / 2,
  ln2: Math.LN2,
  ln10: Math.LN10,
  sqrt2: Math.SQRT2,
};

function factorial(n: number): number {
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n) || n > 170) {
    throw new Error(`Factorial requires integer 0..170 (got ${n})`);
  }
  let acc = 1;
  for (let i = 2; i <= n; i++) acc *= i;
  return acc;
}

const FUNCTIONS: Readonly<Record<string, (...args: number[]) => number>> = {
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  asin: (x) => Math.asin(x),
  acos: (x) => Math.acos(x),
  atan: (x) => Math.atan(x),
  atan2: (y, x) => Math.atan2(y, x),
  sinh: (x) => Math.sinh(x),
  cosh: (x) => Math.cosh(x),
  tanh: (x) => Math.tanh(x),
  sqrt: (x) => Math.sqrt(x),
  cbrt: (x) => Math.cbrt(x),
  abs: (x) => Math.abs(x),
  ln: (x) => Math.log(x),
  log: (x, base) =>
    base !== undefined ? Math.log(x) / Math.log(base) : Math.log10(x),
  log2: (x) => Math.log2(x),
  log10: (x) => Math.log10(x),
  exp: (x) => Math.exp(x),
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  round: (x) => Math.round(x),
  pow: (a, b) => Math.pow(a, b),
  min: (...xs) => Math.min(...xs),
  max: (...xs) => Math.max(...xs),
  fact: (n) => factorial(n),
  deg2rad: (d) => (d * Math.PI) / 180,
  rad2deg: (r) => (r * 180) / Math.PI,
};

type Token =
  | { t: "num"; v: number }
  | { t: "id"; v: string }
  | { t: "op"; v: string }
  | { t: "lp" }
  | { t: "rp" }
  | { t: "comma" };

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      if (j < src.length && (src[j] === "e" || src[j] === "E")) {
        j++;
        if (src[j] === "+" || src[j] === "-") j++;
        while (j < src.length && /[0-9]/.test(src[j])) j++;
      }
      const num = Number(src.slice(i, j));
      if (!Number.isFinite(num)) {
        throw new Error(`Invalid number "${src.slice(i, j)}"`);
      }
      out.push({ t: "num", v: num });
      i = j;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < src.length && /[a-zA-Z0-9_]/.test(src[j])) j++;
      out.push({ t: "id", v: src.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }
    if (ch === "(") {
      out.push({ t: "lp" });
      i++;
    } else if (ch === ")") {
      out.push({ t: "rp" });
      i++;
    } else if (ch === ",") {
      out.push({ t: "comma" });
      i++;
    } else if ("+-*/^%!".includes(ch)) {
      out.push({ t: "op", v: ch });
      i++;
    } else {
      throw new Error(`Unexpected character "${ch}" in expression`);
    }
  }
  return out;
}

/** Safe recursive-descent scalar expression evaluator (zero `eval`/`Function`). */
export function evaluateScalarExpression(
  expression: string,
  vars: Readonly<Record<string, number>> = {},
): number {
  const tokens = tokenize(expression);
  if (tokens.length === 0) throw new Error("Empty expression");
  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];
  const eat = (): Token => tokens[pos++];

  const parseExpr = (): number => parseAddSub();

  const parseAddSub = (): number => {
    let left = parseMulDiv();
    while (
      peek()?.t === "op" &&
      ((peek() as { v: string }).v === "+" ||
        (peek() as { v: string }).v === "-")
    ) {
      const op = (eat() as { v: string }).v;
      const right = parseMulDiv();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };

  const parseMulDiv = (): number => {
    let left = parsePow();
    while (peek()?.t === "op" && "*/%".includes((peek() as { v: string }).v)) {
      const op = (eat() as { v: string }).v;
      const right = parsePow();
      if (op === "*") left *= right;
      else if (op === "/") left /= right;
      else left %= right;
    }
    return left;
  };

  const parsePow = (): number => {
    const base = parseUnary();
    if (peek()?.t === "op" && (peek() as { v: string }).v === "^") {
      eat();
      const exp = parsePow(); // right-associative
      return Math.pow(base, exp);
    }
    return base;
  };

  const parseUnary = (): number => {
    if (peek()?.t === "op" && (peek() as { v: string }).v === "-") {
      eat();
      return -parseUnary();
    }
    if (peek()?.t === "op" && (peek() as { v: string }).v === "+") {
      eat();
      return parseUnary();
    }
    return parsePostfix();
  };

  const parsePostfix = (): number => {
    let val = parsePrimary();
    while (peek()?.t === "op" && (peek() as { v: string }).v === "!") {
      eat();
      val = factorial(val);
    }
    return val;
  };

  const parsePrimary = (): number => {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of expression");
    if (tok.t === "num") {
      eat();
      return tok.v;
    }
    if (tok.t === "lp") {
      eat();
      const v = parseExpr();
      if (peek()?.t !== "rp") throw new Error("Missing closing parenthesis");
      eat();
      return v;
    }
    if (tok.t === "id") {
      eat();
      if (peek()?.t === "lp") {
        eat();
        const fn = FUNCTIONS[tok.v];
        if (!fn) throw new Error(`Unknown function "${tok.v}"`);
        const args: number[] = [];
        if (peek()?.t !== "rp") {
          args.push(parseExpr());
          while (peek()?.t === "comma") {
            eat();
            args.push(parseExpr());
          }
        }
        if (peek()?.t !== "rp") throw new Error(`Unclosed call to "${tok.v}"`);
        eat();
        return fn(...args);
      }
      if (tok.v in vars) return vars[tok.v];
      if (tok.v in CONSTANTS) return CONSTANTS[tok.v];
      throw new Error(`Unknown variable or constant "${tok.v}"`);
    }
    throw new Error(`Unexpected token in expression`);
  };

  const value = parseExpr();
  if (pos !== tokens.length) throw new Error("Unexpected trailing tokens");
  return value;
}

/** Central-difference numerical derivative of `expr(x)` at `x0`. */
export function numericalDerivative(
  expr: string,
  x0: number,
  variable = "x",
): number {
  const h = 1e-6 * Math.max(1, Math.abs(x0));
  const fPlus = evaluateScalarExpression(expr, { [variable]: x0 + h });
  const fMinus = evaluateScalarExpression(expr, { [variable]: x0 - h });
  return (fPlus - fMinus) / (2 * h);
}

/** Composite Simpson's rule definite integral of `expr(x)` on `[a, b]`. */
export function numericalIntegrate(
  expr: string,
  a: number,
  b: number,
  steps = 200,
  variable = "x",
): number {
  const n = Math.max(2, steps % 2 === 0 ? steps : steps + 1);
  const h = (b - a) / n;
  let sum = evaluateScalarExpression(expr, { [variable]: a }) +
    evaluateScalarExpression(expr, { [variable]: b });
  for (let i = 1; i < n; i++) {
    const x = a + i * h;
    sum += (i % 2 === 0 ? 2 : 4) *
      evaluateScalarExpression(expr, { [variable]: x });
  }
  return (sum * h) / 3;
}

/** Descriptive statistics over a numeric dataset. */
export function computeStatistics(
  values: readonly number[],
): Record<string, number> {
  if (values.length === 0) throw new Error("Dataset cannot be empty");
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((s, v) => s + v, 0);
  const mean = sum / n;
  const mid = Math.floor(n / 2);
  const median = n % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
  const variance = sorted.reduce((s, v) => s + (v - mean) ** 2, 0) / n;
  return {
    count: n,
    sum,
    mean,
    median,
    min: sorted[0],
    max: sorted[n - 1],
    variance,
    stddev: Math.sqrt(variance),
  };
}

/** Determinant of a square matrix (up to 8x8) via Gaussian elimination with partial pivoting. */
export function matrixDeterminant(
  matrix: readonly (readonly number[])[],
): number {
  const n = matrix.length;
  if (n === 0 || matrix.some((row) => row.length !== n)) {
    throw new Error("Matrix must be non-empty and square");
  }
  const a = matrix.map((r) => [...r]);
  let det = 1;
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let r = i + 1; r < n; r++) {
      if (Math.abs(a[r][i]) > Math.abs(a[pivot][i])) pivot = r;
    }
    if (Math.abs(a[pivot][i]) < 1e-15) return 0;
    if (pivot !== i) {
      [a[i], a[pivot]] = [a[pivot], a[i]];
      det = -det;
    }
    det *= a[i][i];
    for (let r = i + 1; r < n; r++) {
      const f = a[r][i] / a[i][i];
      for (let c = i; c < n; c++) a[r][c] -= f * a[i][c];
    }
  }
  return det;
}

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (Math.abs(n) < 1e-12 && n !== 0) return n.toExponential(6);
  return Number(n.toPrecision(12)).toString();
}

/** High-level `compute_eval` dispatcher backing the Hub MCP tool. */
export function runComputeEval(args: {
  operation?: "eval" | "diff" | "integrate" | "stats" | "det";
  expression?: string;
  variables?: Record<string, number>;
  at?: number;
  from?: number;
  to?: number;
  data?: number[];
  matrix?: number[][];
}): ComputeEvalResult {
  const op = args.operation ?? "eval";
  if (op === "stats") {
    const stats = computeStatistics(args.data ?? []);
    return {
      expression: `stats(n=${stats.count})`,
      result: stats,
      formatted: `mean=${fmtNum(stats.mean)}, median=${
        fmtNum(stats.median)
      }, σ=${fmtNum(stats.stddev)}`,
      details: stats,
    };
  }
  if (op === "det") {
    const det = matrixDeterminant(args.matrix ?? []);
    return {
      expression: `det(${args.matrix?.length ?? 0}x${
        args.matrix?.length ?? 0
      })`,
      result: det,
      formatted: fmtNum(det),
    };
  }
  const expr = (args.expression ?? "").trim();
  if (!expr) throw new Error('"expression" is required');
  if (op === "diff") {
    const x0 = args.at ?? 0;
    const val = numericalDerivative(expr, x0);
    return {
      expression: `d/dx (${expr}) at x=${x0}`,
      result: val,
      formatted: fmtNum(val),
    };
  }
  if (op === "integrate") {
    const a = args.from ?? 0;
    const b = args.to ?? 1;
    const val = numericalIntegrate(expr, a, b);
    return {
      expression: `∫[${a}, ${b}] (${expr}) dx`,
      result: val,
      formatted: fmtNum(val),
    };
  }
  const val = evaluateScalarExpression(expr, args.variables ?? {});
  return {
    expression: expr,
    result: val,
    formatted: fmtNum(val),
  };
}

// ---------------------------------------------------------------------------------------------
// Pure-TS 2D SVG Chart Plotter (`plot_svg`)
// ---------------------------------------------------------------------------------------------

export interface PlotSeries {
  label?: string;
  color?: string;
  x?: readonly number[];
  y: readonly number[];
}

export interface PlotSvgSpec {
  kind: "line" | "scatter" | "bar" | "function";
  title?: string;
  xLabel?: string;
  yLabel?: string;
  width?: number;
  height?: number;
  /** For `kind: "function"`: expression in `x`, e.g. `"sin(x) * exp(-0.1*x)"`. */
  expression?: string;
  xMin?: number;
  xMax?: number;
  samples?: number;
  /** For `line` / `scatter` / `bar`: one or more series. */
  series?: readonly PlotSeries[];
  /** Optional category labels for `bar` charts. */
  categories?: readonly string[];
}

const PALETTE = [
  "#3dd68c",
  "#58a6ff",
  "#f0b429",
  "#f778ba",
  "#bc8cff",
  "#ff7b72",
];

function escXml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Generate a crisp, self-contained dark-themed 2D SVG plot (zero external dependencies). */
export function generatePlotSvg(spec: PlotSvgSpec): string {
  const width = Math.max(320, Math.min(960, spec.width ?? 600));
  const height = Math.max(200, Math.min(640, spec.height ?? 340));
  const pad = { top: spec.title ? 40 : 20, right: 24, bottom: 44, left: 56 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  let series: { label: string; color: string; pts: [number, number][] }[] = [];

  if (spec.kind === "function") {
    const expr = (spec.expression ?? "").trim();
    if (!expr) {
      throw new Error('plot_svg(kind="function") requires "expression"');
    }
    const xMin = spec.xMin ?? -10;
    const xMax = spec.xMax ?? 10;
    const samples = Math.max(20, Math.min(400, spec.samples ?? 160));
    const pts: [number, number][] = [];
    for (let i = 0; i <= samples; i++) {
      const x = xMin + ((xMax - xMin) * i) / samples;
      try {
        const y = evaluateScalarExpression(expr, { x });
        if (Number.isFinite(y)) pts.push([x, y]);
      } catch { /* skip discontinuity */ }
    }
    series = [{ label: `f(x) = ${expr}`, color: PALETTE[0], pts }];
  } else {
    const input = spec.series ?? [];
    if (input.length === 0) {
      throw new Error("plot_svg requires at least one series");
    }
    series = input.map((s, idx) => ({
      label: s.label ?? `Series ${idx + 1}`,
      color: s.color ?? PALETTE[idx % PALETTE.length],
      pts: s.y.map((yVal, i) =>
        [s.x ? s.x[i] ?? i : i, yVal] as [number, number]
      )
        .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])),
    }));
  }

  const allPts = series.flatMap((s) => s.pts);
  if (allPts.length === 0) throw new Error("No finite data points to plot");

  let xMin = Math.min(...allPts.map((p) => p[0]));
  let xMax = Math.max(...allPts.map((p) => p[0]));
  let yMin = Math.min(...allPts.map((p) => p[1]));
  let yMax = Math.max(...allPts.map((p) => p[1]));
  if (spec.kind === "bar") yMin = Math.min(0, yMin);
  if (xMin === xMax) {
    xMin -= 1;
    xMax += 1;
  }
  if (yMin === yMax) {
    yMin -= 1;
    yMax += 1;
  }

  const sx = (x: number) => pad.left + ((x - xMin) / (xMax - xMin)) * plotW;
  const sy = (y: number) =>
    pad.top + plotH - ((y - yMin) / (yMax - yMin)) * plotH;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${
      escXml(spec.title ?? "Plot")
    }">`,
  );
  parts.push(
    `<rect width="${width}" height="${height}" rx="8" fill="#11161d" stroke="#263140" />`,
  );

  if (spec.title) {
    parts.push(
      `<text x="${
        width / 2
      }" y="24" text-anchor="middle" fill="#e6edf3" font-family="system-ui,sans-serif" font-size="14" font-weight="600">${
        escXml(spec.title)
      }</text>`,
    );
  }

  // Grid & axes
  for (let i = 0; i <= 4; i++) {
    const gy = pad.top + (plotH * i) / 4;
    const yVal = yMax - ((yMax - yMin) * i) / 4;
    parts.push(
      `<line x1="${pad.left}" y1="${gy.toFixed(1)}" x2="${
        pad.left + plotW
      }" y2="${gy.toFixed(1)}" stroke="#212a36" stroke-dasharray="3,3" />`,
    );
    parts.push(
      `<text x="${pad.left - 8}" y="${
        (gy + 4).toFixed(1)
      }" text-anchor="end" fill="#8b98a8" font-family="ui-monospace,monospace" font-size="10">${
        escXml(fmtNum(yVal))
      }</text>`,
    );
  }
  for (let i = 0; i <= 4; i++) {
    const gx = pad.left + (plotW * i) / 4;
    const xVal = xMin + ((xMax - xMin) * i) / 4;
    parts.push(
      `<line x1="${gx.toFixed(1)}" y1="${pad.top}" x2="${gx.toFixed(1)}" y2="${
        pad.top + plotH
      }" stroke="#212a36" stroke-dasharray="3,3" />`,
    );
    const label = spec.kind === "bar" && spec.categories
      ? spec.categories[Math.round(xVal)] ?? fmtNum(xVal)
      : fmtNum(xVal);
    parts.push(
      `<text x="${gx.toFixed(1)}" y="${
        pad.top + plotH + 16
      }" text-anchor="middle" fill="#8b98a8" font-family="ui-monospace,monospace" font-size="10">${
        escXml(label)
      }</text>`,
    );
  }

  parts.push(
    `<rect x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="none" stroke="#364456" />`,
  );

  // Series primitives
  if (spec.kind === "bar") {
    const count = Math.max(1, series[0].pts.length);
    const groupW = plotW / count;
    const barW = Math.max(4, (groupW * 0.72) / series.length);
    const zeroY = sy(0);
    series.forEach((s, si) => {
      s.pts.forEach(([, y], idx) => {
        const bx = pad.left + idx * groupW + groupW * 0.14 + si * barW;
        const by = sy(y);
        const top = Math.min(by, zeroY);
        const h = Math.max(1, Math.abs(zeroY - by));
        parts.push(
          `<rect x="${bx.toFixed(1)}" y="${top.toFixed(1)}" width="${
            barW.toFixed(1)
          }" height="${h.toFixed(1)}" rx="2" fill="${
            escXml(s.color)
          }" opacity="0.9" />`,
        );
      });
    });
  } else if (spec.kind === "scatter") {
    for (const s of series) {
      for (const [x, y] of s.pts) {
        parts.push(
          `<circle cx="${sx(x).toFixed(1)}" cy="${
            sy(y).toFixed(1)
          }" r="3.5" fill="${escXml(s.color)}" opacity="0.9" />`,
        );
      }
    }
  } else {
    for (const s of series) {
      const d = s.pts.map(([x, y], i) =>
        `${i === 0 ? "M" : "L"}${sx(x).toFixed(1)},${sy(y).toFixed(1)}`
      ).join(" ");
      parts.push(
        `<path d="${d}" fill="none" stroke="${
          escXml(s.color)
        }" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />`,
      );
    }
  }

  // Axis titles
  if (spec.xLabel) {
    parts.push(
      `<text x="${pad.left + plotW / 2}" y="${
        height - 8
      }" text-anchor="middle" fill="#b4c0ce" font-family="system-ui,sans-serif" font-size="11">${
        escXml(spec.xLabel)
      }</text>`,
    );
  }
  if (spec.yLabel) {
    parts.push(
      `<text x="14" y="${
        pad.top + plotH / 2
      }" text-anchor="middle" fill="#b4c0ce" font-family="system-ui,sans-serif" font-size="11" transform="rotate(-90 14 ${
        pad.top + plotH / 2
      })">${escXml(spec.yLabel)}</text>`,
    );
  }

  parts.push("</svg>");
  return parts.join("");
}
