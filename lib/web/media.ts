// Browser Wave 2: Per-tab media playback, mute, Picture-in-Picture, and Now Playing registry.

import type { WebMediaState } from "./engine.ts";

export interface ActiveMediaTab {
  tileId: string;
  title: string;
  url: string;
  state: WebMediaState;
  toggleMute(): void;
  togglePip(): void;
}

/** Whether a web tile currently has active, audible, muted, or PiP media worth surfacing. */
export function hasActiveMedia(
  state: WebMediaState | null | undefined,
): boolean {
  if (!state) return false;
  return state.playing || state.audible || state.muted || state.pip;
}

/** Format a concise "Now Playing" label from MediaSession metadata or the tab title. */
export function formatNowPlaying(
  state: WebMediaState | null | undefined,
  fallbackTitle: string,
): string {
  if (!state) return fallbackTitle;
  const title = state.title?.trim();
  const artist = state.artist?.trim();
  if (title && artist) return `${artist} — ${title}`;
  if (title) return title;
  return fallbackTitle || "Playing media";
}

const mediaTabs = new Map<string, ActiveMediaTab>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) fn();
}

export function registerTabMedia(entry: ActiveMediaTab): void {
  mediaTabs.set(entry.tileId, entry);
  notify();
}

export function unregisterTabMedia(tileId: string): void {
  if (mediaTabs.delete(tileId)) notify();
}

export function listActiveMediaTabs(): ActiveMediaTab[] {
  return [...mediaTabs.values()].filter((t) => hasActiveMedia(t.state));
}

export function onMediaTabsChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
