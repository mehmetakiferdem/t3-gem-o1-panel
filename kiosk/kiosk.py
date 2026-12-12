#!/usr/bin/python3
"""Full-screen touch browser for the Gemstone panel on the DSI display.

Runs as a native Wayland client inside cage. No address bar, no context
menu; the page is reloaded if the panel is not up yet or the web process dies.

Touch: under cage the seat has a touchscreen but no pointer, and this
WebKitGTK build passes none of those touches on to the page (checked: the
GTK window gets wl_touch down/up, the page sees no touch or click event).
So the window takes the touches itself: a short tap becomes a click on the
element under the finger, a drag scrolls whatever is scrollable under it.
"""
import sys
import time

import gi

gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
URL = ARGS[0] if ARGS else "http://127.0.0.1:8080/"
DEBUG = "--debug-input" in sys.argv
# No GPU driver on this image: WebGL would be drawn by the CPU (llvmpipe) and
# the self-rotating 3D board alone kept ~2.5 cores busy. Without WebGL the
# panel shows the board photo instead. --webgl turns it back on.
WEBGL = "--webgl" in sys.argv

TAP_SLOP = 12      # px a finger may wander and still count as a tap
TAP_MAX_S = 0.8    # longer presses are not taps

HELPER_JS = """
window.__kiosk = {
  tap: function (x, y) {
    var el = document.elementFromPoint(x, y);
    if (!el) return;
    var o = {bubbles: true, cancelable: true, view: window,
             clientX: x, clientY: y, button: 0, pointerType: 'touch', isPrimary: true};
    try { el.dispatchEvent(new PointerEvent('pointerdown', o)); } catch (e) {}
    el.dispatchEvent(new MouseEvent('mousedown', o));
    try { el.dispatchEvent(new PointerEvent('pointerup', o)); } catch (e) {}
    el.dispatchEvent(new MouseEvent('mouseup', o));
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) el.focus();
    el.click();
  },
  scroll: function (x, y, dx, dy) {
    var el = document.elementFromPoint(x, y);
    while (el && el !== document.body && el !== document.documentElement) {
      var s = getComputedStyle(el);
      if ((/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight) ||
          (/(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth)) {
        el.scrollBy(dx, dy);
        return;
      }
      el = el.parentElement;
    }
    (document.scrollingElement || document.documentElement).scrollBy(dx, dy);
  }
};
"""


def main():
    win = Gtk.Window()
    win.connect("destroy", Gtk.main_quit)

    settings = WebKit2.Settings()
    settings.set_enable_webgl(WEBGL)
    settings.set_hardware_acceleration_policy(
        WebKit2.HardwareAccelerationPolicy.NEVER
    )
    settings.set_enable_developer_extras(False)
    settings.set_enable_write_console_messages_to_stdout(DEBUG)

    view = WebKit2.WebView.new_with_settings(settings)
    view.get_user_content_manager().add_script(
        WebKit2.UserScript(
            HELPER_JS,
            WebKit2.UserContentInjectedFrames.TOP_FRAME,
            WebKit2.UserScriptInjectionTime.START,
            None,
            None,
        )
    )
    # no right-click / long-press menu
    view.connect("context-menu", lambda *a: True)

    def js(code):
        view.run_javascript(code, None, None, None)

    state = {"seq": None}

    def on_touch(_widget, ev):
        etype = ev.get_event_type()
        seq = ev.get_event_sequence()
        ok, x, y = ev.get_coords()
        if not ok:
            return True
        if etype == Gdk.EventType.TOUCH_BEGIN:
            if state["seq"] is None:  # follow the first finger only
                state.update(seq=seq, x0=x, y0=y, x=x, y=y, t0=time.monotonic(),
                             moved=False)
            return True
        if seq != state["seq"]:
            return True
        if etype == Gdk.EventType.TOUCH_UPDATE:
            if not state["moved"] and (
                abs(x - state["x0"]) > TAP_SLOP or abs(y - state["y0"]) > TAP_SLOP
            ):
                state["moved"] = True
            if state["moved"]:
                dx, dy = state["x"] - x, state["y"] - y
                js("__kiosk.scroll(%d,%d,%d,%d)" % (state["x0"], state["y0"], dx, dy))
            state["x"], state["y"] = x, y
        elif etype in (Gdk.EventType.TOUCH_END, Gdk.EventType.TOUCH_CANCEL):
            tap = (
                etype == Gdk.EventType.TOUCH_END
                and not state["moved"]
                and time.monotonic() - state["t0"] < TAP_MAX_S
            )
            if tap:
                js("__kiosk.tap(%d,%d)" % (state["x0"], state["y0"]))
            if DEBUG:
                print("kiosk: %s at %d,%d" % ("tap" if tap else "drag/end",
                                              state["x0"], state["y0"]), flush=True)
            state["seq"] = None
        return True

    view.connect("touch-event", on_touch)

    def retry(*_):
        GLib.timeout_add_seconds(3, lambda: (view.load_uri(URL), False)[1])
        return True

    view.connect("load-failed", retry)
    view.connect("web-process-terminated", lambda *a: view.load_uri(URL))

    win.add(view)
    win.fullscreen()
    win.show_all()
    view.load_uri(URL)
    Gtk.main()


if __name__ == "__main__":
    main()
