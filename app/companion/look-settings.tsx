// Settings → Companion → Look: what the companion looks like. The built-in looks first (Cutie,
// Bubbles, Mooey; lib/companion/looks.ts BUILTIN_LOOKS), each with its thumbnail drawn by the face
// itself, then the looks in the looks folder (desktop/companion-looks.ts), each with its `idle`
// picture; "Open looks folder", "Reload looks" and "Create a look…" (the starter look copied into
// the folder and opened); the folders that are not usable looks, with why; and a note when the
// chosen look cannot be had (the companion then wears Cutie). docs/companion-looks.md is the
// procedure.

import { type ReactNode, useEffect, useRef, useState } from "denext";
import type { CompanionSettings } from "../../lib/companion/settings.ts";
import {
  BUILTIN_LOOK_NAME,
  BUILTIN_LOOKS,
  builtinLook,
  type BuiltinLookId,
  isBuiltinLookId,
  type LookListing,
  type LooksBackend,
} from "../../lib/companion/looks.ts";
import {
  HUMAN_ARCHETYPES,
  isHumanLookId,
} from "../../lib/companion/human-faces.ts";
import {
  bytesToBase64,
  LOOK_PACK_EXT,
} from "../../lib/companion/studio-zip.ts";
import { CompanionFace } from "./companion-face.tsx";
import { HumanFace } from "./human-face.tsx";
import {
  reloadLooks,
  useCompanionLook,
  useLooksVersion,
} from "./use-companion-look.ts";

/**
 * A built-in look's thumbnail: the look itself, resting (the face's CSS is scoped under
 * `.companion-overlay`, so the thumbnail wears that class too; public/styles.css
 * `.companion-look-thumb` keeps it in the button).
 */
function BuiltinThumbnail({ id, name }: { id: BuiltinLookId; name: string }) {
  return (
    <span class="companion-overlay companion-look-thumb" aria-hidden="true">
      <CompanionFace state="idle" builtin={id} label={name} />
    </span>
  );
}

/** One choice in the picker: its thumbnail (`children`) and name. */
function LookChoice(props: {
  id: string;
  name: string;
  title: string;
  active: boolean;
  disabled: boolean;
  onPick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.active}
      class={props.active
        ? "companion-look-choice is-active"
        : "companion-look-choice"}
      data-testid="setting-companion-look"
      data-value={props.id}
      title={props.title}
      disabled={props.disabled}
      onClick={props.onPick}
    >
      {props.children}
      <span>{props.name}</span>
    </button>
  );
}

