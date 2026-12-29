// Parametric animated SVG renderer for Qutty's 25 human companion archetypes and custom human
// appearances (lib/companion/human-faces.ts). Uses the exact `49 33 62 74` viewBox and animation
// class hooks of CompanionFace (app/companion/companion-face.tsx) so idle bobbing, blinking,
// gaze tracking (`--companion-gaze-*`), micro-expressions (`data-expr`), voice listening/lip-sync,
// and all 14 moods + hot state work natively with Qutty's existing stylesheet.
//
// Pure: no hooks, no timers.

import type { FaceMood, FaceState } from "../../lib/companion/face-machine.ts";
import type { MicroExpression } from "../../lib/companion/face-life.ts";
import { LEVEL_STEPS } from "../../lib/companion/lip-sync.ts";
import {
  computeHumanPalette,
  EYE_SHAPES,
  FACIAL_HAIR_PATHS,
  getHumanArchetype,
  glassesShapes,
  HAIR_PATHS,
  hatShapes,
  HEAD_PATHS,
  HUMAN_MOOD_FACES,
  HUMAN_VIEWBOX,
  type HumanAppearance,
  humanGlintPath,
  humanHeartPath,
  humanStarPath,
  type HumanSvgShape,
  NOSE_SPECS,
  resolveHumanMouth,
  sanitizeHumanAppearance,
} from "../../lib/companion/human-faces.ts";

/** Voice turn state for the companion face. */
export type VoiceFace = "listening" | "thinking" | "speaking";

export interface HumanFaceProps {
  /** Parametric human appearance (preset archetype or user-customized). */
  readonly appearance: HumanAppearance;
  /** Current emotional mood (default `"neutral"`). */
  readonly mood?: FaceMood;
  /** Animation state machine pose (default `"idle"`). */
  readonly state?: FaceState;
  /** Active voice turn phase. */
  readonly voice?: VoiceFace;
  /** Lip-sync mouth step (0..LEVEL_STEPS) while speaking, or mic level while listening. */
  readonly talkLevel?: number;
  /** Lively idle micro-expression or hover delight. */
  readonly expr?: MicroExpression | "delighted";
  /** Enable gaze tracking and micro-expression transitions. */
  readonly lively?: boolean;
  /** Machine-hot indicator (drawn over neutral mood). */
  readonly hot?: boolean;
  /** Slow night-time sleep animation when mood is `sleepy`. */
  readonly asleep?: boolean;
  /** Wake-up stretch pose. */
  readonly stretching?: boolean;
  /** Explicit rendered width in px (height scales to preserve 62:74 ratio). */
  readonly size?: number;
  /** Compact thumbnail mode (smaller default size, omits outer mood floaters). */
  readonly mini?: boolean;
  /** Accessible label override. */
  readonly label?: string;
  /** Extra CSS class names appended to the root `<svg>`. */
  readonly className?: string;
}

const VIEWBOX_W = 62;
const VIEWBOX_H = 74;
const DEFAULT_SCALE = 1.5;

function ShapeList({ shapes }: { shapes: readonly HumanSvgShape[] }) {
  return (
    <>
      {shapes.map((s, idx) => {
        const style: Record<string, string> = {};
        if (s.fill) style.fill = s.fill;
        if ("fillOpacity" in s && s.fillOpacity) {
          style.fillOpacity = s.fillOpacity;
        }
        if (s.stroke) style.stroke = s.stroke;
        if (s.strokeWidth) style.strokeWidth = s.strokeWidth;
        if ("strokeOpacity" in s && s.strokeOpacity) {
          style.strokeOpacity = s.strokeOpacity;
        }
        switch (s.tag) {
          case "path":
            return <path key={idx} d={s.d} style={style} />;
          case "circle":
            return (
              <circle
                key={idx}
                cx={String(s.cx)}
                cy={String(s.cy)}
                r={String(s.r)}
                style={style}
              />
            );
          case "rect":
            return (
              <rect
                key={idx}
                x={String(s.x)}
                y={String(s.y)}
                width={String(s.width)}
                height={String(s.height)}
                rx={String(s.rx)}
                style={style}
              />
            );
          case "ellipse":
            return (
              <ellipse
                key={idx}
                cx={String(s.cx)}
                cy={String(s.cy)}
                rx={String(s.rx)}
                ry={String(s.ry)}
                style={style}
              />
            );
        }
      })}
    </>
  );
}

