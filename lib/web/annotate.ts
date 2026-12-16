/**
 * Pure annotation primitives, undo/redo history, crop geometry, serialization, and HTML5 Canvas
 * renderer for the Browser Screenshot Visual Annotator (app/screenshot-annotator.tsx).
 *
 * All annotation coordinates are stored in original image pixel space so cropping and re-cropping
 * never distorts or shifts previously drawn annotations.
 *
 * Client-safe: pure functions with no Deno or Node APIs.
 *
 * @module
 */

/** Available tools in the visual screenshot annotator. */
export type AnnotationTool = "crop" | "arrow" | "rect" | "text" | "redact";

/** Redaction rendering mode for hiding sensitive content. */
export type RedactMode = "pixelate" | "solid";

/** Default swatch palette for strokes and callout text. */
export const ANNOTATION_COLORS = [
  "#ef4444",
  "#f59e0b",
  "#22c55e",
  "#3b82f6",
  "#ffffff",
] as const;

/** A directional arrow callout in image pixel coordinates. */
export interface ArrowAnnotation {
  kind: "arrow";
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  strokeWidth: number;
}

/** A stroked highlight rectangle in image pixel coordinates. */
export interface RectAnnotation {
  kind: "rect";
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  strokeWidth: number;
}

/** A text callout anchored at top-left `(x, y)` in image pixel coordinates. */
export interface TextAnnotation {
  kind: "text";
  id: string;
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

/** A redaction region hiding sensitive text/tokens via pixelation or solid fill. */
export interface RedactAnnotation {
  kind: "redact";
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  mode: RedactMode;
}

/** Discriminated union of all supported screenshot annotation shapes. */
export type AnnotationShape =
  | ArrowAnnotation
  | RectAnnotation
  | TextAnnotation
  | RedactAnnotation;

/** Axis-aligned rectangle in image pixel coordinates (`width >= 0`, `height >= 0`). */
export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Immutable undo/redo stack for annotation shapes. */
export interface AnnotationHistory {
  readonly past: readonly (readonly AnnotationShape[])[];
  readonly present: readonly AnnotationShape[];
  readonly future: readonly (readonly AnnotationShape[])[];
}

/** Source image shape accepted by {@linkcode renderAnnotationsToCanvas}. */
export type AnnotatableImage = CanvasImageSource & {
  naturalWidth?: number;
  naturalHeight?: number;
  width: number;
  height: number;
};

/** Safe finite number helper (non-finite inputs fall back to 0). */
function finite(n: number): number {
  return Number.isFinite(n) ? n : 0;
}

/**
 * Normalize two arbitrary pointer corners `(x1, y1)` and `(x2, y2)` into a rectangle with
 * non-negative `width` and `height`.
 */
export function normalizeRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): CropRect {
  const ax = finite(x1);
  const ay = finite(y1);
  const bx = finite(x2);
  const by = finite(y2);
  return {
    x: Math.min(ax, bx),
    y: Math.min(ay, by),
    width: Math.abs(bx - ax),
    height: Math.abs(by - ay),
  };
}

/**
 * Clamp `rect` to lie completely inside `[0, imgWidth] × [0, imgHeight]`, preserving the
 * overlapping sub-rectangle and guaranteeing non-negative `width` and `height`.
 */
