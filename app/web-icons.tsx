// The web tiles' icons: small inline SVGs on a 16-unit grid, stroked in `currentColor` so they
// follow the theme and the buttons' hover and disabled states. No icon font, no remote image.

const PATHS = {
  back: "M10 3.5 5.5 8l4.5 4.5",
  forward: "M6 3.5 10.5 8 6 12.5",
  reload: "M12.5 8a4.5 4.5 0 1 1-1.4-3.25M12.5 3v2.5H10",
  stop: "M4.5 4.5l7 7m0-7-7 7",
  home: "M3 7.5 8 3.5l5 4M4.5 6.5V12.5h7V6.5",
  external: "M9 3.5h3.5V7M12.5 3.5 7.5 8.5M11 9.5v3H3.5V5h3",
  star:
    "M8 2.8l1.6 3.3 3.6.5-2.6 2.5.6 3.6L8 11l-3.2 1.7.6-3.6-2.6-2.5 3.6-.5z",
  lock: "M5 7V5.5a3 3 0 0 1 6 0V7M4 7h8v5.5H4z",
  warn: "M8 2.8 13.5 12.5h-11zM8 6.5v3m0 1.5v.2",
  folder: "M2.5 4.5h4l1.2 1.3h5.8v6.7h-11z",
  chevron: "M6 4l4 4-4 4",
  down: "M4 6l4 4 4-4",
  up: "M4 10l4-4 4 4",
  more: "M4 8h.01M8 8h.01M12 8h.01",
  search: "M7 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9zM10.3 10.3 13.5 13.5",
  close: "M4.5 4.5l7 7m0-7-7 7",
  check: "M3.5 8.5 6.5 11.5 12.5 4.5",
  clock: "M8 13a5 5 0 1 1 0-10 5 5 0 0 1 0 10zM8 5v3l2 1.5",
  plus: "M8 3.5v9M3.5 8h9",
  page: "M4 2.5h5l3 3v8H4zM9 2.5v3h3",
  reader: "M3 4h10M3 7h10M3 10h10M3 13h6",
  download: "M8 2.5v7M5 7l3 3 3-3M3.5 12.5h9",
  /** Screenshot capture & visual annotation. */
  camera:
    "M2.5 5.5h2.2l1-1.5h4.6l1 1.5h2.2v7h-11zM8 10.5a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z",
  /** Content blocking (the address bar's shield). */
  shield: "M8 2.5 12.5 4v4c0 2.8-2 4.6-4.5 5.5C5.5 12.6 3.5 10.8 3.5 8V4z",
  /** A site with no favicon known (a web tile's chip). */
  globe:
    "M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM2.5 8h11M8 2.5c-1.6 1.5-2.4 3.3-2.4 5.5s.8 4 2.4 5.5c1.6-1.5 2.4-3.3 2.4-5.5S9.6 4 8 2.5z",
  /** Audio playing (mute toggle). */
  volume:
    "M3 6.5h2.5L9 3.5v9L5.5 9.5H3zM11 6a3 3 0 0 1 0 4M12.7 4.3a5.2 5.2 0 0 1 0 7.4",
  /** Audio muted. */
  mute: "M3 6.5h2.5L9 3.5v9L5.5 9.5H3zM11 6l3 4m0-4-3 4",
  /** Picture-in-Picture video window. */
  pip: "M2.5 4h11v8h-11zM8 8h4.5v3H8z",
  /** Pinned tab thumbtack. */
  pin: "M9.5 2.5 13.5 6.5 10.5 9.5 10 12 7 9 3 13 6 7 3.5 4.5 6.5 5z",
  /** Browser extensions (puzzle/plugin block). */
  extension: "M4 5.5h2.5a1.5 1.5 0 1 1 3 0H12v2.5a1.5 1.5 0 1 1 0 3V13H4V5.5z",
  /** Chrome DevTools / CDP inspector. */
  devtools: "M5.5 5.5 3 8l2.5 2.5M10.5 5.5 13 8l-2.5 2.5M9 4l-2 8",
  /** Browser Design Mode element picker (frame with pointer arrow). */
  design:
    "M3 6V3.5A.5.5 0 0 1 3.5 3H6M10 3h2.5a.5.5 0 0 1 .5.5V6M3 10v2.5a.5.5 0 0 0 .5.5H6M8.5 8.5l4.5 1.8-1.9.7-.7 1.9z",
  /** Install web app / PWA (monitor screen with downward install arrow). */
  installApp:
    "M6.5 3H3.5a1 1 0 0 0-1 1v6.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V8M5.5 13.5h5M8 11.5v2M11 2.5v5M9 5.5l2 2 2-2",
  /** Installed apps grid (2x2 rounded squares). */
  apps: "M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z",
} as const;

export type WebIconName = keyof typeof PATHS;

/** Icon `name` (`filled`: the star, solid). */
export function WebIcon(
  props: { name: WebIconName; filled?: boolean; size?: number },
) {
  const size = String(props.size ?? 14);
  const fill = props.filled ? "currentColor" : "none";
  const dots = props.name === "more";
  return (
    <svg
      class={`web-icon web-icon-${props.name}`}
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={PATHS[props.name]}
        fill={fill}
        stroke="currentColor"
        stroke-width={dots ? "2.6" : "1.5"}
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}
