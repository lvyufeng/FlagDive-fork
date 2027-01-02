"""Private disposable X11 seat only. Never point this at a shared display."""
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time

WIDTH, HEIGHT = 980, 752


def now():
    return time.monotonic_ns() // 1_000_000


def pixel(value, extent):
    if type(value) is not int or not 0 <= value <= 1000:
        raise ValueError("invalid coordinate")
    return (value * (extent - 1) + 500) // 1000


def patch(data, size, x, y):
    from PIL import Image
    image = Image.frombytes("RGB", size, data, "raw", "BGRX")
    return image.crop((max(0, x-32), max(0, y-32), min(size[0], x+33), min(size[1], y+33)))


def persistent_change(before, first, second):
    # Require a contrast change in both samples at the same nearby pixels.
    # No target matching, OCR, window contents or colors in the receipt.
    from PIL import ImageChops
    def delta(image):
        r, g, b = ImageChops.difference(before, image).split()
        return ImageChops.lighter(r, ImageChops.lighter(g, b))
    return sum(ImageChops.darker(delta(first), delta(second)).histogram()[32:]) >= 32


def allowed(command, writable, stamp, seen_at):
    seen = command.get("seen")
    if type(seen) is not int or not 0 <= seen_at - seen <= 500 or command.get("stamp") != stamp:
        return False
    action = command.get("action")
    if action == "click":
        return all(type(v) is int and 0 <= v <= 1000 for v in (command.get("x"), command.get("y")))
    if action == "key":
        return command.get("key") in (["alt+tab"] + (["ctrl+a", "ctrl+z", "ctrl+s", "backspace"] if writable else []))
    text = command.get("text")
    return bool(writable and action == "type" and isinstance(text, str) and
                re.fullmatch(r"[A-Za-z0-9 .,;:_+/-]{1,64}", text))


