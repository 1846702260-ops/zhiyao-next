"""Test-only WebKitGTK surface for the bundled viewer. No Host credentials."""
import base64
import io
import json
import sys
import threading
import gi
gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import GLib, Gtk, WebKit2 as WebKit

manager = WebKit.UserContentManager()
manager.register_script_message_handler('ZyScreen')
manager.add_script(WebKit.UserScript.new(
    'window.ZyScreen=window.webkit.messageHandlers.ZyScreen;',
    WebKit.UserContentInjectedFrames.TOP_FRAME,
    WebKit.UserScriptInjectionTime.START, None, None))
web = WebKit.WebView.new_with_user_content_manager(manager)
window = Gtk.OffscreenWindow()
window.set_default_size(780, 1200)
window.add(web)
window.show_all()


def snapshot(view, result):
    surface = view.get_snapshot_finish(result)
    data = io.BytesIO()
    surface.write_to_png(data)
    print('png ' + base64.b64encode(data.getvalue()).decode(), flush=True)


def message(_, value):
    text = value.get_js_value().to_string()
    print('js ' + text, flush=True)
    if text.startswith('frame:'):
        for delay in (250, 700, 1250):
            GLib.timeout_add(delay, lambda: web.get_snapshot(
                WebKit.SnapshotRegion.VISIBLE, WebKit.SnapshotOptions.NONE, None, snapshot))


manager.connect('script-message-received::ZyScreen', message)


def read():
    for line in sys.stdin:
        kind, value = json.loads(line)
        if kind == 'html':
            GLib.idle_add(web.load_html, value, None)
        else:
            GLib.idle_add(web.evaluate_javascript, value, -1, None, None, None, None)
    GLib.idle_add(Gtk.main_quit)


threading.Thread(target=read, daemon=True).start()
Gtk.main()