export function LookSettings(props: {
  settings: CompanionSettings;
  looks: LooksBackend | undefined;
  shown: boolean;
  onOpenStudio?(editId?: string | null): void;
  onChange(patch: Partial<CompanionSettings>): void;
}) {
  const { settings, looks, onChange } = props;
  const [listing, setListing] = useState<LookListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);
  const version = useLooksVersion();
  useEffect(() => {
    if (!looks) return;
    let live = true;
    looks.list().then(
      (l) => live && (setListing(l), setError(null)),
      (e) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [looks, version]);
  const chosen = useCompanionLook(
    looks,
    isBuiltinLookId(settings.look) ? undefined : settings.look,
  );
  const act = (work: () => Promise<unknown>) => {
    setBusy(true);
    work().then(
      () => setError(null),
      (e) => setError(e instanceof Error ? e.message : String(e)),
    ).finally(() => setBusy(false));
  };
  const builtin = builtinLook(settings.look);
  const humanActive = isHumanLookId(settings.look);
  const custom = !isBuiltinLookId(settings.look);
  const missing = custom && listing !== null &&
    !listing.looks.some((l) => l.id === settings.look);
  const note = chosen.error
    ? `"${settings.look}" cannot be used (${chosen.error}), so the companion looks like ${BUILTIN_LOOK_NAME}.`
    : missing
    ? `"${settings.look}" is not in the looks folder, so the companion looks like ${BUILTIN_LOOK_NAME}.`
    : "";
  return (
    <>
      <div class="field field-stack">
        <span class="field-label">Look</span>
        <div
          class="companion-look-picker"
          role="radiogroup"
          aria-label="Look"
        >
          {BUILTIN_LOOKS.map((l) => (
            <LookChoice
              key={l.id}
              id={l.id}
              name={l.name}
              title={`${l.name}: ${l.description}`}
              active={builtin?.id === l.id}
              disabled={!props.shown}
              onPick={() => onChange({ look: l.id })}
            >
              <BuiltinThumbnail id={l.id} name={l.name} />
            </LookChoice>
          ))}
          {listing?.looks.map((l) => (
            <LookChoice
              key={l.id}
              id={l.id}
              name={l.name}
              title={[
                l.name,
                l.author && `by ${l.author}`,
                l.version && `v${l.version}`,
                l.description,
              ].filter(Boolean).join(" · ")}
              active={settings.look === l.id}
              disabled={!props.shown}
              onPick={() => onChange({ look: l.id })}
            >
              <img src={l.thumbnail} alt="" draggable={false} />
            </LookChoice>
          ))}
        </div>
        {note && (
          <span
            class="field-hint voice-error"
            data-testid="companion-look-note"
          >
            {note}
          </span>
        )}
        <span class="field-hint" data-testid="companion-look-where">
          Make your own: one picture per mood in a folder, only{" "}
          <code>idle</code> is required. {listing?.dir
            ? (
              <>
                The looks folder is <code>{listing.dir}</code>.
              </>
            )
            : ""}
        </span>
      </div>
      <div class="field field-stack">
        <div class="human-faces-head">
          <span class="field-label">
            Human Faces ({HUMAN_ARCHETYPES.length})
          </span>
          {props.onOpenStudio && (
            <button
              type="button"
              class="btn-quiet"
              data-testid="companion-human-studio-open"
              disabled={!looks || busy}
              onClick={() =>
                props.onOpenStudio?.(humanActive ? settings.look : "human-01")}
            >
              Customize in Human Creator…
            </button>
          )}
        </div>
        <div
          class="companion-look-picker companion-human-picker"
          role="radiogroup"
          aria-label="Human Faces"
          data-testid="companion-human-faces-picker"
        >
          {HUMAN_ARCHETYPES.map((arch) => (
            <LookChoice
              key={arch.id}
              id={arch.id}
              name={arch.name}
              title={`${arch.name}: ${arch.tagline}`}
              active={settings.look === arch.id}
              disabled={!props.shown}
              onPick={() => onChange({ look: arch.id })}
            >
              <span
                class="companion-overlay companion-look-thumb"
                aria-hidden="true"
              >
                <HumanFace
                  appearance={arch.appearance}
                  mini
                  size={44}
                  label={arch.name}
                />
              </span>
            </LookChoice>
          ))}
        </div>
        <span class="field-hint">
          Pick any of the 25 parametric human companions, or open Human Creator
          in Companion Studio to customize glasses, hair, eyes, skin tone, hats,
          head/nose shape, facial hair, freckles, and earrings.
        </span>
      </div>
      <div class="field field-stack">
        <span class="field-label">Your looks &amp; Companion Studio</span>
        <div class="companion-look-actions">
          {props.onOpenStudio && (
            <button
              type="button"
              class="btn-primary"
              data-testid="companion-studio-open"
              disabled={!looks || busy}
              onClick={() =>
                props.onOpenStudio?.(custom ? settings.look : null)}
            >
              Companion Studio…
            </button>
          )}
          {looks?.importPack && (
            <>
              <input
                ref={importRef}
                type="file"
                accept=".quttylook,.zip,application/zip"
                hidden
                onChange={(e) => {
                  const f = (e.target as HTMLInputElement).files?.[0];
                  if (!f || !looks.importPack) return;
                  act(async () => {
                    const bytes = new Uint8Array(await f.arrayBuffer());
                    const res = await looks.importPack!({
                      base64: bytesToBase64(bytes),
                    });
                    if ("error" in res) {
                      throw new Error(res.error);
                    }
                    reloadLooks();
                    onChange({ look: res.look.id });
                  });
                  (e.target as HTMLInputElement).value = "";
                }}
              />
              <button
                type="button"
                class="btn-quiet"
                data-testid="companion-looks-import"
                disabled={busy}
                onClick={() => importRef.current?.click()}
              >
                Import {LOOK_PACK_EXT}…
              </button>
            </>
          )}
          <button
            type="button"
            class="btn-quiet"
            data-testid="companion-looks-open"
            disabled={!looks || busy}
            onClick={() => act(() => looks!.openFolder())}
          >
            Open looks folder
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="companion-looks-reload"
            disabled={!looks || busy}
            onClick={reloadLooks}
          >
            Reload looks
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="companion-looks-create"
            disabled={!looks || busy}
            onClick={() => act(() => looks!.create().then(reloadLooks))}
          >
            Create a look…
          </button>
        </div>
        {error && <span class="field-hint voice-error">{error}</span>}
        {listing && listing.problems.length > 0 && (
          <span class="field-hint" data-testid="companion-look-problems">
            Not usable: {listing.problems.map((p, i) => (
              <span key={p.folder}>
                {i > 0 && "; "}
                <code>{p.folder}</code> ({p.error})
              </span>
            ))}.
          </span>
        )}
      </div>
    </>
  );
}