function HumanMoodExtras({ mood, hot }: { mood: FaceMood; hot: boolean }) {
  if (hot) {
    return (
      <g class="companion-extra companion-hot">
        <ellipse
          class="companion-tongue"
          cx="80"
          cy="90.6"
          rx="3"
          ry="1.8"
          style={{ fill: "#f0808f" }}
        />
        <g class="companion-sweat">
          <path
            d="M101 56 q-2.6 5.2 0 7 q2.6 -1.8 0 -7 Z"
            style={{ fill: "#9fd4ff", stroke: "#3b82c4", strokeWidth: "0.7" }}
          />
          <path
            d="M59 61 q-2 4.2 0 5.6 q2 -1.4 0 -5.6 Z"
            style={{ fill: "#9fd4ff", stroke: "#3b82c4", strokeWidth: "0.7" }}
          />
        </g>
        <g class="companion-heat">
          <path d="M69 42 q-2 -3 0 -6 q2 -3 0 -6" />
          <path d="M80 39 q-2 -3 0 -6 q2 -3 0 -6" />
          <path d="M91 42 q-2 -3 0 -6 q2 -3 0 -6" />
        </g>
      </g>
    );
  }
  switch (mood) {
    case "blush":
      return (
        <g class="companion-extra companion-blushing">
          <g class="companion-blush-lines">
            <path d="M61 81.2 l1.8 -3 M63.6 81.6 l1.8 -3 M66.2 82 l1.8 -3" />
            <path d="M92 82 l1.8 -3 M94.6 81.6 l1.8 -3 M97.2 81.2 l1.8 -3" />
          </g>
          <path
            class="companion-blush-sparkle"
            d="M106 46 q0.8 2.8 3.4 3.4 q-2.6 0.6 -3.4 3.4 q-0.8 -2.8 -3.4 -3.4 q2.6 -0.6 3.4 -3.4 Z"
            style={{ fill: "#ff9bb4", stroke: "none" }}
          />
        </g>
      );
    case "confused":
      return (
        <text class="companion-extra companion-question" x="108" y="52">?</text>
      );
    case "mad":
      return (
        <g class="companion-extra companion-steam">
          <path d="M46 50 q-3.5 -5 0 -10 q3.5 -5 0 -10" />
          <path d="M114 50 q3.5 -5 0 -10 q-3.5 -5 0 -10" />
        </g>
      );
    case "sad":
      return (
        <path
          class="companion-extra companion-tear"
          d="M65.5 76.5 q-2.2 4.8 0 6.4 q2.2 -1.6 0 -6.4 Z"
          style={{ fill: "#7fc3ff", stroke: "#3b82c4", strokeWidth: "0.7" }}
        />
      );
    case "sleepy":
      return (
        <g class="companion-extra companion-zs">
          <text x="106" y="50">z</text>
          <text x="115" y="40">z</text>
          <text x="124" y="30">Z</text>
        </g>
      );
    case "love":
      return (
        <g class="companion-extra">
          <g class="companion-floating-hearts">
            <path
              d={humanHeartPath(112, 44, 4.2)}
              style={{ fill: "#ff4f93", stroke: "none" }}
            />
            <path
              d={humanHeartPath(46, 38, 3.4)}
              style={{ fill: "#ff4f93", stroke: "none" }}
            />
          </g>
        </g>
      );
    case "surprised":
      return (
        <text class="companion-extra companion-exclaim" x="108" y="50">!</text>
      );
    case "shocked":
      return (
        <g class="companion-extra companion-zaps">
          <path d="M44 54 l-6 -3 M42 66 l-7 0 M44 78 l-6 3" />
          <path d="M116 54 l6 -3 M118 66 l7 0 M116 78 l6 3" />
        </g>
      );
    case "wow":
      return (
        <ellipse
          class="companion-extra companion-tongue"
          cx="80"
          cy="91.2"
          rx="3"
          ry="1.7"
          style={{ fill: "#f0808f" }}
        />
      );
    default:
      return null;
  }
}

