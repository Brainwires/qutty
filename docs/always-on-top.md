# Always on Top

A workspace window can float above other apps' windows: **Window → Always on
Top** in the menu bar, or **Window → Always on Top** at the end of the layout
menu (the pattern button in the switcher bar), which works the same on every OS
and inside the page. While it is on, a pin sits in the switcher bar; click it to
turn Always on Top off. Skins can style the pin as `[data-part="pin"]`
([skins.md](skins.md)).

It is set per window. Each workspace remembers it, so a window reopened with
that workspace floats again: Reopen Closed Window, the windows restored at the
next launch, a reload.

There is no keyboard shortcut. No OS has a convention for one.

## On each OS

Qutty asks its runtime (`setAlwaysOnTop` in `denext/desktop/window`) for the
default `"floating"` level. What happens then depends on the OS.

| OS             | What it does                                                                                                                                                                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS          | The window moves to the floating window level, above every app's normal windows. It stays on its own Space: another app in full screen is a Space of its own, so the pinned window does not follow you there. Qutty's own window in full screen is alone on its Space, so the pin changes nothing there. |
| Windows        | The window becomes topmost (`HWND_TOPMOST`). Every topmost window shares one band, so among them the one activated last is on top.                                                                                                                                                                       |
| Linux, X11     | The window manager is asked to keep the window above (`_NET_WM_STATE_ABOVE`). Every common X11 window manager honours it.                                                                                                                                                                                |
| Linux, Wayland | The compositor decides. GNOME ignores a client's request to stay on top. On KDE Plasma, add a window rule instead: System Settings → Window Management → Window Rules, match Qutty, and set "Keep above other windows". The menu item's tooltip says so on Wayland.                                      |

If the runtime ever reports that it cannot keep a window on top, the item is
greyed out. The layout menu's item says why in its tooltip; the menu bar's says
"(Unavailable)" in its label, because native menu items have no tooltip. A
runtime that refuses the call greys it out the same way. The in-browser demo has
no window of its own, so the item is greyed out there.

## The companion and dialogs

The floating companion and its docks over web tiles float at the same
`"floating"` level as a pinned window while no Qutty window is pinned. While one
is, they float one level higher (`"status"` on macOS), so a pinned window never
covers them, even after you click it. Each companion window's page sets its own
level as windows are pinned and unpinned, and a dock opened while a window is
pinned starts at the higher level. On macOS, with Settings → Companion →
"Floating: on every Space" on, the higher level also shows the floating
companion over other apps' full-screen windows, so it is used only while a
window is pinned. A runtime that can't change an open window's level
(`windowCapabilities().alwaysOnTopLevelChange` false) keeps the companion at
`"status"` the whole time. Windows and Linux have no levels: every window that
stays on top shares one band there, so clicking a pinned window can bring it
over the companion until the companion is used again.

Qutty's own dialogs, menus and popovers are drawn inside the window, so they are
on top with it. The OS's own dialogs (Quit's question, file pickers) sit above
floating windows on macOS.
