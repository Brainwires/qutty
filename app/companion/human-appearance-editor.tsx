"use client";

// Visual human companion appearance editor: live animated HumanFace preview (with mood tester and
// lip-sync talk test), 25-archetype visual picker grid, and parametric trait & color controls.

import { useEffect, useState } from "denext";
import type { FaceMood } from "../../lib/companion/face-machine.ts";
import { TALK_STEP_MS, talkStep } from "../../lib/companion/lip-sync.ts";
import {
  COLLAR_COLORS,
  type ColorSwatch,
  defaultAppearanceForLook,
  EYE_COLORS,
  getHumanArchetype,
  GLASSES_COLORS,
  HAIR_COLORS,
  HAT_COLORS,
  HUMAN_ARCHETYPES,
  HUMAN_EARRINGS,
  HUMAN_EYE_SHAPES,
  HUMAN_FACIAL_HAIR,
  HUMAN_GLASSES,
  HUMAN_HAIR_STYLES,
  HUMAN_HATS,
  HUMAN_HEAD_SHAPES,
  HUMAN_NOSE_SHAPES,
  type HumanAppearance,
  mergeHumanAppearance,
  randomHumanAppearance,
  SKIN_COLORS,
} from "../../lib/companion/human-faces.ts";
import { HumanFace } from "./human-face.tsx";

export interface HumanAppearanceEditorProps {
  readonly value: HumanAppearance;
  readonly onChange: (next: HumanAppearance) => void;
  readonly compact?: boolean;
  readonly name?: string;
}

const PREVIEW_MOODS: readonly {
  readonly id: FaceMood;
  readonly label: string;
}[] = [
  { id: "neutral", label: "Neutral" },
  { id: "excited", label: "Excited" },
  { id: "thinking", label: "Thinking" },
  { id: "love", label: "Love" },
  { id: "surprised", label: "Surprised" },
];

const SPECIAL_LABELS: Readonly<Record<string, string>> = {
  "cat-eye": "Cat-Eye",
  "thick-rim": "Thick Rim",
  "baseball-cap": "Baseball Cap",
  "short-crop": "Short Crop",
  "side-part": "Side Part",
  "curly-short": "Curly Short",
  "long-straight": "Long Straight",
  "long-wavy": "Long Wavy",
  "top-bun": "Top Bun",
  "short-beard": "Short Beard",
  "full-beard": "Full Beard",
};

function formatOptionLabel(id: string): string {
  if (Object.hasOwn(SPECIAL_LABELS, id)) return SPECIAL_LABELS[id];
  return id.replace(
    /(^|-)([a-z])/g,
    (_, sep: string, ch: string) => `${sep ? " " : ""}${ch.toUpperCase()}`,
  );
}

interface TraitChipsProps<T extends string> {
  readonly label: string;
  readonly testId: string;
  readonly options: readonly T[];
  readonly value: T;
  readonly onSelect: (next: T) => void;
}

