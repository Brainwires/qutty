// Unit tests for lib/web/annotate.ts: crop geometry, undo/redo history stack, shape bounds &
// serialization, filename/dataURL helpers, and canvas renderer behavior.

import { assert, assertEquals } from "@std/assert";
import {
  type AnnotatableImage,
  ANNOTATION_COLORS,
  type AnnotationShape,
  clampCropRect,
  clearAnnotations,
  createAnnotationHistory,
  dataUrlToBase64,
  normalizeRect,
  parseAnnotations,
  pushAnnotation,
  redoAnnotation,
  renderAnnotationsToCanvas,
  serializeAnnotations,
  shapeBounds,
  suggestedScreenshotFilename,
  undoAnnotation,
} from "../lib/web/annotate.ts";

Deno.test("annotate: normalizeRect handles drags in all directions and non-finite inputs", () => {
  assertEquals(normalizeRect(10, 20, 60, 90), {
    x: 10,
    y: 20,
    width: 50,
    height: 70,
  });
  // Dragging right-to-left and bottom-to-top.
  assertEquals(normalizeRect(120, 85, 20, 15), {
    x: 20,
    y: 15,
    width: 100,
    height: 70,
  });
  // Zero-size and negative coordinates.
  assertEquals(normalizeRect(-15, -5, -15, -5), {
    x: -15,
    y: -5,
    width: 0,
    height: 0,
  });
  // Non-finite values sanitize safely to 0.
  assertEquals(normalizeRect(Number.NaN, 10, 40, Number.POSITIVE_INFINITY), {
    x: 0,
    y: 0,
    width: 40,
    height: 10,
  });
});

Deno.test("annotate: clampCropRect clamps overlapping, out-of-bounds, and degenerate rects", () => {
  // Already inside bounds.
  assertEquals(
    clampCropRect({ x: 10, y: 20, width: 100, height: 80 }, 400, 300),
    { x: 10, y: 20, width: 100, height: 80 },
  );
  // Overflows top-left and bottom-right.
  assertEquals(
    clampCropRect({ x: -25, y: 50, width: 100, height: 400 }, 200, 150),
    { x: 0, y: 50, width: 75, height: 100 },
  );
  // Completely outside right edge collapses to 0 width at the boundary.
  assertEquals(
    clampCropRect({ x: 500, y: 20, width: 80, height: 40 }, 200, 150),
    { x: 200, y: 20, width: 0, height: 40 },
  );
  // Degenerate image size or negative dimensions clamp cleanly to 0.
  assertEquals(
    clampCropRect({ x: 10, y: 10, width: -20, height: 30 }, 100, 100),
    { x: 10, y: 10, width: 0, height: 30 },
  );
  assertEquals(
    clampCropRect({ x: 10, y: 10, width: 50, height: 50 }, 0, -10),
    { x: 0, y: 0, width: 0, height: 0 },
  );
});

Deno.test("annotate: undo/redo history stack supports push, undo, redo, branch reset, and undoable clear", () => {
  const s1: AnnotationShape = {
    kind: "arrow",
    id: "a1",
    x1: 10,
    y1: 10,
    x2: 90,
    y2: 50,
    color: ANNOTATION_COLORS[0],
    strokeWidth: 4,
  };
  const s2: AnnotationShape = {
    kind: "rect",
    id: "r1",
    x: 20,
    y: 30,
    width: 60,
    height: 40,
    color: ANNOTATION_COLORS[1],
    strokeWidth: 3,
  };
  const s3: AnnotationShape = {
    kind: "redact",
    id: "x1",
    x: 5,
    y: 5,
    width: 120,
    height: 24,
    mode: "pixelate",
  };

  const h0 = createAnnotationHistory();
  assertEquals(h0.present, []);
  // Undo / redo / clear on empty history are no-ops returning same reference.
  assertEquals(undoAnnotation(h0), h0);
  assertEquals(redoAnnotation(h0), h0);
  assertEquals(clearAnnotations(h0), h0);

  const h1 = pushAnnotation(h0, s1);
  const h2 = pushAnnotation(h1, s2);
  assertEquals(h2.present, [s1, s2]);
  assertEquals(h2.past.length, 2);
  assertEquals(h2.future.length, 0);

  // Undo one step.
  const u1 = undoAnnotation(h2);
  assertEquals(u1.present, [s1]);
  assertEquals(u1.past.length, 1);
  assertEquals(u1.future.length, 1);

  // Redo restores s2.
  const r1 = redoAnnotation(u1);
  assertEquals(r1.present, [s1, s2]);
  assertEquals(r1.future.length, 0);

  // Pushing after undo discards redo future.
  const branched = pushAnnotation(u1, s3);
  assertEquals(branched.present, [s1, s3]);
  assertEquals(branched.future.length, 0);

  // Clear empties present and is itself undoable.
  const cleared = clearAnnotations(branched);
  assertEquals(cleared.present, []);
  assertEquals(undoAnnotation(cleared).present, [s1, s3]);
});

