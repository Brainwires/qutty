// Visual Screenshot Annotator modal: crop a captured web tile screenshot, draw arrows, highlight
// rectangles, text callouts, and pixelate/solid redaction boxes, then copy as PNG, download as
// PNG, or attach directly to the active/most recent Coding tile.

import { useCallback, useEffect, useRef, useState } from "denext";
import {
  ANNOTATION_COLORS,
  type AnnotationShape,
  type AnnotationTool,
  clampCropRect,
  clearAnnotations,
  createAnnotationHistory,
  type CropRect,
  normalizeRect,
  pushAnnotation,
  type RedactMode,
  redoAnnotation,
  renderAnnotationsToCanvas,
  suggestedScreenshotFilename,
  undoAnnotation,
} from "../lib/web/annotate.ts";
import { Modal } from "./modal.tsx";

export interface ScreenshotAnnotatorProps {
  /** Captured screenshot image URL (object URL or data URL). */
  imageUrl: string;
  /** Source page title, used for header context and default caption hint. */
  pageTitle?: string;
  /** Source page URL, shown as quiet context in the header. */
  pageUrl?: string;
  /** Whether a Coding tile is currently open to receive attachments. */
  hasCodingTile?: boolean;
  /** Whether the active web engine supports native full-document capture (Denext 4.32.0). */
  canCaptureFullPage?: boolean;
  /** Whether the current image is a full-page capture. */
  isFullPage?: boolean;
  /** Re-capture the source web tile toggling between viewport and full-page screenshot. */
  onToggleFullPage?: (fullPage: boolean) => void;
  /** Attach the exported PNG data URL (and optional caption) to a Coding tile. */
  onSendToCodingTile(pngDataUrl: string, caption: string): boolean;
  onClose(): void;
}

interface DragState {
  startX: number;
  startY: number;
  tool: AnnotationTool;
}

interface PendingText {
  /** Image pixel coordinates where the callout will be placed. */
  x: number;
  y: number;
  /** Percentage offsets for positioning the inline input over the scaled canvas. */
  leftPct: number;
  topPct: number;
  value: string;
}

const TOOLS: readonly { id: AnnotationTool; label: string; title: string }[] = [
  { id: "crop", label: "Crop Region", title: "Drag to crop a region" },
  { id: "arrow", label: "Arrow", title: "Drag to draw a callout arrow" },
  { id: "rect", label: "Rectangle", title: "Drag to draw a highlight box" },
  { id: "text", label: "Text", title: "Click to place a text label" },
  {
    id: "redact",
    label: "Redact / Blur",
    title: "Drag to redact sensitive information",
  },
];

const COLOR_LABELS: Record<string, string> = {
  "#ef4444": "Red",
  "#f59e0b": "Amber",
  "#22c55e": "Green",
  "#3b82f6": "Blue",
  "#ffffff": "White",
};

/** Render the dimmed mask and crisp border for an active or in-progress crop rectangle. */
function drawCropOverlay(
  ctx: CanvasRenderingContext2D,
  crop: CropRect,
  imgW: number,
  imgH: number,
): void {
  const r = clampCropRect(crop, imgW, imgH);
  if (r.width < 1 || r.height < 1) return;

  ctx.save();
  ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
  // Top, bottom, left, right strips outside the crop region.
  ctx.fillRect(0, 0, imgW, r.y);
  ctx.fillRect(0, r.y + r.height, imgW, imgH - (r.y + r.height));
  ctx.fillRect(0, r.y, r.x, r.height);
  ctx.fillRect(r.x + r.width, r.y, imgW - (r.x + r.width), r.height);

  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = Math.max(2, Math.round(imgW / 500));
  ctx.setLineDash([8, 5]);
  ctx.strokeRect(r.x, r.y, r.width, r.height);
  ctx.restore();
}

/** Convert a PNG data URL into a `Blob` (for ClipboardItem). */
async function dataUrlToPngBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return await res.blob();
}