export function clampCropRect(
  rect: CropRect,
  imgWidth: number,
  imgHeight: number,
): CropRect {
  const maxW = Math.max(0, finite(imgWidth));
  const maxH = Math.max(0, finite(imgHeight));
  const rawX = finite(rect.x);
  const rawY = finite(rect.y);
  const rawW = Math.max(0, finite(rect.width));
  const rawH = Math.max(0, finite(rect.height));

  const x1 = Math.max(0, Math.min(maxW, rawX));
  const y1 = Math.max(0, Math.min(maxH, rawY));
  const x2 = Math.max(x1, Math.min(maxW, rawX + rawW));
  const y2 = Math.max(y1, Math.min(maxH, rawY + rawH));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** Compute the axis-aligned bounding box of `shape` in image pixel coordinates. */
export function shapeBounds(shape: AnnotationShape): CropRect {
  switch (shape.kind) {
    case "arrow":
      return normalizeRect(shape.x1, shape.y1, shape.x2, shape.y2);
    case "rect":
    case "redact":
      return normalizeRect(
        shape.x,
        shape.y,
        shape.x + shape.width,
        shape.y + shape.height,
      );
    case "text": {
      const size = Math.max(8, finite(shape.fontSize));
      const lines = shape.text.split("\n");
      const maxChars = Math.max(1, ...lines.map((l) => l.length));
      return {
        x: finite(shape.x),
        y: finite(shape.y),
        width: Math.round(maxChars * size * 0.62),
        height: Math.round(lines.length * size * 1.25),
      };
    }
  }
}

/** Create a fresh annotation history stack. */
export function createAnnotationHistory(
  initial: readonly AnnotationShape[] = [],
): AnnotationHistory {
  return { past: [], present: [...initial], future: [] };
}

/** Push a new annotation shape onto `history` (clears the redo stack). */
export function pushAnnotation(
  history: AnnotationHistory,
  shape: AnnotationShape,
): AnnotationHistory {
  return {
    past: [...history.past, history.present],
    present: [...history.present, shape],
    future: [],
  };
}

/** Undo the most recent annotation change (no-op when `past` is empty). */
export function undoAnnotation(history: AnnotationHistory): AnnotationHistory {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

/** Redo the most recently undone annotation change (no-op when `future` is empty). */
export function redoAnnotation(history: AnnotationHistory): AnnotationHistory {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
  };
}

/** Clear all current annotations (undoable; no-op when already empty). */
export function clearAnnotations(
  history: AnnotationHistory,
): AnnotationHistory {
  if (history.present.length === 0) return history;
  return {
    past: [...history.past, history.present],
    present: [],
    future: [],
  };
}

/** Serialize shapes and optional crop rectangle to compact JSON. */
export function serializeAnnotations(
  shapes: readonly AnnotationShape[],
  crop?: CropRect | null,
): string {
  return JSON.stringify({
    version: 1,
    shapes,
    ...(crop ? { crop } : {}),
  });
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function parseCrop(raw: unknown): CropRect | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (
    !isFiniteNumber(r.x) || !isFiniteNumber(r.y) ||
    !isFiniteNumber(r.width) || !isFiniteNumber(r.height)
  ) {
    return null;
  }
  return normalizeRect(r.x, r.y, r.x + r.width, r.y + r.height);
}

function parseShape(raw: unknown): AnnotationShape | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.id !== "string" || !s.id) return null;
  switch (s.kind) {
    case "arrow":
      if (
        isFiniteNumber(s.x1) && isFiniteNumber(s.y1) &&
        isFiniteNumber(s.x2) && isFiniteNumber(s.y2) &&
        typeof s.color === "string" && isFiniteNumber(s.strokeWidth)
      ) {
        return {
          kind: "arrow",
          id: s.id,
          x1: s.x1,
          y1: s.y1,
          x2: s.x2,
          y2: s.y2,
          color: s.color,
          strokeWidth: Math.max(1, s.strokeWidth),
        };
      }
      return null;
    case "rect":
      if (
        isFiniteNumber(s.x) && isFiniteNumber(s.y) &&
        isFiniteNumber(s.width) && isFiniteNumber(s.height) &&
        typeof s.color === "string" && isFiniteNumber(s.strokeWidth)
      ) {
        return {
          kind: "rect",
          id: s.id,
          x: s.x,
          y: s.y,
          width: Math.max(0, s.width),
          height: Math.max(0, s.height),
          color: s.color,
          strokeWidth: Math.max(1, s.strokeWidth),
        };
      }
      return null;
    case "text":
      if (
        isFiniteNumber(s.x) && isFiniteNumber(s.y) &&
        typeof s.text === "string" && typeof s.color === "string" &&
        isFiniteNumber(s.fontSize)
      ) {
        return {
          kind: "text",
          id: s.id,
          x: s.x,
          y: s.y,
          text: s.text,
          color: s.color,
          fontSize: Math.max(8, s.fontSize),
        };
      }
      return null;
    case "redact":
      if (
        isFiniteNumber(s.x) && isFiniteNumber(s.y) &&
        isFiniteNumber(s.width) && isFiniteNumber(s.height) &&
        (s.mode === "pixelate" || s.mode === "solid")
      ) {
        return {
          kind: "redact",
          id: s.id,
          x: s.x,
          y: s.y,
          width: Math.max(0, s.width),
          height: Math.max(0, s.height),
          mode: s.mode,
        };
      }
      return null;
    default:
      return null;
  }
}