class Desktop:
    def __init__(self, path, *, document_only=False):
        self.document_only = document_only
        from Xlib import display
        self.grant = path
        raw = path.read_bytes()
        self._document_grant = raw if document_only else None
        grant = json.loads(raw)
        self.token = grant["token"]
        self.windows = {int(k): v for k, v in grant["windows"].items()}
        self.write = grant.get("write")
        self.expires = grant["expires"]
        self.d = display.Display()
        self.root = self.d.screen().root
        self.client = self.d.intern_atom("_NET_CLIENT_LIST_STACKING")
        self.clients = self.d.intern_atom("_NET_CLIENT_LIST")
        self.pid = self.d.intern_atom("_NET_WM_PID")
        self.active = self.d.intern_atom("_NET_ACTIVE_WINDOW")
        self.geometry = self.root.get_geometry()
        if not self.windows or self.geometry.depth != 24 or self.write not in [None, *self.windows]:
            raise ValueError("invalid display grant")

    def check(self):
        # The display contains only the disposable guest user. Never read a
        # title, application contents, clipboard, control tree or document.
        if time.time() >= self.expires or not self.grant.exists():
            raise PermissionError("expired")
        if self._document_grant is not None and self.grant.read_bytes() != self._document_grant:
            raise PermissionError("replaced grant")
        focus = self.root.get_full_property(self.active, 0)
        if not focus or not focus.value:
            raise PermissionError("unfocused")
        active = focus.value[0]
        if active not in self.windows:
            raise PermissionError("focus")
        rects = []
        # xfwm4 may omit the stacking property for a single client. Do
        # not guess an order for two windows or trust a stale stack.
        clients = self.root.get_full_property(self.clients, 0)
        stack = self.root.get_full_property(self.client, 0)
        if not clients or set(clients.value) != set(self.windows):
            raise PermissionError("changed client list")
        if len(clients.value) > 1 and (not stack or set(stack.value) != set(clients.value)):
            raise PermissionError("unknown stacking order")
        for wid in (clients.value if len(clients.value) == 1 else stack.value):
            window = self.d.create_resource_object("window", wid)
            if window.get_attributes().map_state != 2:
                continue
            if wid not in self.windows or window.get_full_property(self.pid, 0).value[0] != self.windows[wid]:
                raise PermissionError("foreign window")
            g = window.get_geometry()
            pos = self.root.translate_coords(window, 0, 0)
            rects.append((wid, pos.x, pos.y, g.width, g.height))
        if not any(w == active for w, *_ in rects):
            raise PermissionError("not mapped")
        stamp = hashlib.sha256(repr((self.token, active, rects)).encode()).hexdigest()
        return active, stamp, rects

    def capture(self):
        from PIL import Image
        g = self.geometry
        before = self.check()
        serial = now()
        # Pillow's native XCB read avoids Python-Xlib's multi-MB reply
        # assembly. This seat uses little-endian 24-bit Xorg (BGRX).
        size, data = Image.core.grabscreen_x11(self.d.get_display_name())
        if (self.check() != before or size != (g.width, g.height) or
                sys.byteorder != "little" or len(data) != 4*g.width*g.height):
            raise PermissionError("changed")
        return serial, before[1], data

    def snapshot(self, stamp):
        import base64
        from io import BytesIO
        from PIL import Image
        _, current, data = self.capture()
        if current != stamp:
            raise PermissionError("changed")
        buf = BytesIO()
        size = self.geometry.width, self.geometry.height
        Image.frombytes("RGB", size, data, "raw", "BGRX").save(buf, "PNG", compress_level=1)
        return dict(frame=hashlib.sha256(data).hexdigest(), png=base64.b64encode(buf.getvalue()).decode())

    def stream(self):
        import av
        from fractions import Fraction
        enc = av.CodecContext.create("libx264", "w")
        enc.width, enc.height = WIDTH, HEIGHT
        enc.pix_fmt = "yuv420p"
        enc.time_base = Fraction(1, 10)
        enc.framerate = Fraction(10, 1)
        enc.options = {"preset": "ultrafast", "tune": "zerolatency", "crf": "18",
                       "x264-params": "keyint=10:scenecut=0:repeat-headers=1:annexb=1:threads=2"}
        enc.open()
        g = self.geometry
        src = av.VideoFrame(g.width, g.height, "bgr0")
        previous = None
        for i, line in enumerate(sys.stdin.buffer):
            if line != b"next\n":
                return
            try:
                serial, stamp, data = self.capture()
                # Local evidence only. A blinking caret also changes pixels.
                digest = hashlib.sha256(data).digest()
                meta = dict(app="X11", stamp=stamp, serial=serial, epoch=1,
                            changed=previous is not None and digest != previous)
                previous = digest
            except PermissionError:
                previous = None
                data = bytes(4*g.width*g.height)
                meta = dict(mask=True, reason="unverified")
            src.planes[0].update(data)
            frame = src.reformat(WIDTH, HEIGHT, format="yuv420p")
            frame.pts = i
            packet, = enc.encode(frame)
            buf = bytes(packet)
            sys.stdout.buffer.write(json.dumps(dict(meta, bytes=len(buf))).encode()+b"\n"+buf)
            sys.stdout.buffer.flush()

    def window_frame(self, wid):
        top = self.d.create_resource_object("window", wid)
        while True:
            tree = top.query_tree()
            if tree.parent.id == self.root.id:
                return top
            top = tree.parent

    def owns_keyboard(self, active):
        # PointerRoot, unmapped children and another client's focus are
        # insufficient. Only a window with the current write grant qualifies.
        if active != self.write:
            return False
        focus = self.d.get_input_focus().focus
        for _ in range(12):
            if not hasattr(focus, "id") or focus.id == self.root.id or focus.get_attributes().map_state != 2:
                return False
            if focus.id == active:
                return True
            focus = focus.query_tree().parent
        return False

    def obstructed(self, wid):
        # The WM client list omits override-redirect popups. A menu can
        # own keyboard input while the granted editor remains active.
        top = self.window_frame(wid)
        for child in reversed(self.root.query_tree().children):
            if child.id == top.id:
                return False
            a = child.get_attributes()
            if a.map_state == 2 and a.override_redirect and a.win_class == 1:
                g = child.get_geometry()
                if (g.x < self.geometry.width and g.y < self.geometry.height and
                        g.x + g.width > 0 and g.y + g.height > 0):
                    return True
        raise PermissionError("missing window frame")

    def document_focused(self, stamp):
        if not self.document_only:
            return False
        from document_focus import focused_document
        active, current, _ = self.check()
        return (stamp == current and self.owns_keyboard(active) and not self.obstructed(active)
                and focused_document(self.windows[active]) and self.check()[1] == stamp
                and self.owns_keyboard(active) and not self.obstructed(active))

    def input(self, command):
        from Xlib import X, XK
        from Xlib.ext.xtest import fake_input
        active, stamp, rects = self.check()
        if not allowed(command, active == self.write, stamp, now()):
            return False
        events = []
        verify = command["action"] == "click" and command.get("verify") is True
        focus_check = False
        def chord(*names):
            codes = [self.d.keysym_to_keycode(XK.string_to_keysym(n) if len(n)>1 else ord(n)) for n in names]
            if not all(codes):
                raise ValueError("unsupported key")
            events.extend((X.KeyPress, c) for c in codes)
            events.extend((X.KeyRelease, c) for c in reversed(codes))
        if command["action"] == "click":
            x = pixel(command["x"], self.geometry.width)
            y = pixel(command["y"], self.geometry.height)
            target = next((wid for wid, left, top, w, h in reversed(rects)
                           if left <= x < left+w and top <= y < top+h), None)
            if target is None:
                return False
            top = self.window_frame(target)
            # Exclude panel, menu, frame and occluding windows.
            hit = self.root.translate_coords(self.root, x, y).child
            if not hit or hit.id != top.id:
                return False
            events = [(X.MotionNotify, 0), (X.ButtonPress, 1), (X.ButtonRelease, 1)]
            if verify:
                focus_check = (command.get("checkFocus") is True and target == active
                               and self.owns_keyboard(active))
                size = self.geometry.width, self.geometry.height
                before = patch(self.capture()[2], size, x, y)
        elif command["action"] == "key":
            key = command["key"]
            if key == "alt+tab":
                chord("Alt_L", "Tab")
            elif key == "backspace":
                chord("BackSpace")
            else:
                chord("Control_L", key[-1])
        else:
            for c in command["text"]:
                if c.isupper() or c in "_+:":
                    chord("Shift_L", {"_":"-", "+":"=", ":":";"}.get(c, c.lower()))
                else:
                    chord(c)
        if command["action"] != "click" and self.obstructed(active):
            return "obstructed"
        if command.get("requireFocus") and not self.owns_keyboard(active):
            return False
        # The locator may take longer than a frame. Bind the result to the
        # exact pixels as well as the fresh video grant checked below.
        if "frame" in command and (command["action"] != "click" or
                                   hashlib.sha256(self.capture()[2]).hexdigest() != command["frame"]):
            return False
        switch = command["action"] == "key" and command["key"] == "alt+tab"
        if self.document_only and command["action"] != "click" and not switch:
            if not self.document_focused(stamp):
                return False
        if (self.root.query_pointer().mask or any(self.d.query_keymap()) or
                self.check()[1] != stamp or not allowed(command, active == self.write, stamp, now())):
            return False
        for event, code in events:
            if event == X.MotionNotify:
                fake_input(self.d, event, root=self.root, x=x, y=y)
            else:
                fake_input(self.d, event, code)
        self.d.sync()
        if verify:
            samples = []
            for delay in (0, .09, .10):
                time.sleep(delay)
                pointer = self.root.query_pointer()
                if (pointer.root_x, pointer.root_y) != (x, y):
                    raise PermissionError("pointer moved")
                if delay:
                    _, observed, raw = self.capture()
                    if self.obstructed(self.check()[0]):
                        return dict(x=x, y=y, effect="obstructed")
                    if observed != stamp:
                        return dict(x=x, y=y, effect="window")
                    focus_check = focus_check and self.owns_keyboard(active)
                    samples.append(patch(raw, size, x, y))
            effect = "local" if persistent_change(before, *samples) else "none"
            if effect == "none" and focus_check:
                effect = "focused"
            return dict(x=x, y=y, effect=effect)
        return True


