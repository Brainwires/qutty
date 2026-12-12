// Live OS light/dark preference (`prefers-color-scheme: dark`) for automatic theme switching.

import { useEffect, useState } from "denext";

function queryDark(): boolean {
  try {
    return globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches ??
      true;
  } catch {
    return true;
  }
}

/** Whether the OS is currently in dark appearance (updates live when the system switches). */
export function useSystemDark(): boolean {
  const [dark, setDark] = useState(queryDark);
  useEffect(() => {
    const mq = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    setDark(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return dark;
}