Deno.test("annotate: shapeBounds computes bounding boxes for all shape kinds", () => {
  assertEquals(
    shapeBounds({
      kind: "arrow",
      id: "a",
      x1: 100,
      y1: 80,
      x2: 20,
      y2: 30,
      color: "#ef4444",
      strokeWidth: 4,
    }),
    { x: 20, y: 30, width: 80, height: 50 },
  );
  assertEquals(
    shapeBounds({
      kind: "rect",
      id: "r",
      x: 15,
      y: 25,
      width: 45,
      height: 35,
      color: "#3b82f6",
      strokeWidth: 3,
    }),
    { x: 15, y: 25, width: 45, height: 35 },
  );
  assertEquals(
    shapeBounds({
      kind: "redact",
      id: "d",
      x: 50,
      y: 60,
      width: 110,
      height: 22,
      mode: "solid",
    }),
    { x: 50, y: 60, width: 110, height: 22 },
  );
  const textBox = shapeBounds({
    kind: "text",
    id: "t",
    x: 40,
    y: 70,
    text: "Line 1\nLonger line two",
    color: "#ffffff",
    fontSize: 20,
  });
  assertEquals(textBox.x, 40);
  assertEquals(textBox.y, 70);
  assert(textBox.width > 100);
  assertEquals(textBox.height, 50);
});

Deno.test("annotate: serializeAnnotations & parseAnnotations round-trip cleanly and drop corrupt entries", () => {
  const shapes: AnnotationShape[] = [
    {
      kind: "arrow",
      id: "a1",
      x1: 1,
      y1: 2,
      x2: 30,
      y2: 40,
      color: "#ef4444",
      strokeWidth: 4,
    },
    {
      kind: "rect",
      id: "r1",
      x: 10,
      y: 12,
      width: 80,
      height: 45,
      color: "#22c55e",
      strokeWidth: 3,
    },
    {
      kind: "text",
      id: "t1",
      x: 15,
      y: 25,
      text: "Check header",
      color: "#ffffff",
      fontSize: 18,
    },
    {
      kind: "redact",
      id: "x1",
      x: 5,
      y: 6,
      width: 90,
      height: 20,
      mode: "pixelate",
    },
  ];
  const crop = { x: 10, y: 15, width: 320, height: 200 };
  const raw = serializeAnnotations(shapes, crop);
  const parsed = parseAnnotations(raw);
  assertEquals(parsed, { shapes, crop });

  // Drops invalid shapes while preserving valid ones.
  const mixed = parseAnnotations(JSON.stringify({
    version: 1,
    shapes: [
      shapes[0],
      { kind: "unknown", id: "bad" },
      {
        kind: "redact",
        id: "bad-mode",
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        mode: "blur",
      },
      {
        kind: "rect",
        id: "",
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        color: "#fff",
        strokeWidth: 2,
      },
      shapes[3],
    ],
    crop: { x: "bad" },
  }));
  assertEquals(mixed, { shapes: [shapes[0], shapes[3]], crop: null });

  // Invalid JSON never throws.
  assertEquals(parseAnnotations("{not valid json"), { shapes: [], crop: null });
});

Deno.test("annotate: filename and dataUrlToBase64 helpers", () => {
  assertEquals(
    suggestedScreenshotFilename(1700000000123),
    "qutty-screenshot-1700000000123.png",
  );
  assertEquals(
    dataUrlToBase64("data:image/png;base64,iVBORw0KGgo="),
    "iVBORw0KGgo=",
  );
  assertEquals(dataUrlToBase64("rawBase64Only"), "rawBase64Only");
});