function TraitChips<T extends string>(
  { label, testId, options, value, onSelect }: TraitChipsProps<T>,
) {
  return (
    <div class="cs-group" data-testid={testId}>
      <span class="cs-label">{label}</span>
      <div class="cs-chip-row">
        {options.map((opt) => {
          const active = opt === value;
          return (
            <button
              key={opt}
              type="button"
              class={`cs-chip${active ? " is-active" : ""}`}
              data-testid={`${testId}-${opt}`}
              data-value={opt}
              aria-pressed={active}
              onClick={() => onSelect(opt)}
            >
              {formatOptionLabel(opt)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface ColorPaletteRowProps {
  readonly label: string;
  readonly testId: string;
  readonly swatches: readonly ColorSwatch[];
  readonly value: string;
  readonly onSelect: (hex: string) => void;
}

function ColorPaletteRow(
  { label, testId, swatches, value, onSelect }: ColorPaletteRowProps,
) {
  const normalized = value.toLowerCase();
  return (
    <div class="cs-group" data-testid={testId}>
      <span class="cs-label">{label}</span>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "6px",
        }}
      >
        {swatches.map((sw) => {
          const active = sw.hex.toLowerCase() === normalized;
          return (
            <button
              key={sw.id}
              type="button"
              title={sw.label}
              aria-label={`${label}: ${sw.label}`}
              aria-pressed={active}
              data-testid={`${testId}-${sw.id}`}
              data-hex={sw.hex}
              onClick={() => onSelect(sw.hex)}
              style={{
                width: "24px",
                height: "24px",
                borderRadius: "999px",
                padding: "0",
                cursor: "pointer",
                background: sw.hex,
                border: active
                  ? "2px solid var(--accent, #7fd8c2)"
                  : "1.5px solid rgba(255,255,255,0.28)",
                boxShadow: active
                  ? "0 0 0 2px rgba(var(--accent-rgb, 127, 216, 194), 0.35)"
                  : "none",
              }}
            />
          );
        })}
        <label
          title={`Custom ${label.toLowerCase()}`}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "5px",
            padding: "2px 7px",
            borderRadius: "999px",
            border: "1px solid var(--line)",
            background: "rgba(var(--hi-rgb, 255,255,255), 0.03)",
            fontSize: "11px",
            color: "var(--text-2)",
            cursor: "pointer",
          }}
        >
          <input
            type="color"
            value={normalized}
            data-testid={`${testId}-input`}
            aria-label={`Custom ${label}`}
            onInput={(e) => onSelect((e.target as HTMLInputElement).value)}
            style={{
              width: "18px",
              height: "18px",
              padding: "0",
              border: "0",
              background: "transparent",
              cursor: "pointer",
            }}
          />
          <span>Custom</span>
        </label>
      </div>
    </div>
  );
}

/** Interactive human companion appearance picker and trait customizer. */
export function HumanAppearanceEditor(
  { value, onChange, compact, name }: HumanAppearanceEditorProps,
) {
  const [previewMood, setPreviewMood] = useState<FaceMood>("neutral");
  const [speaking, setSpeaking] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!speaking) return;
    const id = setInterval(() => setTick((t) => t + 1), TALK_STEP_MS);
    return () => clearInterval(id);
  }, [speaking]);

  const archetype = value.archetypeId
    ? getHumanArchetype(value.archetypeId)
    : undefined;
  const displayName = name || archetype?.name || "Custom Human";

  const patch = (next: Partial<HumanAppearance>) => {
    onChange(mergeHumanAppearance(value, next));
  };

  return (
    <div
      class={`human-editor${compact ? " is-compact" : ""}`}
      data-testid="human-appearance-editor"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: compact ? "12px" : "16px",
        color: "var(--text)",
      }}
    >
      {/* Live interactive preview stage */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: compact ? "12px" : "16px",
          padding: compact ? "10px 12px" : "14px 16px",
          borderRadius: "12px",
          border: "1px solid var(--line)",
          background: "rgba(var(--hi-rgb, 255,255,255), 0.025)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: compact ? "92px" : "116px",
            height: compact ? "106px" : "130px",
            borderRadius: "12px",
            border: `1px solid ${archetype?.tint ?? "var(--line-2)"}`,
            background: "rgba(0, 0, 0, 0.22)",
            flexShrink: 0,
          }}
        >
          <HumanFace
            appearance={value}
            mood={previewMood}
            state={previewMood === "thinking"
              ? "think"
              : previewMood === "excited" || previewMood === "love"
              ? "celebrate"
              : "idle"}
            voice={speaking ? "speaking" : undefined}
            talkLevel={speaking ? talkStep(tick) : 0}
            lively
            size={compact ? 74 : 96}
            label={displayName}
          />
        </div>

        <div
          style={{
            flex: "1 1 200px",
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
            gap: "8px",
          }}
        >
          <div>
            <div style={{ fontWeight: 700, fontSize: "14px" }}>
              {displayName}
            </div>
            {archetype && (
              <div style={{ fontSize: "12px", color: "var(--text-2)" }}>
                {archetype.tagline}
              </div>
            )}
          </div>

          <div
            class="cs-mood-strip"
            aria-label="Preview mood"
            data-testid="human-mood-tester"
          >
            {PREVIEW_MOODS.map((m) => (
              <button
                key={m.id}
                type="button"
                class={`cs-mood-pill${
                  !speaking && previewMood === m.id ? " is-active" : ""
                }`}
                data-testid={`human-mood-${m.id}`}
                onClick={() => {
                  setSpeaking(false);
                  setPreviewMood(m.id);
                }}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
            <button
              type="button"
              class={speaking ? "btn-primary" : "btn-quiet"}
              data-testid="human-test-speak"
              onClick={() => setSpeaking((s) => !s)}
            >
              {speaking ? "Stop Speaking" : "Test Speak"}
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="human-randomize"
              onClick={() => onChange(randomHumanAppearance())}
            >
              Randomize
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="human-reset"
              onClick={() =>
                onChange(defaultAppearanceForLook(value.archetypeId))}
            >
              Reset to Preset
            </button>
          </div>
        </div>
      </div>

      {/* 25-archetype visual picker grid */}
      <div class="cs-group">
        <span class="cs-label">
          25 Human Archetypes ({HUMAN_ARCHETYPES.length})
        </span>
        <div
          data-testid="human-archetype-grid"
          style={{
            display: "grid",
            gridTemplateColumns: compact
              ? "repeat(auto-fill, minmax(64px, 1fr))"
              : "repeat(auto-fill, minmax(76px, 1fr))",
            gap: "6px",
          }}
        >
          {HUMAN_ARCHETYPES.map((arch) => {
            const active = value.archetypeId === arch.id;
            return (
              <button
                key={arch.id}
                type="button"
                title={`${arch.name} — ${arch.tagline}`}
                data-testid="human-archetype-card"
                data-archetype-id={arch.id}
                aria-pressed={active}
                onClick={() => onChange({ ...arch.appearance })}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: "3px",
                  padding: "6px 4px",
                  borderRadius: "9px",
                  cursor: "pointer",
                  color: "var(--text)",
                  font: "inherit",
                  fontSize: "11px",
                  border: active
                    ? "1.5px solid var(--accent, #7fd8c2)"
                    : "1px solid var(--line)",
                  background: active
                    ? "rgba(var(--accent-rgb, 127, 216, 194), 0.14)"
                    : "rgba(var(--hi-rgb, 255,255,255), 0.02)",
                }}
              >
                <HumanFace
                  appearance={arch.appearance}
                  mini
                  size={compact ? 38 : 44}
                  label={arch.name}
                />
                <span
                  style={{
                    fontWeight: active ? 700 : 500,
                    maxWidth: "100%",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {arch.name}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Face & Skin */}
      <ColorPaletteRow
        label="Skin Tone"
        testId="human-color-skin"
        swatches={SKIN_COLORS}
        value={value.skinColor}
        onSelect={(skinColor) => patch({ skinColor })}
      />

      <TraitChips
        label="Head Shape"
        testId="human-trait-headShape"
        options={HUMAN_HEAD_SHAPES}
        value={value.headShape}
        onSelect={(headShape) => patch({ headShape })}
      />

      <TraitChips
        label="Nose Shape"
        testId="human-trait-noseShape"
        options={HUMAN_NOSE_SHAPES}
        value={value.noseShape}
        onSelect={(noseShape) => patch({ noseShape })}
      />

      {/* Eyes */}
      <TraitChips
        label="Eye Shape"
        testId="human-trait-eyeShape"
        options={HUMAN_EYE_SHAPES}
        value={value.eyeShape}
        onSelect={(eyeShape) => patch({ eyeShape })}
      />

      <ColorPaletteRow
        label="Eye Color"
        testId="human-color-eye"
        swatches={EYE_COLORS}
        value={value.eyeColor}
        onSelect={(eyeColor) => patch({ eyeColor })}
      />

      {/* Hair */}
      <TraitChips
        label="Hair Style"
        testId="human-trait-hairStyle"
        options={HUMAN_HAIR_STYLES}
        value={value.hairStyle}
        onSelect={(hairStyle) => patch({ hairStyle })}
      />

      <ColorPaletteRow
        label="Hair Color"
        testId="human-color-hair"
        swatches={HAIR_COLORS}
        value={value.hairColor}
        onSelect={(hairColor) => patch({ hairColor })}
      />

      {/* Glasses */}
      <TraitChips
        label="Glasses"
        testId="human-trait-glasses"
        options={HUMAN_GLASSES}
        value={value.glasses}
        onSelect={(glasses) => patch({ glasses })}
      />

      <ColorPaletteRow
        label="Glasses Frame Color"
        testId="human-color-glasses"
        swatches={GLASSES_COLORS}
        value={value.glassesColor}
        onSelect={(glassesColor) => patch({ glassesColor })}
      />

      {/* Hat / Headwear */}
      <TraitChips
        label="Hat & Headwear"
        testId="human-trait-hat"
        options={HUMAN_HATS}
        value={value.hat}
        onSelect={(hat) => patch({ hat })}
      />

      <ColorPaletteRow
        label="Hat Color"
        testId="human-color-hat"
        swatches={HAT_COLORS}
        value={value.hatColor}
        onSelect={(hatColor) => patch({ hatColor })}
      />

      {/* Facial hair, freckles, earrings & attire */}
      <TraitChips
        label="Facial Hair"
        testId="human-trait-facialHair"
        options={HUMAN_FACIAL_HAIR}
        value={value.facialHair}
        onSelect={(facialHair) => patch({ facialHair })}
      />

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "16px",
          alignItems: "flex-start",
        }}
      >
        <div class="cs-group">
          <span class="cs-label">Freckles</span>
          <button
            type="button"
            class={`cs-chip${value.freckles ? " is-active" : ""}`}
            data-testid="human-trait-freckles"
            aria-pressed={value.freckles}
            onClick={() => patch({ freckles: !value.freckles })}
          >
            {value.freckles ? "Freckles: On" : "Freckles: Off"}
          </button>
        </div>

        <TraitChips
          label="Earrings"
          testId="human-trait-earrings"
          options={HUMAN_EARRINGS}
          value={value.earrings}
          onSelect={(earrings) => patch({ earrings })}
        />
      </div>

      <ColorPaletteRow
        label="Attire Collar Color"
        testId="human-color-collar"
        swatches={COLLAR_COLORS}
        value={value.collarColor}
        onSelect={(collarColor) => patch({ collarColor })}
      />
    </div>
  );
}
