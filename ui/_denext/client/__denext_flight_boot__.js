const d = document, warn = (e) => console.warn("denext: client runtime failed to load:", e && e.message);
let boot;
const load = () => boot ??= import("./__denext_flight__.js").then((m) => m.ready);
const all = (sel) => d.querySelectorAll(sel);
const now = [...all("[data-dnx-h]")].some((el) => !el.closest("[data-dnx-island]"));
if (now) load().catch(warn);
else {
const queue = [], undo = [], types = new Set(["pointerdown","click","keydown","focusin","touchstart"]);
for (const el of all("[data-dnx-h]")) {
for (const p of el.getAttribute("data-dnx-h").split(/\s+/)) if (p) types.add(p.split(":")[0]);
}
let fired = false;
const fire = () => {
if (fired) return;
fired = true;
load().then((resume) => {
for (const f of undo) f();
for (const e of queue.splice(0)) if (resume) resume(e.target, e.type, e);
}).catch(warn);
};
const on = (e) => {
if (!fired && !e.target?.closest?.("[data-dnx-island][data-dnx-strategy=\"interaction\"],[data-dnx-h]")) return;
queue.push(e);
fire();
};
for (const t of types) {
d.addEventListener(t, on, { passive: true });
undo.push(() => d.removeEventListener(t, on));
}
for (const el of all("[data-dnx-island]")) {
const s = el.getAttribute("data-dnx-strategy");
if (s === "idle") (self.requestIdleCallback || setTimeout)(fire);
else if (s === "visible") {
if (!self.IntersectionObserver) fire();
else {
let box = el;
while (box && getComputedStyle(box).display === "contents") box = box.firstElementChild;
const o = new IntersectionObserver((es) => es.some((x) => x.isIntersecting) && fire(), { rootMargin: "200px" });
o.observe(box || el);
undo.push(() => o.disconnect());
}
} else if (s === "media") {
const q = self.matchMedia && matchMedia(el.getAttribute("data-dnx-strategy-param") || "");
if (!q || q.matches) fire();
else {
const c = () => q.matches && fire();
q.addEventListener("change", c);
undo.push(() => q.removeEventListener("change", c));
}
} else if (s !== "interaction") {
fire();
}
}
}
