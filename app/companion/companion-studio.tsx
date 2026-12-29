"use client";

// Companion Studio: create, rebrand, preview, save locally (in the machine's user looks folder,
// never touching the app bundle), and export/import shareable `.quttylook` ZIP packages.

import { useEffect, useMemo, useRef, useState } from "denext";
import type { FaceMood } from "../../lib/companion/face-machine.ts";
import {
  isBuiltinLookId,
  isLookId,
  LOOK_DEFAULT_SIZE,
  LOOK_IMAGE_TYPES,
  LOOK_LIMITS,
  type LookFilePayload,
  type LookListing,
  type LooksBackend,
} from "../../lib/companion/looks.ts";
import {
  defaultAppearanceForLook,
  getHumanArchetype,
  type HumanAppearance,
  isHumanLookId,
  renderHumanSvgString,
} from "../../lib/companion/human-faces.ts";
import { HumanAppearanceEditor } from "./human-appearance-editor.tsx";
import { HumanFace } from "./human-face.tsx";
import {
  buildStudioLookFiles,
  type CompanionStudioPalette,
  type CompanionStudioRecipe,
  defaultStudioRecipe,
  renderStudioMoodSvg,
  sanitizeStudioRecipe,
  slugifyLookId,
  STUDIO_ACCESSORIES,
  STUDIO_GENERATED_MOODS,
  STUDIO_PRESETS,
  STUDIO_SILHOUETTES,
  type StudioAccessory,
  type StudioAssetOverride,
  type StudioMoodName,
  type StudioSilhouette,
} from "../../lib/companion/studio-generator.ts";
import {
  base64ToBytes,
  bytesToBase64,
  LOOK_PACK_EXT,
  packLookZip,
} from "../../lib/companion/studio-zip.ts";
import { reloadLooks, useLooksVersion } from "./use-companion-look.ts";
import { useHtmlOverlay } from "../use-html-overlay.ts";

export interface CompanionStudioProps {
  looks: LooksBackend | undefined;
  activeLookId: string;
  initialEditId?: string | null;
  initialHumanAppearance?: HumanAppearance;
  onApplyAppearance?(appearance: HumanAppearance): void;
  onActivate(lookId: string): void;
  onClose(): void;
}

type StudioTab = "human" | "rebrand" | "moods" | "library" | "share";

const HUMAN_LOOK_MOOD_MAP: Readonly<Record<string, string>> = {
  idle: "neutral",
  happy: "excited",
  blink: "sleepy",
  listening: "neutral",
  speaking: "excited",
  "speak-0": "neutral",
  "speak-1": "attention",
  "speak-2": "surprised",
  "speak-3": "excited",
};

const STUDIO_FACE_MOODS = new Set<FaceMood>([
  "neutral",
  "thinking",
  "attention",
  "success",
  "confused",
  "mad",
  "sad",
  "excited",
  "sleepy",
  "love",
  "surprised",
  "shocked",
  "wow",
  "blush",
]);

function studioMoodToFaceMood(mood: StudioMoodName): FaceMood {
  if (mood === "happy") return "excited";
  if (mood === "blink" || mood === "sleeping") return "sleepy";
  if (STUDIO_FACE_MOODS.has(mood as FaceMood)) return mood as FaceMood;
  return "neutral";
}

function buildHumanLookFiles(
  appearance: HumanAppearance,
  meta: { id: string; name: string; author: string; description: string },
): Map<string, Uint8Array> {
  const enc = new TextEncoder();
  const files = new Map<string, Uint8Array>();
  const manifest = {
    id: meta.id,
    name: meta.name.trim() || "Custom Human",
    author: meta.author.trim(),
    version: "1.0",
    description: meta.description.trim() || "Custom human companion face",
    size: { w: LOOK_DEFAULT_SIZE.w, h: LOOK_DEFAULT_SIZE.h },
  };
  files.set("look.json", enc.encode(JSON.stringify(manifest, null, 2)));
  files.set("human.json", enc.encode(JSON.stringify(appearance, null, 2)));
  for (const mood of STUDIO_GENERATED_MOODS) {
    const mapped = HUMAN_LOOK_MOOD_MAP[mood] ?? mood;
    const svg = renderHumanSvgString(appearance, mapped);
    files.set(`${mood}.svg`, enc.encode(svg));
  }
  return files;
}