/** Animated parametric human companion avatar. */
export function HumanFace(props: HumanFaceProps) {
  const {
    appearance,
    mood = "neutral",
    state = "idle",
    voice,
    talkLevel = 0,
    expr,
    lively,
    hot,
    asleep,
    stretching,
    size,
    mini,
    label,
    className,
  } = props;

  const a = sanitizeHumanAppearance(appearance);
  const isHot = hot === true && mood === "neutral";
  const mf = HUMAN_MOOD_FACES[isHot ? "hot" : mood];
  const mouth = resolveHumanMouth(mf, voice === "speaking", talkLevel);
  const listen = voice === "listening"
    ? Math.min(1, talkLevel / LEVEL_STEPS)
    : 0;

  const pal = computeHumanPalette(a);
  const eyeSpec = EYE_SHAPES[a.eyeShape];
  const noseSpec = NOSE_SPECS[a.noseShape];
  const hair = HAIR_PATHS[a.hairStyle];
  const gShapes = glassesShapes(a.glasses, a.glassesColor);
  const hShapes = hatShapes(a.hat, a.hatColor);

  const irisR = eyeSpec.irisR * (mf.pupilScale ?? 1);
  const lx = +(70.5 + mf.dx[0]).toFixed(2);
  const ly = +(70.5 + mf.dy).toFixed(2);
  const rx = +(89.5 + mf.dx[1]).toFixed(2);
  const ry = +(70.5 + mf.dy).toFixed(2);

  const widthPx = size !== undefined
    ? size
    : mini
    ? 44
    : Math.round(VIEWBOX_W * DEFAULT_SCALE);
  const heightPx = size !== undefined
    ? Math.round((size * VIEWBOX_H) / VIEWBOX_W)
    : mini
    ? 52
    : Math.round(VIEWBOX_H * DEFAULT_SCALE);

  const ariaLabel = label ??
    getHumanArchetype(a.archetypeId ?? "")?.name ??
    "Human Companion";

  const cheekOpacity = mood === "blush" || mood === "love" || isHot
    ? 0.92
    : mood === "success" || mood === "excited"
    ? 0.68
    : 0.34;

  const classes = [
    "companion-avatar",
    "companion-human",
    mini ? "is-mini" : "",
    className ?? "",
  ].filter(Boolean).join(" ");

  return (
    <svg
      class={classes}
      data-state={state}
      data-mood={isHot ? "hot" : mood}
      data-voice={voice}
      data-lively={lively ? "" : undefined}
      data-expr={expr}
      data-asleep={asleep && mood === "sleepy" ? "" : undefined}
      data-stretch={stretching ? "" : undefined}
      data-look-id={a.archetypeId ?? "human-custom"}
      style={{ "--companion-listen": listen }}
      viewBox={HUMAN_VIEWBOX}
      width={String(widthPx)}
      height={String(heightPx)}
      role="img"
      aria-label={ariaLabel}
    >
      <defs>
        <radialGradient id={`${pal.pfx}-skin`} cx="0.38" cy="0.32" r="0.72">
          <stop offset="0" stop-color={pal.skinLight} />
          <stop offset="0.62" stop-color={a.skinColor} />
          <stop offset="1" stop-color={pal.skinDark} />
        </radialGradient>
        <radialGradient id={`${pal.pfx}-iris`} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stop-color="#111419" />
          <stop offset="0.43" stop-color="#151b22" />
          <stop offset="0.52" stop-color={a.eyeColor} />
          <stop offset="0.88" stop-color={pal.irisMid} />
          <stop offset="1" stop-color={pal.irisDark} />
        </radialGradient>
        <radialGradient id={`${pal.pfx}-cheek`} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stop-color="#ff6b8b" stop-opacity="0.48" />
          <stop offset="1" stop-color="#ff6b8b" stop-opacity="0" />
        </radialGradient>
        <linearGradient id={`${pal.pfx}-mouth`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#4e1922" />
          <stop offset="0.6" stop-color="#7c2836" />
          <stop offset="1" stop-color="#c95468" />
        </linearGradient>
      </defs>

      <g class="companion-face">
        <g class="companion-head">
          {/* Back hair behind bust, ears, and head */}
          {hair.back && (
            <path
              class="hf-hair-back"
              d={hair.back}
              style={{
                fill: a.hairColor,
                stroke: pal.hairDark,
                strokeWidth: "0.9",
              }}
            />
          )}
          {hair.backAccent && (
            <path
              class="hf-hair-tie"
              d={hair.backAccent}
              style={{
                fill: "none",
                stroke: a.collarColor,
                strokeWidth: "1.8",
              }}
            />
          )}

          {/* Subtle shoulders, collar & neck */}
          <g class="hf-bust">
            <path
              d="M56.5 107.5 C57.5 100.2 66.5 97.6 73.8 97.6 L86.2 97.6 C93.5 97.6 102.5 100.2 103.5 107.5 Z"
              style={{
                fill: a.collarColor,
                stroke: pal.collarDark,
                strokeWidth: "0.9",
              }}
            />
            <path
              d="M74.4 91.5 L85.6 91.5 L86.2 99.6 Q80 102.6 73.8 99.6 Z"
              style={{ fill: a.skinColor, stroke: "none" }}
            />
            <path
              d="M74.4 93.2 Q80 98.2 85.6 93.2 L85.6 96.4 Q80 99.6 74.4 96.4 Z"
              style={{
                fill: pal.skinDark,
                fillOpacity: "0.65",
                stroke: "none",
              }}
            />
            <path
              d="M72.8 97.8 Q80 103.2 87.2 97.8"
              style={{
                fill: "none",
                stroke: pal.collarLight,
                strokeWidth: "1.35",
              }}
            />
          </g>

          {/* Ears & optional earrings */}
          <g class="hf-ears">
            <ellipse
              cx="56.5"
              cy="73.5"
              rx="3.5"
              ry="5.2"
              style={{
                fill: a.skinColor,
                stroke: pal.skinStroke,
                strokeWidth: "0.85",
              }}
            />
            <ellipse
              cx="103.5"
              cy="73.5"
              rx="3.5"
              ry="5.2"
              style={{
                fill: a.skinColor,
                stroke: pal.skinStroke,
                strokeWidth: "0.85",
              }}
            />
            <path
              d="M56.2 71.5 Q54.8 73.5 56.2 75.8 M103.8 71.5 Q105.2 73.5 103.8 75.8"
              style={{
                fill: "none",
                stroke: pal.skinStroke,
                strokeWidth: "0.7",
              }}
            />
          </g>
          {a.earrings === "studs" && (
            <g class="hf-earrings" data-earrings="studs">
              <circle
                cx="55.6"
                cy="78.2"
                r="1.35"
                style={{
                  fill: "#f0ca6e",
                  stroke: "#9e7a2b",
                  strokeWidth: "0.4",
                }}
              />
              <circle
                cx="104.4"
                cy="78.2"
                r="1.35"
                style={{
                  fill: "#f0ca6e",
                  stroke: "#9e7a2b",
                  strokeWidth: "0.4",
                }}
              />
            </g>
          )}
          {a.earrings === "hoops" && (
            <g class="hf-earrings" data-earrings="hoops">
              <circle
                cx="54.8"
                cy="80.6"
                r="3.1"
                style={{
                  fill: "none",
                  stroke: "#e6bc55",
                  strokeWidth: "1.15",
                }}
              />
              <circle
                cx="105.2"
                cy="80.6"
                r="3.1"
                style={{
                  fill: "none",
                  stroke: "#e6bc55",
                  strokeWidth: "1.15",
                }}
              />
            </g>
          )}

          {/* Main head silhouette carrying .companion-bead for Qutty's rim/glow & glass bounds */}
          <g class="companion-bead hf-head-group">
            <path
              class="hf-head"
              d={HEAD_PATHS[a.headShape]}
              style={{
                fill: `url(#${pal.pfx}-skin)`,
                stroke: pal.skinStroke,
                strokeWidth: "0.95",
              }}
            />
          </g>

          {/* Subtle warm cheek blush */}
          <g class="hf-cheeks" style={{ opacity: String(cheekOpacity) }}>
            <ellipse
              cx="64.5"
              cy="79"
              rx="5.2"
              ry="3.1"
              style={{ fill: `url(#${pal.pfx}-cheek)`, stroke: "none" }}
            />
            <ellipse
              cx="95.5"
              cy="79"
              rx="5.2"
              ry="3.1"
              style={{ fill: `url(#${pal.pfx}-cheek)`, stroke: "none" }}
            />
          </g>

          {/* Optional freckles */}
          {a.freckles && (
            <g class="hf-freckles">
              {(
                [
                  [66.2, 77.2, 0.6],
                  [69, 78.2, 0.55],
                  [64.5, 78.8, 0.55],
                  [71.4, 77.4, 0.5],
                  [88.6, 77.4, 0.5],
                  [91, 78.2, 0.55],
                  [93.8, 77.2, 0.6],
                  [95.5, 78.8, 0.55],
                ] as const
              ).map(([cx, cy, rad], i) => (
                <circle
                  key={i}
                  cx={String(cx)}
                  cy={String(cy)}
                  r={String(rad)}
                  style={{ fill: pal.skinStroke, fillOpacity: "0.52" }}
                />
              ))}
            </g>
          )}

          {/* Sculpted nose */}
          <g class="hf-nose">
            <path
              d={noseSpec.stroke}
              style={{
                fill: "none",
                stroke: pal.skinStroke,
                strokeWidth: "1.15",
              }}
            />
            {noseSpec.shadow && (
              <path
                d={noseSpec.shadow}
                style={{
                  fill: "none",
                  stroke: pal.skinDark,
                  strokeWidth: "0.85",
                }}
              />
            )}
          </g>

          {/* Expressive hair-tinted eyebrows */}
          <g class="companion-brows">
            <path
              d={mf.brows[0]}
              style={{
                fill: "none",
                stroke: pal.browStroke,
                strokeWidth: "2.1",
              }}
            />
            <path
              d={mf.brows[1]}
              style={{
                fill: "none",
                stroke: pal.browStroke,
                strokeWidth: "2.1",
              }}
            />
          </g>

          {/* Expressive gaze-tracked eyes */}
          <g class="companion-eyes">
            {mf.pupilMode === "closed"
              ? (
                <>
                  <path
                    d="M65.2 71 Q70.5 74.2 75.8 71"
                    style={{
                      fill: "none",
                      stroke: "#221c1a",
                      strokeWidth: "1.5",
                    }}
                  />
                  <path
                    d="M84.2 71 Q89.5 74.2 94.8 71"
                    style={{
                      fill: "none",
                      stroke: "#221c1a",
                      strokeWidth: "1.5",
                    }}
                  />
                </>
              )
              : (
                <>
                  <path
                    class="companion-eye-white"
                    d={eyeSpec.leftSclera}
                    style={{
                      fill: "#ffffff",
                      stroke: "#2a2320",
                      strokeWidth: "0.7",
                    }}
                  />
                  <path
                    class="companion-eye-white"
                    d={eyeSpec.rightSclera}
                    style={{
                      fill: "#ffffff",
                      stroke: "#2a2320",
                      strokeWidth: "0.7",
                    }}
                  />
                  {mf.pupilMode === "hearts" && (
                    <g class="companion-heart-eyes">
                      <path
                        d={humanHeartPath(70.5, 70.6, 3.1)}
                        style={{ fill: "#e2306c", stroke: "none" }}
                      />
                      <path
                        d={humanHeartPath(89.5, 70.6, 3.1)}
                        style={{ fill: "#e2306c", stroke: "none" }}
                      />
                    </g>
                  )}
                  {mf.pupilMode === "stars" && (
                    <g class="companion-star-eyes">
                      <path
                        d={humanStarPath(70.5, 70.6, 3.6)}
                        style={{
                          fill: "#f2b824",
                          stroke: "#8a5a00",
                          strokeWidth: "0.5",
                        }}
                      />
                      <path
                        d={humanStarPath(89.5, 70.6, 3.6)}
                        style={{
                          fill: "#f2b824",
                          stroke: "#8a5a00",
                          strokeWidth: "0.5",
                        }}
                      />
                    </g>
                  )}
                  {mf.pupilMode === "dots" && (
                    <>
                      <circle
                        cx={String(lx)}
                        cy={String(ly)}
                        r={irisR.toFixed(2)}
                        style={{ fill: `url(#${pal.pfx}-iris)` }}
                      />
                      <circle
                        cx={String(rx)}
                        cy={String(ry)}
                        r={irisR.toFixed(2)}
                        style={{ fill: `url(#${pal.pfx}-iris)` }}
                      />
                      <path
                        class="companion-glint"
                        d={humanGlintPath(lx, ly, irisR)}
                        style={{ fill: "#ffffff", stroke: "none" }}
                      />
                      <path
                        class="companion-glint"
                        d={humanGlintPath(rx, ry, irisR)}
                        style={{ fill: "#ffffff", stroke: "none" }}
                      />
                    </>
                  )}
                  <path
                    d={eyeSpec.leftLid}
                    style={{
                      fill: "none",
                      stroke: "#221c1a",
                      strokeWidth: "1.35",
                    }}
                  />
                  <path
                    d={eyeSpec.rightLid}
                    style={{
                      fill: "none",
                      stroke: "#221c1a",
                      strokeWidth: "1.35",
                    }}
                  />
                  {eyeSpec.leftCrease && eyeSpec.rightCrease && (
                    <>
                      <path
                        d={eyeSpec.leftCrease}
                        style={{
                          fill: "none",
                          stroke: pal.skinStroke,
                          strokeWidth: "0.7",
                        }}
                      />
                      <path
                        d={eyeSpec.rightCrease}
                        style={{
                          fill: "none",
                          stroke: pal.skinStroke,
                          strokeWidth: "0.7",
                        }}
                      />
                    </>
                  )}
                </>
              )}
          </g>

          {/* Optional facial hair (positioned cleanly so mouth remains expressive) */}
          {a.facialHair !== "none" && (
            <path
              class="hf-facial-hair"
              data-facial-hair={a.facialHair}
              d={FACIAL_HAIR_PATHS[a.facialHair].main}
              fill-rule="evenodd"
              style={{
                fill: a.hairColor,
                fillOpacity:
                  FACIAL_HAIR_PATHS[a.facialHair].opacity !== undefined
                    ? String(FACIAL_HAIR_PATHS[a.facialHair].opacity)
                    : "1",
                stroke: "none",
              }}
            />
          )}

          {/* Expressive mouth + lip-sync */}
          <path
            class={mouth.open ? "companion-mouth is-open" : "companion-mouth"}
            d={mouth.d}
            style={{
              fill: mouth.open ? `url(#${pal.pfx}-mouth)` : "none",
              stroke: pal.lipStroke,
              strokeWidth: "1.65",
            }}
          />
          {mouth.teeth && (
            <path
              d={mouth.teeth}
              style={{ fill: "none", stroke: "#ffffff", strokeWidth: "1.3" }}
            />
          )}

          {/* Front hair & bangs */}
          {hair.fade && (
            <path
              class="hf-hair-fade"
              d={hair.fade}
              style={{
                fill: a.hairColor,
                fillOpacity: "0.48",
                stroke: "none",
              }}
            />
          )}
          {hair.front && (
            <path
              class="hf-hair-front"
              d={hair.front}
              style={{
                fill: a.hairColor,
                stroke: pal.hairDark,
                strokeWidth: "0.85",
              }}
            />
          )}
          {hair.highlight && (
            <path
              class="hf-hair-shine"
              d={hair.highlight}
              style={{
                fill: "none",
                stroke: a.hairStyle === "bald" ? "#ffffff" : pal.hairLight,
                strokeOpacity: a.hairStyle === "bald" ? "0.42" : "0.38",
                strokeWidth: "1.4",
              }}
            />
          )}

          {/* Glasses */}
          {gShapes.length > 0 && (
            <g class="hf-glasses" data-glasses={a.glasses}>
              <ShapeList shapes={gShapes} />
            </g>
          )}

          {/* Hat / Headwear */}
          {hShapes.length > 0 && (
            <g class="hf-hat" data-hat={a.hat}>
              <ShapeList shapes={hShapes} />
            </g>
          )}

          {/* Mood extras (omitted in compact mini cards to keep thumbnails crisp) */}
          {!mini && <HumanMoodExtras mood={mood} hot={isHot} />}
        </g>

        {!mini && (
          <>
            <g class="companion-thought" aria-hidden="true">
              <circle cx="110" cy="40" r="2.4" />
              <circle cx="118" cy="33" r="2.4" />
              <circle cx="126" cy="26" r="2.4" />
            </g>
            <g class="companion-sparkles" aria-hidden="true">
              <path d="M40 44 l2.5 -7 l2.5 7 l-2.5 7 z" />
              <path d="M114 64 l2 -5.5 l2 5.5 l-2 5.5 z" />
              <path d="M42 98 l1.8 -4.5 l1.8 4.5 l-1.8 4.5 z" />
            </g>
          </>
        )}
      </g>
    </svg>
  );
}