def serve(grant, args):
    keyboard = args == ["--document-input"]
    desktop = Desktop(grant, document_only=keyboard)
    if args == ["--rtc"]:
        desktop.stream()
    elif args == ["--snapshot"]:
        print(json.dumps(desktop.snapshot(sys.stdin.read(65))))
    elif keyboard:
        desktop.check()
        print("ready", flush=True)
        for number, line in enumerate(sys.stdin.buffer, 1):
            if len(line) > 2048 or number > 32:
                raise ValueError("input budget")
            seq, command = json.loads(line)
            if type(seq) is not int or seq != number:
                raise ValueError("unexpected serial")
            result = command.get("action") in ("key", "type") and desktop.input(command)
            status = "sent" if result is True else "obstructed" if result == "obstructed" else "denied"
            print(number, status, flush=True)
    elif args == ["--input"]:
        result = desktop.input(json.loads(sys.stdin.buffer.read(2048)))
        if result == "obstructed":
            print("not-posted:obstructed")
            raise SystemExit(77)
        if not result:
            print("not-posted")
            raise SystemExit(77)
        if isinstance(result, dict):
            print(json.dumps(result))
    else:
        raise SystemExit(2)


if __name__ == "__main__":
    if os.geteuid() == 0 or os.environ.get("DISPLAY") != ":0":
        raise SystemExit("dedicated non-root X11 seat required")
    serve(Path.home() / "bench" / "grant.json", sys.argv[1:])
