"use client";
// Prioritized screenshot gallery for qutty.org:
// - Shows the initial 3-row chunk on load (1 full-width hero + 2x2 grid = 5 high-impact shots).
// - "Show more screenshots" expands the remaining shots (with themes/appearance at the bottom).
// - Clicking any screenshot opens a crisp full-resolution lightbox with keyboard navigation.

import { useEffect, useState } from "denext";
import type { ShotInfo } from "./ui.tsx";

export interface ShotGalleryProps {
  featured: ShotInfo;
  initial: readonly ShotInfo[];
  more: readonly ShotInfo[];
}

function ShotCard(
  { shot, eager, onOpen }: { shot: ShotInfo; eager?: boolean; onOpen(): void },
) {
  return (
    <figure class="window is-clickable" onClick={onOpen}>
      <img
        src={shot.src}
        alt={shot.alt}
        width={2000}
        height={1250}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        fetchpriority={eager ? "high" : undefined}
      />
      <figcaption>{shot.caption}</figcaption>
    </figure>
  );
}

export function ShotGallery({ featured, initial, more }: ShotGalleryProps) {
  const [expanded, setExpanded] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  const visible: ShotInfo[] = expanded ? [featured, ...initial, ...more] : [featured, ...initial];

  useEffect(() => {
    if (lightboxIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxIdx(null);
      else if (e.key === "ArrowRight") {
        setLightboxIdx((i) => (i === null ? null : (i + 1) % visible.length));
      } else if (e.key === "ArrowLeft") {
        setLightboxIdx((i) => i === null ? null : (i - 1 + visible.length) % visible.length);
      }
    };
    globalThis.addEventListener("keydown", onKey);
    return () => globalThis.removeEventListener("keydown", onKey);
  }, [lightboxIdx, visible.length]);

  const active = lightboxIdx !== null ? visible[lightboxIdx] : null;

  return (
    <>
      <ShotCard shot={featured} eager onOpen={() => setLightboxIdx(0)} />
      <div class="shots">
        {initial.map((s, i) => (
          <ShotCard
            key={s.src}
            shot={s}
            onOpen={() => setLightboxIdx(i + 1)}
          />
        ))}
        {expanded &&
          more.map((s, i) => (
            <ShotCard
              key={s.src}
              shot={s}
              onOpen={() => setLightboxIdx(initial.length + i + 1)}
            />
          ))}
      </div>

      {more.length > 0 && (
        <div class="gallery-actions">
          <button
            type="button"
            class="button ghost gallery-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "Show fewer screenshots" : `Show more (${more.length} more screenshots)`}
          </button>
        </div>
      )}

      {active && (
        <div
          class="lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={active.caption}
          onClick={() => setLightboxIdx(null)}
        >
          <div class="lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <div class="lightbox-bar">
              <span>
                {(lightboxIdx ?? 0) + 1} / {visible.length} — {active.caption}
              </span>
              <div class="lightbox-controls">
                <button
                  type="button"
                  class="button ghost lightbox-btn"
                  aria-label="Previous screenshot"
                  onClick={() =>
                    setLightboxIdx((i) =>
                      i === null ? null : (i - 1 + visible.length) % visible.length
                    )}
                >
                  ←
                </button>
                <button
                  type="button"
                  class="button ghost lightbox-btn"
                  aria-label="Next screenshot"
                  onClick={() =>
                    setLightboxIdx((i) => i === null ? null : (i + 1) % visible.length)}
                >
                  →
                </button>
                <button
                  type="button"
                  class="button ghost lightbox-btn"
                  aria-label="Close preview"
                  onClick={() => setLightboxIdx(null)}
                >
                  ×
                </button>
              </div>
            </div>
            <img src={active.src} alt={active.alt} width={2000} height={1250} />
          </div>
        </div>
      )}
    </>
  );
}