/** Parse serialized annotations JSON, dropping malformed entries safely. */
export function parseAnnotations(
  json: string,
): { shapes: AnnotationShape[]; crop: CropRect | null } {
  try {
    const parsed = JSON.parse(json) as {
      shapes?: unknown;
      crop?: unknown;
    } | null;
    if (!parsed || typeof parsed !== "object") {
      return { shapes: [], crop: null };
    }
    const shapes: AnnotationShape[] = [];
    if (Array.isArray(parsed.shapes)) {
      for (const item of parsed.shapes) {
        const valid = parseShape(item);
        if (valid) shapes.push(valid);
      }
    }
    return { shapes, crop: parseCrop(parsed.crop) };
  } catch {
    return { shapes: [], crop: null };
  }
}

/** Suggested download / attachment filename: `qutty-screenshot-<timestamp>.png`. */
export function suggestedScreenshotFilename(now = Date.now()): string {
  const ts = Math.max(0, Math.floor(finite(now)));
  return `qutty-screenshot-${ts}.png`;
}

/** Extract the raw base64 payload from a `data:image/...;base64,...` URL. */
export function dataUrlToBase64(dataUrl: string): string {
  const idx = dataUrl.indexOf(",");
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

/** Draw a pixelated or solid redaction block onto `ctx` at canvas-local coordinates. */
function drawRedact(
  ctx: CanvasRenderingContext2D,
  shape: RedactAnnotation,
  ox: number,
  oy: number,
  canvasW: number,
  canvasH: number,
): void {
  const local = clampCropRect(
    {
      x: shape.x - ox,
      y: shape.y - oy,
      width: shape.width,
      height: shape.height,
    },
    canvasW,
    canvasH,
  );
  const rx = Math.floor(local.x);
  const ry = Math.floor(local.y);
  const rw = Math.ceil(local.width);
  const rh = Math.ceil(local.height);
  if (rw <= 0 || rh <= 0) return;

  if (shape.mode === "solid") {
    ctx.save();
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(rx, ry, rw, rh);
    ctx.restore();
    return;
  }

  // Pixelate: average pixels inside coarse tiles to irreversibly mask sensitive details.
  const block = Math.max(8, Math.round(Math.min(canvasW, canvasH) / 65));
  try {
    const imgData = ctx.getImageData(rx, ry, rw, rh);
    const data = imgData.data;
    ctx.save();
    for (let by = 0; by < rh; by += block) {
      const bh = Math.min(block, rh - by);
      for (let bx = 0; bx < rw; bx += block) {
        const bw = Math.min(block, rw - bx);
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let count = 0;
        for (let py = by; py < by + bh; py++) {
          for (let px = bx; px < bx + bw; px++) {
            const i = (py * rw + px) * 4;
            r += data[i];
            g += data[i + 1];
            b += data[i + 2];
            a += data[i + 3];
            count++;
          }
        }
        if (count > 0) {
          ctx.fillStyle = `rgba(${Math.round(r / count)}, ${
            Math.round(g / count)
          }, ${Math.round(b / count)}, ${(a / count / 255).toFixed(3)})`;
          ctx.fillRect(rx + bx, ry + by, bw, bh);
        }
      }
    }
    ctx.restore();
  } catch {
    // Tainted canvas fallback: opaque solid redaction ensures secrets are never exposed.
    ctx.save();
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(rx, ry, rw, rh);
    ctx.restore();
  }
}

/** Draw a crisp shaft + filled arrowhead onto `ctx`. */
function drawArrow(
  ctx: CanvasRenderingContext2D,
  shape: ArrowAnnotation,
  ox: number,
  oy: number,
): void {
  const x1 = shape.x1 - ox;
  const y1 = shape.y1 - oy;
  const x2 = shape.x2 - ox;
  const y2 = shape.y2 - oy;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;

  const angle = Math.atan2(dy, dx);
  const headLen = Math.max(12, shape.strokeWidth * 4.2);
  const headHalf = Math.PI / 6.5;
  const shaftEnd = Math.max(0, len - headLen * 0.72);
  const sx = x1 + Math.cos(angle) * shaftEnd;
  const sy = y1 + Math.sin(angle) * shaftEnd;

  ctx.save();
  ctx.strokeStyle = shape.color;
  ctx.fillStyle = shape.color;
  ctx.lineWidth = shape.strokeWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(sx, sy);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(
    x2 - headLen * Math.cos(angle - headHalf),
    y2 - headLen * Math.sin(angle - headHalf),
  );
  ctx.lineTo(
    x2 - headLen * Math.cos(angle + headHalf),
    y2 - headLen * Math.sin(angle + headHalf),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Draw a stroked highlight rectangle onto `ctx`. */
function drawRect(
  ctx: CanvasRenderingContext2D,
  shape: RectAnnotation,
  ox: number,
  oy: number,
): void {
  const r = normalizeRect(
    shape.x - ox,
    shape.y - oy,
    shape.x + shape.width - ox,
    shape.y + shape.height - oy,
  );
  if (r.width < 1 && r.height < 1) return;
  ctx.save();
  ctx.strokeStyle = shape.color;
  ctx.lineWidth = shape.strokeWidth;
  ctx.lineJoin = "round";
  ctx.strokeRect(r.x, r.y, r.width, r.height);
  ctx.restore();
}

/** Draw a high-contrast callout text label onto `ctx`. */
function drawText(
  ctx: CanvasRenderingContext2D,
  shape: TextAnnotation,
  ox: number,
  oy: number,
): void {
  if (!shape.text.trim()) return;
  const x = shape.x - ox;
  const y = shape.y - oy;
  const size = Math.max(8, shape.fontSize);
  const lines = shape.text.split("\n");
  const lineHeight = size * 1.25;

  ctx.save();
  ctx.font =
    `600 ${size}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.textBaseline = "top";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(3, Math.round(size * 0.22));
  ctx.strokeStyle = "rgba(15, 23, 42, 0.85)";
  ctx.fillStyle = shape.color;

  for (let i = 0; i < lines.length; i++) {
    const ly = y + i * lineHeight;
    ctx.strokeText(lines[i], x, ly);
    ctx.fillText(lines[i], x, ly);
  }
  ctx.restore();
}

/**
 * Render `img` (optionally cropped to `crop`) and all `shapes` onto `ctx`.
 * Redactions are applied before callout overlays so arrows/text can annotate around redacted boxes
 * while pixelation always samples the underlying screenshot cleanly.
 */
export function renderAnnotationsToCanvas(
  ctx: CanvasRenderingContext2D,
  img: AnnotatableImage,
  shapes: readonly AnnotationShape[],
  crop?: CropRect | null,
): void {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0) return;

  const region = crop && crop.width >= 1 && crop.height >= 1
    ? clampCropRect(crop, imgW, imgH)
    : { x: 0, y: 0, width: imgW, height: imgH };
  if (region.width < 1 || region.height < 1) return;

  ctx.clearRect(0, 0, region.width, region.height);
  ctx.drawImage(
    img,
    region.x,
    region.y,
    region.width,
    region.height,
    0,
    0,
    region.width,
    region.height,
  );

  // Pass 1: redactions (so pixelation reads original screenshot pixels, never drawn strokes).
  for (const shape of shapes) {
    if (shape.kind === "redact") {
      drawRedact(ctx, shape, region.x, region.y, region.width, region.height);
    }
  }
  // Pass 2: callout shapes (rect, arrow, text).
  for (const shape of shapes) {
    if (shape.kind === "rect") drawRect(ctx, shape, region.x, region.y);
    else if (shape.kind === "arrow") drawArrow(ctx, shape, region.x, region.y);
    else if (shape.kind === "text") drawText(ctx, shape, region.x, region.y);
  }
}