const PREVIEW_MOODS: readonly StudioMoodName[] = [
  "idle",
  "happy",
  "thinking",
  "excited",
  "love",
  "blush",
  "surprised",
  "confused",
  "sad",
  "mad",
  "sleepy",
  "hot",
  "blink",
  "listening",
  "speaking",
];

const PALETTE_FIELDS: readonly {
  readonly key: keyof CompanionStudioPalette;
  readonly label: string;
}[] = [
  { key: "primary", label: "Head / Primary" },
  { key: "highlight", label: "Highlight" },
  { key: "shadow", label: "Shadow / Rim" },
  { key: "accent", label: "Ears / Accent" },
  { key: "muzzle", label: "Muzzle / Visor" },
  { key: "eyeWhite", label: "Eye Sclera" },
  { key: "pupil", label: "Pupils" },
  { key: "stroke", label: "Lines / Mouth" },
  { key: "cheek", label: "Cheek Blush" },
  { key: "glassTint", label: "Card / Bubble Accent" },
];

function svgDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  return `data:image/svg+xml;base64,${bytesToBase64(bytes)}`;
}

function triggerBinaryDownload(
  filename: string,
  bytes: Uint8Array,
  mime = "application/zip",
): void {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function CompanionStudio(props: CompanionStudioProps) {
  useHtmlOverlay();
  const { looks, onActivate, onClose } = props;
  const startsHuman = Boolean(props.initialHumanAppearance) ||
    (typeof props.initialEditId === "string" &&
      isHumanLookId(props.initialEditId));
  const [tab, setTab] = useState<StudioTab>(startsHuman ? "human" : "rebrand");
  const [humanAppearance, setHumanAppearance] = useState<HumanAppearance>(() =>
    props.initialHumanAppearance ??
      defaultAppearanceForLook(
        props.initialEditId && isHumanLookId(props.initialEditId)
          ? props.initialEditId
          : isHumanLookId(props.activeLookId)
          ? props.activeLookId
          : "human-01",
      )
  );
  const [humanName, setHumanName] = useState(() => {
    const archId = props.initialHumanAppearance?.archetypeId ??
      (props.initialEditId && isHumanLookId(props.initialEditId)
        ? props.initialEditId
        : undefined);
    const arch = archId ? getHumanArchetype(archId) : undefined;
    return arch ? `${arch.name} Custom` : "My Human Companion";
  });
  const [humanId, setHumanId] = useState(() => slugifyLookId(humanName));
  const [humanIdEdited, setHumanIdEdited] = useState(false);
  const [recipe, setRecipe] = useState<CompanionStudioRecipe>(() =>
    defaultStudioRecipe()
  );
  const [idEdited, setIdEdited] = useState(false);
  const [overrides, setOverrides] = useState<
    Record<string, StudioAssetOverride>
  >({});
  const [previewMood, setPreviewMood] = useState<StudioMoodName>("idle");
  const [talking, setTalking] = useState(false);
  const [talkFrame, setTalkFrame] = useState(0);
  const [listing, setListing] = useState<LookListing | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<
    { kind: "ok" | "err"; text: string } | null
  >(
    null,
  );
  const [dropActive, setDropActive] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);
  const version = useLooksVersion();

  useEffect(() => {
    if (!looks) return;
    let live = true;
    looks.list().then(
      (l) => live && setListing(l),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [looks, version]);

  useEffect(() => {
    if (!talking) return;
    const id = setInterval(() => setTalkFrame((f) => (f + 1) % 4), 160);
    return () => clearInterval(id);
  }, [talking]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    globalThis.addEventListener("keydown", onKey);
    return () => globalThis.removeEventListener("keydown", onKey);
  }, [onClose]);

  const loadExistingForEdit = async (id: string) => {
    if (!looks) return;
    setBusy(true);
    setNotice(null);
    try {
      const recRes = looks.readRecipe ? await looks.readRecipe(id) : null;
      if (recRes?.recipeJson) {
        const parsed = sanitizeStudioRecipe(JSON.parse(recRes.recipeJson));
        if (parsed) {
          setRecipe(parsed);
          setIdEdited(true);
          setOverrides({});
          setTab("rebrand");
          setNotice({
            kind: "ok",
            text: `Loaded "${parsed.name}" for editing.`,
          });
          return;
        }
      }
      const got = await looks.get(id);
      if ("error" in got) {
        setNotice({ kind: "err", text: got.error });
        return;
      }
      const base = defaultStudioRecipe();
      setRecipe({
        ...base,
        id: got.look.id,
        name: got.look.name,
        author: got.look.author,
        version: got.look.version || "1.0",
        description: got.look.description,
        size: got.look.size ?? base.size,
      });
      setIdEdited(true);
      setOverrides({});
      setTab("rebrand");
      setNotice({
        kind: "ok",
        text:
          `Loaded "${got.look.name}" metadata (rebrand or replace moods and Save).`,
      });
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (props.initialEditId && isHumanLookId(props.initialEditId)) {
      const arch = getHumanArchetype(props.initialEditId);
      setHumanAppearance(defaultAppearanceForLook(props.initialEditId));
      if (arch) {
        const nextName = `${arch.name} Custom`;
        setHumanName(nextName);
        setHumanId(slugifyLookId(nextName));
        setHumanIdEdited(false);
      }
      setTab("human");
      return;
    }
    if (props.initialEditId && !isBuiltinLookId(props.initialEditId)) {
      void loadExistingForEdit(props.initialEditId);
    }
  }, [props.initialEditId]);

  const effectiveMood: StudioMoodName = talking
    ? (`speak-${talkFrame}` as StudioMoodName)
    : previewMood;

  const previewSrc = useMemo(() => {
    const ov = overrides[effectiveMood];
    if (ov) {
      return `data:${LOOK_IMAGE_TYPES[ov.ext]};base64,${
        bytesToBase64(ov.bytes)
      }`;
    }
    return svgDataUrl(renderStudioMoodSvg(recipe, effectiveMood));
  }, [recipe, overrides, effectiveMood]);

  const activeId = tab === "human" ? humanId : recipe.id;
  const idError = !isLookId(activeId)
    ? "ID must use lower-case letters, digits, and dashes (min 2 chars)."
    : isBuiltinLookId(activeId)
    ? `"${activeId}" is reserved for a built-in look.`
    : "";

  const setField = <K extends keyof CompanionStudioRecipe>(
    key: K,
    value: CompanionStudioRecipe[K],
  ) => {
    setRecipe((prev) => {
      const next = { ...prev, [key]: value };
      if (key === "name" && !idEdited) {
        next.id = slugifyLookId(String(value));
      }
      return next;
    });
  };

  const setColor = (key: keyof CompanionStudioPalette, value: string) => {
    setRecipe((prev) => ({
      ...prev,
      palette: { ...prev.palette, [key]: value },
    }));
  };

  const uploadMoodOverride = async (mood: StudioMoodName, file: File) => {
    const dot = file.name.lastIndexOf(".");
    const ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : "";
    if (!["svg", "png", "webp", "gif"].includes(ext)) {
      setNotice({
        kind: "err",
        text: "Mood pictures must be SVG, PNG, WebP, or GIF.",
      });
      return;
    }
    if (file.size > LOOK_LIMITS.imageBytes) {
      setNotice({
        kind: "err",
        text: `Picture exceeds ${LOOK_LIMITS.imageBytes / 1024} KB limit.`,
      });
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    setOverrides((prev) => ({
      ...prev,
      [mood]: { ext: ext as StudioAssetOverride["ext"], bytes },
    }));
    setNotice({
      kind: "ok",
      text: `Attached custom artwork for "${mood}" (${file.name}).`,
    });
  };

  const saveLook = async (activate: boolean) => {
    if (!looks?.save) {
      setNotice({
        kind: "err",
        text: "Saving custom looks is unavailable in this backend.",
      });
      return;
    }
    if (idError) {
      setNotice({ kind: "err", text: idError });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const fileMap = tab === "human"
        ? buildHumanLookFiles(humanAppearance, {
          id: humanId,
          name: humanName,
          author: recipe.author,
          description: "Custom human companion created in Companion Studio",
        })
        : buildStudioLookFiles(recipe, overrides);
      const saveId = tab === "human" ? humanId : recipe.id;
      const payloads: LookFilePayload[] = [...fileMap.entries()].map((
        [name, bytes],
      ) => ({ name, base64: bytesToBase64(bytes) }));
      const res = await looks.save({ id: saveId, files: payloads });
      if ("error" in res) {
        setNotice({ kind: "err", text: res.error });
        return;
      }
      reloadLooks();
      if (activate) onActivate(res.look.id);
      setNotice({
        kind: "ok",
        text: activate
          ? `Saved "${res.look.name}" locally and activated it!`
          : `Saved "${res.look.name}" to your machine's local companions folder.`,
      });
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const exportCurrentPack = async () => {
    if (idError) {
      setNotice({ kind: "err", text: idError });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const fileMap = tab === "human"
        ? buildHumanLookFiles(humanAppearance, {
          id: humanId,
          name: humanName,
          author: recipe.author,
          description: "Custom human companion created in Companion Studio",
        })
        : buildStudioLookFiles(recipe, overrides);
      const zip = await packLookZip(fileMap);
      const filename = `${activeId}${LOOK_PACK_EXT}`;
      triggerBinaryDownload(filename, zip);
      setNotice({
        kind: "ok",
        text: `Exported ${filename} (${
          Math.max(1, Math.round(zip.byteLength / 1024))
        } KB) — share this file with any Qutty user!`,
      });
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const exportInstalledPack = async (id: string) => {
    if (!looks?.exportPack) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await looks.exportPack(id);
      if ("error" in res) {
        setNotice({ kind: "err", text: res.error });
        return;
      }
      const bytes = base64ToBytes(res.base64);
      triggerBinaryDownload(res.filename, bytes);
      setNotice({
        kind: "ok",
        text: `Exported ${res.filename} (${
          Math.max(1, Math.round(bytes.byteLength / 1024))
        } KB).`,
      });
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const importPackFile = async (file: File) => {
    if (!looks?.importPack) {
      setNotice({
        kind: "err",
        text: "Importing .quttylook packs is unavailable in this backend.",
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const res = await looks.importPack({ base64: bytesToBase64(bytes) });
      if ("error" in res) {
        setNotice({ kind: "err", text: res.error });
        return;
      }
      reloadLooks();
      onActivate(res.look.id);
      if (res.recipeJson) {
        try {
          const rec = sanitizeStudioRecipe(JSON.parse(res.recipeJson));
          if (rec) {
            setRecipe(rec);
            setIdEdited(true);
            setOverrides({});
          }
        } catch { /* ignore */ }
      }
      setNotice({
        kind: "ok",
        text:
          `Imported "${res.look.name}" (${res.look.id}) locally and activated it!`,
      });
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const deleteLocalLook = async (id: string) => {
    if (!looks?.remove) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await looks.remove(id);
      if (!res.ok) {
        setNotice({ kind: "err", text: res.error ?? "Could not delete look." });
        return;
      }
      reloadLooks();
      setNotice({ kind: "ok", text: `Removed local look "${id}".` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      class="cs-backdrop"
      data-testid="companion-studio"
      role="dialog"
      aria-modal="true"
      aria-label="Companion Studio"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="cs-modal">
        <header class="cs-header">
          <div>
            <span class="cs-eyebrow">
              Local Machine Look Pack · {LOOK_PACK_EXT}
            </span>
            <h2 class="cs-title">Companion Studio</h2>
            <p class="cs-sub">
              Rebrand Qutty’s companion locally on this machine (never modifies
              the app bundle) and share looks as <code>{LOOK_PACK_EXT}</code>
              {" "}
              zip archives.
            </p>
          </div>
          <button
            type="button"
            class="btn-quiet"
            data-testid="cs-close"
            onClick={onClose}
          >
            Close
          </button>
        </header>

        <div class="cs-body">
          {/* Left column: live interactive stage */}
          <aside class="cs-stage-col">
            <div
              class="cs-stage-card"
              style={{
                borderColor: tab === "human"
                  ? (getHumanArchetype(humanAppearance.archetypeId ?? "")
                    ?.tint ?? "var(--accent)")
                  : recipe.palette.glassTint,
                boxShadow: `0 12px 36px ${
                  tab === "human"
                    ? (getHumanArchetype(humanAppearance.archetypeId ?? "")
                      ?.tint ?? "#4fa89b")
                    : recipe.palette.glassTint
                }26`,
              }}
            >
              {tab === "human"
                ? (
                  <div class="cs-stage-human">
                    <HumanFace
                      appearance={humanAppearance}
                      mood={studioMoodToFaceMood(previewMood)}
                      hot={previewMood === "hot"}
                      voice={talking ? "speaking" : undefined}
                      talkLevel={talking ? talkFrame + 1 : 0}
                      lively
                      size={130}
                      label={humanName}
                    />
                  </div>
                )
                : (
                  <img
                    class="cs-stage-img"
                    src={previewSrc}
                    alt={recipe.name}
                    style={{
                      width: `${Math.min(180, recipe.size.w * 1.4)}px`,
                      height: `${Math.min(200, recipe.size.h * 1.4)}px`,
                    }}
                  />
                )}
              <div class="cs-stage-meta">
                <strong>
                  {tab === "human"
                    ? (humanName || "Custom Human")
                    : (recipe.name || "Untitled Companion")}
                </strong>
                <span>
                  <code>{activeId}</code> · {recipe.size.w}×{recipe.size.h}px
                </span>
              </div>
              <div class="cs-stage-controls">
                <button
                  type="button"
                  class={talking ? "btn-primary" : "btn-quiet"}
                  data-testid="cs-toggle-talk"
                  onClick={() => setTalking((t) => !t)}
                >
                  {talking ? "Stop Talking" : "Test Lip-Sync"}
                </button>
              </div>
            </div>

            <div class="cs-mood-strip" aria-label="Preview mood">
              {PREVIEW_MOODS.map((m) => (
                <button
                  key={m}
                  type="button"
                  class={`cs-mood-pill${
                    !talking && previewMood === m ? " is-active" : ""
                  }`}
                  onClick={() => {
                    setTalking(false);
                    setPreviewMood(m);
                  }}
                >
                  {m}
                </button>
              ))}
            </div>

            <p class="cs-local-badge">
              Saved to{" "}
              <code>
                {listing?.dir || "App Support / companions"}/{activeId}
              </code>
            </p>
          </aside>

          {/* Right column: tabs */}
          <div class="cs-editor-col">
            <nav class="cs-tabs" aria-label="Studio sections">
              {(
                [
                  ["human", "Human Face (25)"],
                  ["rebrand", "Rebrand"],
                  ["moods", `Moods (${Object.keys(overrides).length} custom)`],
                  ["library", `Local Looks (${listing?.looks.length ?? 0})`],
                  ["share", `Import / Export (${LOOK_PACK_EXT})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  class={`cs-tab${tab === id ? " is-active" : ""}`}
                  data-testid={`cs-tab-${id}`}
                  onClick={() => setTab(id)}
                >
                  {label}
                </button>
              ))}
            </nav>

            <div class="cs-tab-body">
              {tab === "human" && (
                <div class="cs-pane" data-testid="cs-pane-human">
                  <div class="cs-grid-2">
                    <label class="cs-field">
                      <span>Look Name</span>
                      <input
                        type="text"
                        class="cs-input"
                        data-testid="cs-human-name"
                        maxLength={40}
                        value={humanName}
                        onInput={(e) => {
                          const v = (e.target as HTMLInputElement).value;
                          setHumanName(v);
                          if (!humanIdEdited) {
                            setHumanId(slugifyLookId(v));
                          }
                        }}
                      />
                    </label>
                    <label class="cs-field">
                      <span>Local Look ID</span>
                      <input
                        type="text"
                        class="cs-input"
                        data-testid="cs-human-id"
                        maxLength={48}
                        value={humanId}
                        onInput={(e) => {
                          setHumanIdEdited(true);
                          setHumanId((e.target as HTMLInputElement).value);
                        }}
                      />
                      {idError && <small class="cs-err">{idError}</small>}
                    </label>
                  </div>
                  {props.onApplyAppearance && (
                    <div class="cs-human-apply-row">
                      <button
                        type="button"
                        class="btn-primary"
                        data-testid="cs-human-apply"
                        onClick={() => {
                          props.onApplyAppearance?.(humanAppearance);
                          setNotice({
                            kind: "ok",
                            text: "Applied custom human appearance!",
                          });
                        }}
                      >
                        Apply Appearance Directly
                      </button>
                    </div>
                  )}
                  <HumanAppearanceEditor
                    value={humanAppearance}
                    onChange={(next) => {
                      setHumanAppearance(next);
                      const arch = next.archetypeId
                        ? getHumanArchetype(next.archetypeId)
                        : undefined;
                      if (arch && !humanIdEdited) {
                        const label = `${arch.name} Custom`;
                        setHumanName(label);
                        setHumanId(slugifyLookId(label));
                      }
                    }}
                    name={humanName}
                  />
                </div>
              )}
              {tab === "rebrand" && (
                <div class="cs-pane" data-testid="cs-pane-rebrand">
                  <div class="cs-group">
                    <span class="cs-label">Starter Presets</span>
                    <div class="cs-chip-row">
                      {STUDIO_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          class="cs-chip"
                          data-testid={`cs-preset-${preset.id}`}
                          onClick={() => {
                            setRecipe(structuredClone(preset.recipe));
                            setIdEdited(false);
                            setOverrides({});
                          }}
                        >
                          <span
                            class="cs-swatch"
                            style={{
                              background: preset.recipe.palette.primary,
                            }}
                          />
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div class="cs-grid-2">
                    <label class="cs-field">
                      <span>Companion Name</span>
                      <input
                        type="text"
                        class="cs-input"
                        data-testid="cs-name"
                        maxLength={40}
                        value={recipe.name}
                        onInput={(e) =>
                          setField(
                            "name",
                            (e.target as HTMLInputElement).value,
                          )}
                      />
                    </label>
                    <label class="cs-field">
                      <span>Local ID (folder &amp; filename)</span>
                      <input
                        type="text"
                        class="cs-input"
                        data-testid="cs-id"
                        maxLength={48}
                        value={recipe.id}
                        onInput={(e) => {
                          setIdEdited(true);
                          setField("id", (e.target as HTMLInputElement).value);
                        }}
                      />
                      {idError && <small class="cs-err">{idError}</small>}
                    </label>
                  </div>

                  <div class="cs-grid-2">
                    <label class="cs-field">
                      <span>Author (optional)</span>
                      <input
                        type="text"
                        class="cs-input"
                        maxLength={60}
                        placeholder="Your name or team"
                        value={recipe.author}
                        onInput={(e) =>
                          setField(
                            "author",
                            (e.target as HTMLInputElement).value,
                          )}
                      />
                    </label>
                    <label class="cs-field">
                      <span>Description</span>
                      <input
                        type="text"
                        class="cs-input"
                        maxLength={200}
                        value={recipe.description}
                        onInput={(e) =>
                          setField(
                            "description",
                            (e.target as HTMLInputElement).value,
                          )}
                      />
                    </label>
                  </div>

                  <div class="cs-group">
                    <span class="cs-label">Body Silhouette</span>
                    <div class="cs-chip-row">
                      {STUDIO_SILHOUETTES.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          class={`cs-chip${
                            recipe.silhouette === s.id ? " is-active" : ""
                          }`}
                          data-testid={`cs-sil-${s.id}`}
                          onClick={() =>
                            setField("silhouette", s.id as StudioSilhouette)}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div class="cs-group">
                    <span class="cs-label">Accessory</span>
                    <div class="cs-chip-row">
                      {STUDIO_ACCESSORIES.map((a) => (
                        <button
                          key={a.id}
                          type="button"
                          class={`cs-chip${
                            recipe.accessory === a.id ? " is-active" : ""
                          }`}
                          data-testid={`cs-acc-${a.id}`}
                          onClick={() =>
                            setField("accessory", a.id as StudioAccessory)}
                        >
                          {a.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div class="cs-group">
                    <span class="cs-label">Palette &amp; Brand Colors</span>
                    <div class="cs-color-grid">
                      {PALETTE_FIELDS.map((pf) => (
                        <label key={pf.key} class="cs-color-item">
                          <input
                            type="color"
                            value={recipe.palette[pf.key]}
                            onInput={(e) =>
                              setColor(
                                pf.key,
                                (e.target as HTMLInputElement).value,
                              )}
                          />
                          <span>{pf.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {tab === "moods" && (
                <div class="cs-pane" data-testid="cs-pane-moods">
                  <p class="cs-hint">
                    Every mood &amp; lip-sync frame is generated automatically
                    from your Rebrand settings. Upload a custom SVG, PNG, WebP,
                    or GIF to override any specific mood.
                  </p>
                  <div class="cs-mood-grid">
                    {STUDIO_GENERATED_MOODS.map((m) => {
                      const custom = overrides[m];
                      const src = custom
                        ? `data:${LOOK_IMAGE_TYPES[custom.ext]};base64,${
                          bytesToBase64(custom.bytes)
                        }`
                        : svgDataUrl(renderStudioMoodSvg(recipe, m));
                      return (
                        <div key={m} class="cs-mood-card">
                          <img src={src} alt={m} class="cs-mood-thumb" />
                          <strong>{m}</strong>
                          <div class="cs-mood-card-actions">
                            <label class="btn-quiet cs-upload-btn">
                              Upload
                              <input
                                type="file"
                                accept=".svg,.png,.webp,.gif,image/svg+xml,image/png,image/webp,image/gif"
                                hidden
                                onChange={(e) => {
                                  const f = (e.target as HTMLInputElement).files
                                    ?.[0];
                                  if (f) void uploadMoodOverride(m, f);
                                  (e.target as HTMLInputElement).value = "";
                                }}
                              />
                            </label>
                            {custom && (
                              <button
                                type="button"
                                class="btn-quiet"
                                onClick={() =>
                                  setOverrides((prev) => {
                                    const next = { ...prev };
                                    delete next[m];
                                    return next;
                                  })}
                              >
                                Reset
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {tab === "library" && (
                <div class="cs-pane" data-testid="cs-pane-library">
                  <p class="cs-hint">
                    Custom looks installed locally on this machine (
                    <code>{listing?.dir || "companions/"}</code>). Built-in
                    looks remain untouched in the app.
                  </p>
                  {!listing || listing.looks.length === 0
                    ? (
                      <div class="cs-empty">
                        No local companion looks saved yet. Customize one in the
                        {" "}
                        <strong>Rebrand</strong> tab and click{" "}
                        <strong>Save &amp; Activate</strong>, or import a{" "}
                        <code>{LOOK_PACK_EXT}</code> pack!
                      </div>
                    )
                    : (
                      <div class="cs-lib-list">
                        {listing.looks.map((lk) => (
                          <div key={lk.id} class="cs-lib-row">
                            <img
                              src={lk.thumbnail}
                              alt={lk.name}
                              class="cs-lib-thumb"
                            />
                            <div class="cs-lib-info">
                              <strong>
                                {lk.name}
                                {props.activeLookId === lk.id && (
                                  <span class="cs-active-pill">Active</span>
                                )}
                              </strong>
                              <span>
                                <code>{lk.id}</code>
                                {lk.author ? ` · by ${lk.author}` : ""}
                                {lk.description ? ` · ${lk.description}` : ""}
                              </span>
                            </div>
                            <div class="cs-lib-actions">
                              <button
                                type="button"
                                class="btn-quiet"
                                disabled={busy}
                                onClick={() =>
                                  onActivate(lk.id)}
                              >
                                Apply
                              </button>
                              <button
                                type="button"
                                class="btn-quiet"
                                disabled={busy}
                                onClick={() =>
                                  void loadExistingForEdit(lk.id)}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                class="btn-quiet"
                                disabled={busy || !looks?.exportPack}
                                onClick={() => void exportInstalledPack(lk.id)}
                              >
                                Export {LOOK_PACK_EXT}
                              </button>
                              <button
                                type="button"
                                class="btn-quiet"
                                disabled={busy || !looks?.remove}
                                onClick={() => void deleteLocalLook(lk.id)}
                              >
                                Delete
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                </div>
              )}

              {tab === "share" && (
                <div class="cs-pane" data-testid="cs-pane-share">
                  <div
                    class={`cs-dropzone${dropActive ? " is-over" : ""}`}
                    onDragOver={(e: { preventDefault(): void }) => {
                      e.preventDefault();
                      setDropActive(true);
                    }}
                    onDragLeave={() =>
                      setDropActive(false)}
                    onDrop={(e: {
                      preventDefault(): void;
                      dataTransfer?: DataTransfer | null;
                    }) => {
                      e.preventDefault();
                      setDropActive(false);
                      const file = e.dataTransfer?.files?.[0];
                      if (file) {
                        void importPackFile(file);
                      }
                    }}
                  >
                    <strong>Import a {LOOK_PACK_EXT} Companion Pack</strong>
                    <p>
                      Drag and drop a <code>{LOOK_PACK_EXT}</code> (or{" "}
                      <code>.zip</code>) file here to install it locally on this
                      machine. Every archive is verified for safe paths, image
                      headers, and scoped CSS before installation.
                    </p>
                    <input
                      ref={importInputRef}
                      type="file"
                      accept=".quttylook,.zip,application/zip"
                      hidden
                      onChange={(e) => {
                        const f = (e.target as HTMLInputElement).files?.[0];
                        if (f) {
                          void importPackFile(f);
                        }
                        (e.target as HTMLInputElement).value = "";
                      }}
                    />
                    <button
                      type="button"
                      class="btn-primary"
                      data-testid="cs-import-pack"
                      disabled={busy || !looks?.importPack}
                      onClick={() =>
                        importInputRef.current?.click()}
                    >
                      Choose {LOOK_PACK_EXT} File…
                    </button>
                  </div>

                  <div class="cs-export-box">
                    <div>
                      <strong>Export Current Studio Look</strong>
                      <p class="cs-hint">
                        Packages{" "}
                        <code>look.json</code>, all moods &amp; lip-sync frames,
                        {" "}
                        <code>look.css</code>, and <code>studio.json</code> into
                        {" "}
                        <code>{recipe.id}{LOOK_PACK_EXT}</code>.
                      </p>
                    </div>
                    <button
                      type="button"
                      class="btn-quiet"
                      data-testid="cs-export-pack"
                      disabled={busy || Boolean(idError)}
                      onClick={() => void exportCurrentPack()}
                    >
                      Export {recipe.id}
                      {LOOK_PACK_EXT}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <footer class="cs-footer">
          <div class="cs-footer-msg">
            {notice && (
              <span
                class={notice.kind === "err" ? "cs-err" : "cs-ok"}
                data-testid="cs-notice"
              >
                {notice.text}
              </span>
            )}
          </div>
          <div class="cs-footer-actions">
            <button
              type="button"
              class="btn-quiet"
              disabled={busy || Boolean(idError)}
              onClick={() => void exportCurrentPack()}
            >
              Export {LOOK_PACK_EXT}
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="cs-save-only"
              disabled={busy || Boolean(idError) || !looks?.save}
              onClick={() => void saveLook(false)}
            >
              Save Locally
            </button>
            <button
              type="button"
              class="btn-primary"
              data-testid="cs-save-activate"
              disabled={busy || Boolean(idError) || !looks?.save}
              onClick={() => void saveLook(true)}
            >
              Save &amp; Activate
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