Deno.test("annotate: renderAnnotationsToCanvas renders cropped image, pixelate/solid redaction, arrow, rect, and text", () => {
  const calls: { op: string; args: unknown[] }[] = [];
  const makeCtx = (throwOnGetImageData = false) => {
    const ctx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      font: "",
      textBaseline: "alphabetic",
      save() {},
      restore() {},
      clearRect(...args: number[]) {
        calls.push({ op: "clearRect", args });
      },
      drawImage(...args: unknown[]) {
        calls.push({ op: "drawImage", args: args.slice(1) });
      },
      getImageData(x: number, y: number, w: number, h: number) {
        if (throwOnGetImageData) throw new Error("tainted");
        calls.push({ op: "getImageData", args: [x, y, w, h] });
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < data.length; i += 4) {
          data[i] = 100;
          data[i + 1] = 150;
          data[i + 2] = 200;
          data[i + 3] = 255;
        }
        return { data, width: w, height: h };
      },
      fillRect(...args: number[]) {
        calls.push({ op: "fillRect", args });
      },
      strokeRect(...args: number[]) {
        calls.push({ op: "strokeRect", args });
      },
      beginPath() {
        calls.push({ op: "beginPath", args: [] });
      },
      moveTo(...args: number[]) {
        calls.push({ op: "moveTo", args });
      },
      lineTo(...args: number[]) {
        calls.push({ op: "lineTo", args });
      },
      closePath() {
        calls.push({ op: "closePath", args: [] });
      },
      stroke() {
        calls.push({ op: "stroke", args: [] });
      },
      fill() {
        calls.push({ op: "fill", args: [] });
      },
      strokeText(text: string, x: number, y: number) {
        calls.push({ op: "strokeText", args: [text, x, y] });
      },
      fillText(text: string, x: number, y: number) {
        calls.push({ op: "fillText", args: [text, x, y] });
      },
    };
    return ctx as unknown as CanvasRenderingContext2D;
  };

  const fakeImg = { width: 400, height: 300 } as AnnotatableImage;
  const shapes: AnnotationShape[] = [
    {
      kind: "rect",
      id: "r1",
      x: 60,
      y: 70,
      width: 80,
      height: 50,
      color: "#ef4444",
      strokeWidth: 4,
    },
    {
      kind: "redact",
      id: "x1",
      x: 50,
      y: 50,
      width: 32,
      height: 16,
      mode: "pixelate",
    },
    {
      kind: "redact",
      id: "x2",
      x: 120,
      y: 60,
      width: 40,
      height: 20,
      mode: "solid",
    },
    {
      kind: "arrow",
      id: "a1",
      x1: 60,
      y1: 60,
      x2: 140,
      y2: 120,
      color: "#f59e0b",
      strokeWidth: 4,
    },
    {
      kind: "text",
      id: "t1",
      x: 70,
      y: 90,
      text: "Secret\nNote",
      color: "#ffffff",
      fontSize: 20,
    },
  ];

  // Render with crop offset (50, 50) of size 200x150.
  renderAnnotationsToCanvas(
    makeCtx(),
    fakeImg,
    shapes,
    { x: 50, y: 50, width: 200, height: 150 },
  );

  // First draws the cropped image at (0, 0).
  const drawCall = calls.find((c) => c.op === "drawImage");
  assertEquals(drawCall?.args, [50, 50, 200, 150, 0, 0, 200, 150]);

  // Redactions run before strokeRect / text callouts.
  const firstRedactIdx = calls.findIndex((c) => c.op === "getImageData");
  const strokeRectIdx = calls.findIndex((c) => c.op === "strokeRect");
  assert(firstRedactIdx > 0 && strokeRectIdx > firstRedactIdx);

  // Coordinates are translated by crop origin (-50, -50).
  assertEquals(calls[strokeRectIdx].args, [10, 20, 80, 50]);
  const fillTexts = calls.filter((c) => c.op === "fillText");
  assertEquals(fillTexts.map((c) => c.args), [
    ["Secret", 20, 40],
    ["Note", 20, 65],
  ]);

  // Tainted canvas fallback renders solid block instead of throwing.
  calls.length = 0;
  renderAnnotationsToCanvas(makeCtx(true), fakeImg, [shapes[1]], null);
  assert(calls.some((c) => c.op === "fillRect"));
});