export function ScreenshotAnnotatorModal(props: ScreenshotAnnotatorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const shapeSeqRef = useRef(0);

  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [tool, setTool] = useState<AnnotationTool>("arrow");
  const [color, setColor] = useState<string>(ANNOTATION_COLORS[0]);
  const [redactMode, setRedactMode] = useState<RedactMode>("pixelate");
  const [history, setHistory] = useState(() => createAnnotationHistory());
  const [crop, setCrop] = useState<CropRect | null>(null);
  const [draftCrop, setDraftCrop] = useState<CropRect | null>(null);
  const [draftShape, setDraftShape] = useState<AnnotationShape | null>(null);
  const [pendingText, setPendingText] = useState<PendingText | null>(null);
  const [caption, setCaption] = useState("");
  const [notice, setNotice] = useState("");

  // Load the captured screenshot image whenever `imageUrl` changes.
  useEffect(() => {
    setLoadError("");
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      setImgSize({
        w: img.naturalWidth || img.width,
        h: img.naturalHeight || img.height,
      });
    };
    img.onerror = () => {
      imgRef.current = null;
      setLoadError("Could not load captured screenshot.");
    };
    img.src = props.imageUrl;
    return () => {
      img.onload = null;
      img.onerror = null;
    };
  }, [props.imageUrl]);

  // Focus the inline text box as soon as the user places a text callout.
  useEffect(() => {
    if (pendingText) textInputRef.current?.focus();
  }, [pendingText !== null]);

  // Redraw the interactive editor canvas whenever image, shapes, drafts, or crop change.
  useEffect(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || !imgSize) return;
    if (canvas.width !== imgSize.w) canvas.width = imgSize.w;
    if (canvas.height !== imgSize.h) canvas.height = imgSize.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const shapes = draftShape
      ? [...history.present, draftShape]
      : history.present;
    renderAnnotationsToCanvas(ctx, img, shapes, null);

    const activeCrop = draftCrop ?? crop;
    if (activeCrop) drawCropOverlay(ctx, activeCrop, imgSize.w, imgSize.h);
  }, [imgSize, history.present, draftShape, crop, draftCrop]);

  const strokeWidth = imgSize ? Math.max(3, Math.round(imgSize.w / 320)) : 4;
  const fontSize = imgSize ? Math.max(18, Math.round(imgSize.w / 44)) : 22;

  const commitText = useCallback(() => {
    if (!pendingText) return;
    const trimmed = pendingText.value.trim();
    if (trimmed) {
      const shape: AnnotationShape = {
        kind: "text",
        id: `s${++shapeSeqRef.current}`,
        x: pendingText.x,
        y: pendingText.y,
        text: trimmed,
        color,
        fontSize,
      };
      setHistory((h) => pushAnnotation(h, shape));
    }
    setPendingText(null);
  }, [pendingText, color, fontSize]);

  /** Export the cropped & annotated screenshot as a PNG data URL. */
  const exportPngDataUrl = useCallback((): string | null => {
    const img = imgRef.current;
    if (!img || !imgSize) return null;
    const region = crop && crop.width >= 1 && crop.height >= 1
      ? clampCropRect(crop, imgSize.w, imgSize.h)
      : { x: 0, y: 0, width: imgSize.w, height: imgSize.h };
    if (region.width < 1 || region.height < 1) return null;

    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(region.width));
    out.height = Math.max(1, Math.round(region.height));
    const ctx = out.getContext("2d");
    if (!ctx) return null;
    renderAnnotationsToCanvas(ctx, img, history.present, crop);
    return out.toDataURL("image/png");
  }, [imgSize, history.present, crop]);

  /** Map a pointer event on the scaled `<canvas>` back to image pixel coordinates. */
  const toImageCoords = (
    e: { clientX: number; clientY: number },
  ): { x: number; y: number; leftPct: number; topPct: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas || !imgSize) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const rx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const ry = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    return {
      x: (rx / rect.width) * imgSize.w,
      y: (ry / rect.height) * imgSize.h,
      leftPct: (rx / rect.width) * 100,
      topPct: (ry / rect.height) * 100,
    };
  };

  const buildDragShape = (
    drag: DragState,
    x: number,
    y: number,
    id: string,
  ): AnnotationShape | null => {
    if (drag.tool === "arrow") {
      return {
        kind: "arrow",
        id,
        x1: drag.startX,
        y1: drag.startY,
        x2: x,
        y2: y,
        color,
        strokeWidth,
      };
    }
    const r = normalizeRect(drag.startX, drag.startY, x, y);
    if (drag.tool === "rect") {
      return {
        kind: "rect",
        id,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        color,
        strokeWidth,
      };
    }
    if (drag.tool === "redact") {
      return {
        kind: "redact",
        id,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        mode: redactMode,
      };
    }
    return null;
  };

  const onCanvasPointerDown = (e: {
    button: number;
    clientX: number;
    clientY: number;
    pointerId: number;
    currentTarget: EventTarget | null;
    preventDefault(): void;
  }) => {
    if (e.button !== 0 || !imgSize) return;
    setNotice("");
    if (pendingText) commitText();
    const pt = toImageCoords(e);
    if (!pt) return;

    if (tool === "text") {
      e.preventDefault();
      setPendingText({
        x: pt.x,
        y: pt.y,
        leftPct: pt.leftPct,
        topPct: pt.topPct,
        value: "",
      });
      return;
    }

    (e.currentTarget as HTMLCanvasElement | null)?.setPointerCapture(
      e.pointerId,
    );
    dragRef.current = { startX: pt.x, startY: pt.y, tool };
  };

  const onCanvasPointerMove = (e: { clientX: number; clientY: number }) => {
    const drag = dragRef.current;
    if (!drag) return;
    const pt = toImageCoords(e);
    if (!pt) return;
    if (drag.tool === "crop") {
      setDraftCrop(normalizeRect(drag.startX, drag.startY, pt.x, pt.y));
    } else {
      setDraftShape(buildDragShape(drag, pt.x, pt.y, "draft"));
    }
  };

  const finishDrag = (e: { clientX: number; clientY: number }) => {
    const drag = dragRef.current;
    if (!drag || !imgSize) return;
    dragRef.current = null;
    const pt = toImageCoords(e);
    if (!pt) {
      setDraftCrop(null);
      setDraftShape(null);
      return;
    }
    if (drag.tool === "crop") {
      const next = clampCropRect(
        normalizeRect(drag.startX, drag.startY, pt.x, pt.y),
        imgSize.w,
        imgSize.h,
      );
      setDraftCrop(null);
      if (next.width >= 8 && next.height >= 8) {
        setCrop(next);
        setNotice(
          `Crop region: ${Math.round(next.width)} × ${
            Math.round(next.height)
          } px`,
        );
      }
      return;
    }

    setDraftShape(null);
    const dist = Math.hypot(pt.x - drag.startX, pt.y - drag.startY);
    if (dist < 4) return;
    const shape = buildDragShape(
      drag,
      pt.x,
      pt.y,
      `s${++shapeSeqRef.current}`,
    );
    if (shape) setHistory((h) => pushAnnotation(h, shape));
  };

  const handleCopyPng = async () => {
    if (pendingText) commitText();
    const dataUrl = exportPngDataUrl();
    if (!dataUrl) return;
    try {
      const clip = globalThis.navigator?.clipboard;
      const ClipItem = globalThis.ClipboardItem;
      if (!clip?.write || !ClipItem) {
        setNotice(
          "Clipboard image copy is unavailable here — use Download PNG or Send to Coding Tile.",
        );
        return;
      }
      const blob = await dataUrlToPngBlob(dataUrl);
      await clip.write([new ClipItem({ "image/png": blob })]);
      setNotice("Copied PNG to clipboard.");
    } catch {
      setNotice(
        "Clipboard refused image write — use Download PNG or Send to Coding Tile.",
      );
    }
  };

  const handleDownloadPng = () => {
    if (pendingText) commitText();
    const dataUrl = exportPngDataUrl();
    if (!dataUrl) return;
    const filename = suggestedScreenshotFilename();
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setNotice(`Downloaded ${filename}`);
  };

  const handleSendToCodingTile = () => {
    if (pendingText) commitText();
    const dataUrl = exportPngDataUrl();
    if (!dataUrl) return;
    const ok = props.onSendToCodingTile(dataUrl, caption.trim());
    if (!ok) {
      setNotice(
        "No Coding tile is open — open a Coding tile first, or use Copy / Download PNG.",
      );
    }
  };

  const handleKeyDown = (e: {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    preventDefault(): void;
    stopPropagation(): void;
  }) => {
    if (pendingText) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.stopPropagation();
      setHistory((h) => e.shiftKey ? redoAnnotation(h) : undoAnnotation(h));
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      e.stopPropagation();
      setHistory((h) => redoAnnotation(h));
    }
  };

  const activeDimensions = crop && crop.width >= 1 && crop.height >= 1
    ? `${Math.round(crop.width)} × ${Math.round(crop.height)}`
    : imgSize
    ? `${imgSize.w} × ${imgSize.h}`
    : "";

  return (
    <Modal
      label="Screenshot Annotator"
      testid="screenshot-annotator"
      class="modal-annotator"
      onClose={props.onClose}
    >
      <div class="annotator-shell" onKeyDown={handleKeyDown}>
        <div class="modal-head annotator-head">
          <div class="annotator-title-group">
            <h2>Screenshot Annotator</h2>
            {(props.pageTitle || props.pageUrl) && (
              <span
                class="annotator-source"
                title={props.pageUrl || props.pageTitle}
              >
                {props.pageTitle || props.pageUrl}
              </span>
            )}
            {activeDimensions && (
              <span class="annotator-dims" data-testid="annotator-dims">
                {activeDimensions} px
              </span>
            )}
            {props.canCaptureFullPage && props.onToggleFullPage && (
              <button
                type="button"
                class={`btn-quiet${props.isFullPage ? " is-active" : ""}`}
                data-testid="annotator-fullpage-toggle"
                onClick={() => props.onToggleFullPage!(!props.isFullPage)}
                title="Switch between viewport and full scrollable page screenshot"
              >
                {props.isFullPage ? "Viewport" : "Full Page"}
              </button>
            )}
          </div>
          <button
            type="button"
            class="btn-quiet"
            data-testid="annotator-close"
            aria-label="Close screenshot annotator"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>

        <div
          class="annotator-toolbar"
          role="toolbar"
          aria-label="Annotation tools"
        >
          <div class="annotator-group">
            {TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                class={`annotator-tool${tool === t.id ? " is-active" : ""}`}
                data-testid={`annotator-tool-${t.id}`}
                aria-pressed={tool === t.id}
                title={t.title}
                onClick={() => {
                  if (pendingText) commitText();
                  setTool(t.id);
                }}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tool === "redact" && (
            <div class="annotator-group annotator-redact-modes">
              <button
                type="button"
                class={`annotator-pill${
                  redactMode === "pixelate" ? " is-active" : ""
                }`}
                data-testid="annotator-redact-pixelate"
                aria-pressed={redactMode === "pixelate"}
                onClick={() => setRedactMode("pixelate")}
              >
                Pixelate
              </button>
              <button
                type="button"
                class={`annotator-pill${
                  redactMode === "solid" ? " is-active" : ""
                }`}
                data-testid="annotator-redact-solid"
                aria-pressed={redactMode === "solid"}
                onClick={() => setRedactMode("solid")}
              >
                Solid
              </button>
            </div>
          )}

          <div
            class="annotator-group annotator-swatches"
            role="radiogroup"
            aria-label="Annotation color"
          >
            {ANNOTATION_COLORS.map((swatch) => (
              <button
                key={swatch}
                type="button"
                class={`annotator-swatch${
                  color === swatch ? " is-active" : ""
                }`}
                data-testid={`annotator-color-${swatch.slice(1)}`}
                aria-label={COLOR_LABELS[swatch] ?? swatch}
                aria-checked={color === swatch}
                role="radio"
                title={COLOR_LABELS[swatch] ?? swatch}
                style={{ backgroundColor: swatch }}
                onClick={() => setColor(swatch)}
              />
            ))}
          </div>

          <div class="annotator-group annotator-history-btns">
            <button
              type="button"
              class="annotator-tool"
              data-testid="annotator-undo"
              disabled={history.past.length === 0}
              title="Undo (⌘Z)"
              onClick={() => setHistory((h) => undoAnnotation(h))}
            >
              Undo
            </button>
            <button
              type="button"
              class="annotator-tool"
              data-testid="annotator-redo"
              disabled={history.future.length === 0}
              title="Redo (⌘⇧Z)"
              onClick={() => setHistory((h) => redoAnnotation(h))}
            >
              Redo
            </button>
            <button
              type="button"
              class="annotator-tool"
              data-testid="annotator-clear"
              disabled={history.present.length === 0 && !crop}
              title="Clear all annotations and crop"
              onClick={() => {
                setHistory((h) => clearAnnotations(h));
                setCrop(null);
                setDraftCrop(null);
                setPendingText(null);
                setNotice("Cleared annotations.");
              }}
            >
              Clear
            </button>
            {crop && (
              <button
                type="button"
                class="annotator-pill"
                data-testid="annotator-reset-crop"
                onClick={() => {
                  setCrop(null);
                  setNotice("Crop reset to full screenshot.");
                }}
              >
                Reset Crop
              </button>
            )}
          </div>
        </div>

        <div class="annotator-stage" data-testid="annotator-stage">
          {loadError
            ? <p class="annotator-error">{loadError}</p>
            : (
              <div class="annotator-canvas-wrap">
                <canvas
                  ref={canvasRef}
                  class={`annotator-canvas tool-${tool}`}
                  data-testid="annotator-canvas"
                  onPointerDown={onCanvasPointerDown}
                  onPointerMove={onCanvasPointerMove}
                  onPointerUp={finishDrag}
                  onPointerCancel={() => {
                    dragRef.current = null;
                    setDraftCrop(null);
                    setDraftShape(null);
                  }}
                />
                {pendingText && (
                  <input
                    ref={textInputRef}
                    type="text"
                    class="annotator-text-input"
                    data-testid="annotator-text-input"
                    placeholder="Type label, Enter…"
                    value={pendingText.value}
                    style={{
                      left: `${pendingText.leftPct}%`,
                      top: `${pendingText.topPct}%`,
                      color,
                    }}
                    onInput={(e) =>
                      setPendingText((cur) =>
                        cur
                          ? {
                            ...cur,
                            value: (e.target as HTMLInputElement).value,
                          }
                          : null
                      )}
                    onBlur={commitText}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        commitText();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setPendingText(null);
                      }
                    }}
                  />
                )}
              </div>
            )}
        </div>

        <div class="annotator-footer">
          <div class="annotator-caption-wrap">
            <input
              type="text"
              class="annotator-caption"
              data-testid="annotator-caption"
              placeholder="Optional note for Coding tile (e.g. Fix spacing here)…"
              value={caption}
              onInput={(e) => setCaption((e.target as HTMLInputElement).value)}
            />
            {notice && (
              <span class="annotator-notice" data-testid="annotator-notice">
                {notice}
              </span>
            )}
          </div>
          <div class="annotator-actions">
            <button
              type="button"
              class="btn-quiet"
              data-testid="annotator-copy"
              disabled={!imgSize}
              onClick={() => void handleCopyPng()}
            >
              Copy PNG
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="annotator-download"
              disabled={!imgSize}
              onClick={handleDownloadPng}
            >
              Download PNG
            </button>
            <button
              type="button"
              class="btn-primary"
              data-testid="annotator-send-coding"
              disabled={!imgSize}
              title={props.hasCodingTile === false
                ? "Open a Coding tile first to attach this screenshot"
                : "Attach annotated PNG to the active Coding tile"}
              onClick={handleSendToCodingTile}
            >
              Send to Coding Tile
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
