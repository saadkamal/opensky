"""Input on COSMIC, and what COSMIC tells apps about the person's.

COSMIC serves the same desktop portal as GNOME, with two differences that matter.

Its portal answers each key or click before it has passed it on, and then passes on
several at once. Ctrl + A can arrive as A and then Ctrl, which types an "a", and the
first input of a session gets lost. So this asks the portal for a direct connection
instead (EI, the protocol behind ConnectToEIS). There everything stays in order, and
COSMIC says when it's ready and which keyboard layout is active.

COSMIC also has no D-Bus service that says when input last arrived. The Wayland
protocol ext-idle-notify does. Neither connection says what the person types.
"""

import ctypes
import os
import select
import socket
import struct
import time

# How long COSMIC waits after the last input before it says so, in milliseconds.
PAUSE = 20
# COSMIC can say so a little late, when it is busy drawing.
LATE = 0.03
PATIENCE = 2
XKB_TEXT = 1
SHIFT = 0xFFE1
CAPS_LOCK = 2
CONTROL = {"\n": 0xFF0D, "\t": 0xFF09}
SENDER = 2
WANTED = ("ei_pointer", "ei_pointer_absolute", "ei_button", "ei_scroll", "ei_keyboard")
SPOKEN = ("ei_connection", "ei_callback", "ei_pingpong", "ei_seat", "ei_device")
LAYOUT_ERROR = "Unknown keyboard layout"
TOO_OLD = "This version of COSMIC can't work with Opensky yet. Update it and try again."
NO_ANSWER = "COSMIC didn't answer. Log out and back in, then try again."
NOT_READY = "Paused. COSMIC doesn't accept input right now."


def text(value):
    data = value.encode() + b"\0"
    return struct.pack("=I", len(data)) + data + bytes(-len(data) % 4)


def read_text(body, at=0):
    """A text and where the next value starts."""
    (size,) = struct.unpack_from("=I", body, at)
    end = at + 4 + size
    return body[at + 4 : end - 1].decode(), end + -size % 4


class Wire:
    """Messages to numbered objects. Wayland and EI only differ in the header."""

    def __init__(self, connection):
        self.socket = connection
        self.socket.settimeout(PATIENCE)
        self.data, self.fds, self.handlers = b"", [], {}
        self.count = 0

    def new(self, handler=None):
        self.count += 1
        if handler:
            self.handlers[self.count] = handler
        return self.count

    def send(self, target, request, body=b""):
        try:
            self.socket.sendall(self.pack(target, request, body))
        except OSError as error:
            raise RuntimeError(NO_ANSWER) from error

    def receive(self, wait=False):
        """Handle what has arrived. Raises an error once COSMIC is gone."""
        # A request can have taken in the message this was called for.
        if not wait and not select.select([self.socket], [], [], 0)[0]:
            return
        try:
            data, fds, _flags, _address = socket.recv_fds(self.socket, 65536, 16)
        except OSError as error:
            raise RuntimeError(NO_ANSWER) from error
        self.fds += fds
        if not data:
            raise RuntimeError(NO_ANSWER)
        self.data += data
        while len(self.data) >= self.HEADER:
            target, event, size = self.unpack()
            if size < self.HEADER:
                raise RuntimeError(NO_ANSWER)
            if len(self.data) < size:
                break
            body, self.data = self.data[self.HEADER : size], self.data[size:]
            handler = self.handlers.get(target)
            if handler:
                handler(event, body)

    def until(self, ready):
        deadline = time.monotonic() + PATIENCE
        while not ready():
            if time.monotonic() > deadline:
                raise RuntimeError(NO_ANSWER)
            self.receive(wait=True)

    def settle(self):
        """Wait until COSMIC has dealt with everything sent so far."""
        done = []
        number = self.new(lambda *_: done.append(True))
        self.sync(number)
        self.until(lambda: done)
        del self.handlers[number]

    def close(self):
        self.socket.close()
        for fd in self.fds:
            os.close(fd)
        self.fds = []


class Activity(Wire):
    """When input last arrived, from the person or from Opensky."""

    HEADER = 8

    def __init__(self, connection=None, clock=time.monotonic):
        super().__init__(connection or self.connect())
        self.clock, self.last, self.found = clock, clock(), {}
        # The display is always the first object.
        self.new(self.display)
        registry = self.new(self.announced)
        self.send(1, 1, struct.pack("=I", registry))
        self.settle()
        if not {"wl_seat", "ext_idle_notifier_v1"} <= set(self.found):
            raise RuntimeError(TOO_OLD)
        seat, _ = self.bind(registry, "wl_seat", 1)
        notifier, version = self.bind(registry, "ext_idle_notifier_v1", 2)
        # Version 2 also reports input while a video keeps the screen awake.
        self.send(
            notifier,
            2 if version >= 2 else 1,
            struct.pack("=III", self.new(self.noticed), PAUSE, seat),
        )
        self.settle()

    @staticmethod
    def connect():
        name = os.environ.get("WAYLAND_DISPLAY") or "wayland-0"
        connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        connection.settimeout(PATIENCE)
        try:
            # An absolute name replaces the folder.
            connection.connect(
                os.path.join(os.environ.get("XDG_RUNTIME_DIR", ""), name)
            )
        except OSError as error:
            connection.close()
            raise RuntimeError(NO_ANSWER) from error
        return connection

    def pack(self, target, request, body):
        return struct.pack("=II", target, (8 + len(body)) << 16 | request) + body

    def unpack(self):
        target, head = struct.unpack_from("=II", self.data)
        return target, head & 0xFFFF, head >> 16

    def sync(self, number):
        self.send(1, 0, struct.pack("=I", number))

    def bind(self, registry, name, version):
        number, offered = self.found[name]
        version, made = min(version, offered), self.new()
        body = struct.pack("=I", number) + text(name)
        self.send(registry, 0, body + struct.pack("=II", version, made))
        return made, version

    def display(self, event, _body):
        if event == 0:
            raise RuntimeError(NO_ANSWER)

    def announced(self, event, body):
        if event == 0:
            (number,) = struct.unpack_from("=I", body)
            name, at = read_text(body, 4)
            self.found.setdefault(name, (number, struct.unpack_from("=I", body, at)[0]))

    def noticed(self, event, _body):
        now = self.clock()
        if event == 1:
            self.last = now
        elif now - PAUSE / 1000 > self.last + LATE:
            # More input followed the first. This is when it ended.
            self.last = now - PAUSE / 1000

    def idle(self):
        """Seconds since any input, ours or the person's."""
        return self.clock() - self.last


class Input(Wire):
    """The direct connection for input that the portal hands over."""

    HEADER = 16

    def __init__(self, connection):
        super().__init__(connection)
        self.keymap = self.group = self.link = None
        self.locked = self.serial = self.sequence = 0
        self.origin = (0, 0)
        self.offered, self.devices, self.active = {}, {}, set()
        self.handlers[0] = self.greeted
        self.until(lambda: all(map(self.device_for, WANTED)))
        # The active layout follows the keyboard. Take it along.
        self.settle()

    def pack(self, target, request, body):
        return struct.pack("=QII", target, 16 + len(body), request) + body

    def unpack(self):
        target, size, event = struct.unpack_from("=QII", self.data)
        return target, event, size

    def sync(self, number):
        self.send(self.link, 0, struct.pack("=QI", number, 1))

    # Events

    def greeted(self, event, body):
        if event == 0:
            self.send(0, 0, struct.pack("=I", 1))
            self.send(0, 2, struct.pack("=I", SENDER))
            self.send(0, 3, text("Opensky"))
            for name in SPOKEN + WANTED:
                self.send(0, 4, text(name) + struct.pack("=I", 1))
            self.send(0, 1)
        elif event == 2:
            self.serial, self.link, _ = struct.unpack("=IQI", body)
            self.handlers[self.link] = self.connected

    def connected(self, event, body):
        if event == 0:
            raise RuntimeError(NO_ANSWER)
        if event == 1:
            (seat,) = struct.unpack_from("=Q", body)
            self.handlers[seat] = lambda *message: self.seated(seat, *message)
        elif event == 3:
            (ping,) = struct.unpack_from("=Q", body)
            self.send(ping, 0, struct.pack("=Q", 0))

    def seated(self, seat, event, body):
        if event == 2:
            name, _ = read_text(body, 8)
            (self.offered[name],) = struct.unpack_from("=Q", body)
        elif event == 3:
            if not set(WANTED) <= set(self.offered):
                raise RuntimeError(TOO_OLD)
            wanted = 0
            for name in WANTED:
                wanted |= self.offered[name]
            self.send(seat, 1, struct.pack("=Q", wanted))
        elif event == 4:
            (device,) = struct.unpack_from("=Q", body)
            self.devices[device] = {"regions": []}
            self.handlers[device] = lambda *message: self.changed(device, *message)

    def changed(self, device, event, body):
        about = self.devices[device]
        if event in (0, 7, 8):
            (self.serial,) = struct.unpack("=I", body)
        if event == 0:
            # COSMIC replaces a device when displays or the keyboard change.
            self.active.discard(device)
            for number in (device, *about.values()):
                if type(number) is int:
                    self.handlers.pop(number, None)
            del self.devices[device]
        elif event == 4:
            about["regions"].append(struct.unpack("=IIIIf", body))
        elif event == 5:
            (number,) = struct.unpack_from("=Q", body)
            name, _ = read_text(body, 8)
            about[name] = number
            if name == "ei_keyboard":
                self.handlers[number] = self.typed
        elif event == 7:
            self.sequence += 1
            self.send(device, 1, struct.pack("=II", self.serial, self.sequence))
            self.active.add(device)
        elif event == 8:
            self.active.discard(device)

    def typed(self, event, body):
        """The layout and Caps Lock. This never says what the person types."""
        if event == 1:
            kind, size = struct.unpack("=II", body)
            fd = self.fds.pop(0)
            try:
                data = os.pread(fd, size, 0)
            finally:
                os.close(fd)
            self.keymap = data.rstrip(b"\0") if kind == XKB_TEXT else None
        elif event == 3:
            self.serial, _, self.locked, _, self.group = struct.unpack("=5I", body)

    # Requests

    def device_for(self, name):
        for device in self.active:
            if name in self.devices[device]:
                return device
        return None

    def act(self, name, request, body, more=False):
        device = self.device_for(name)
        if device is None:
            raise RuntimeError(NOT_READY)
        self.send(self.devices[device][name], request, body)
        now = int(time.monotonic() * 1e6)
        self.send(device, 3, struct.pack("=IQ", self.serial, now))
        # Don't get ahead of COSMIC, or of the app that receives this.
        if not more:
            self.settle()

    def notify(self, method, *values):
        """Take the same requests as the portal."""
        if method == "NotifyPointerMotion":
            self.act("ei_pointer", 1, struct.pack("=ff", *values))
        elif method == "NotifyPointerMotionAbsolute":
            self.act(
                "ei_pointer_absolute", 1, struct.pack("=ff", *self.place(*values[1:]))
            )
        elif method == "NotifyPointerButton":
            self.act("ei_button", 1, struct.pack("=II", *values), more=values[1])
        elif method == "NotifyPointerAxisDiscrete":
            # One step of a mouse wheel is 120.
            self.act("ei_scroll", 2, struct.pack("=ii", 0, values[1] * 120))
        elif method == "NotifyKeyboardKeycode":
            self.act("ei_keyboard", 1, struct.pack("=II", *values), more=values[1])
        else:
            raise RuntimeError(NOT_READY)

    def place(self, x, y):
        """Turn pixels of the shared screen into COSMIC's own coordinates."""
        device = self.device_for("ei_pointer_absolute")
        regions = self.devices[device]["regions"] if device else ()
        scale = 1
        for left, top, _width, _height, factor in regions:
            if (left, top) == tuple(self.origin) and factor > 0:
                scale = factor
        return self.origin[0] + x / scale, self.origin[1] + y / scale


class Layout:
    """Where the characters and named keys of one layout are."""

    def __init__(self, keymap, group):
        xkb = ctypes.CDLL("libxkbcommon.so.0")
        pointer, number = ctypes.c_void_p, ctypes.c_uint32
        symbols = ctypes.POINTER(number)
        for name, result, *args in (
            ("xkb_context_new", pointer, ctypes.c_int),
            ("xkb_context_unref", None, pointer),
            (
                "xkb_keymap_new_from_string",
                pointer,
                pointer,
                ctypes.c_char_p,
                ctypes.c_int,
                ctypes.c_int,
            ),
            ("xkb_keymap_unref", None, pointer),
            ("xkb_keymap_num_layouts", number, pointer),
            ("xkb_keymap_min_keycode", number, pointer),
            ("xkb_keymap_max_keycode", number, pointer),
            (
                "xkb_keymap_key_get_syms_by_level",
                ctypes.c_int,
                pointer,
                number,
                number,
                number,
                ctypes.POINTER(symbols),
            ),
            ("xkb_keysym_to_utf32", number, number),
        ):
            function = getattr(xkb, name)
            function.restype, function.argtypes = result, args
        self.keys, self.characters = {}, {}
        context = xkb.xkb_context_new(0)
        compiled = xkb.xkb_keymap_new_from_string(context, keymap, XKB_TEXT, 0)
        try:
            count = compiled and xkb.xkb_keymap_num_layouts(compiled)
            if group is None and count == 1:
                group = 0
            # With several layouts, only COSMIC knows which one is active.
            if not count or group is None or group >= count:
                raise RuntimeError(LAYOUT_ERROR)
            codes = range(
                xkb.xkb_keymap_min_keycode(compiled),
                xkb.xkb_keymap_max_keycode(compiled) + 1,
            )
            found = symbols()
            for level in (0, 1):
                for code in codes:
                    if (
                        xkb.xkb_keymap_key_get_syms_by_level(
                            compiled, code, group, level, ctypes.byref(found)
                        )
                        != 1
                    ):
                        continue
                    symbol = found[0]
                    # Linux keycodes are XKB keycodes minus 8.
                    if level == 0:
                        self.keys.setdefault(symbol, code - 8)
                    character = xkb.xkb_keysym_to_utf32(symbol)
                    # Keypad keys type the same characters. Skip them.
                    if character >= 0x20 and not 0xFF80 <= symbol <= 0xFFBD:
                        self.characters.setdefault(
                            chr(character), (code - 8, level == 1)
                        )
        finally:
            if compiled:
                xkb.xkb_keymap_unref(compiled)
            xkb.xkb_context_unref(context)


class Keyboard:
    """Keycodes for text and shortcuts, found on the active layout.

    The portal also takes key symbols, but COSMIC presses and lets go of each at
    once. That can't hold Ctrl.
    """

    def __init__(self, source, latin):
        self.source, self.latin = source, latin
        self.known = self.layout = None

    def active(self):
        now = (self.source.keymap, self.source.group)
        if now[0] is None:
            raise RuntimeError(LAYOUT_ERROR)
        if now != self.known:
            self.layout = Layout(*now)
            self.known = now
        return self.layout

    def text(self, value):
        """Return the keys for each character, or None if it has to be pasted."""
        layout, steps = self.active(), []
        for char in value:
            if char in CONTROL:
                steps.append(self.chord([CONTROL[char]]))
            elif ord(char) < 0x20 or ord(char) == 0x7F:
                raise ValueError("Opensky can't type control characters.")
            elif char in layout.characters:
                steps.append(self.chord([char]))
            else:
                return None
        # Caps Lock would turn the letters around.
        if self.source.locked & CAPS_LOCK and value.upper() != value.lower():
            return None
        return steps

    def chord(self, keys):
        """Keycodes to hold down together, in this order."""
        layout, codes = self.active(), []
        for key in keys:
            shifted = False
            if not isinstance(key, str):
                code = layout.keys.get(key)
            elif key in layout.characters:
                code, shifted = layout.characters[key]
            else:
                # Apps match Ctrl + C by position when a layout has no Latin letters.
                code = self.latin(key)
            shift = layout.keys.get(SHIFT)
            if code is None or (shifted and shift is None):
                raise RuntimeError(LAYOUT_ERROR)
            if shifted and shift not in codes:
                codes.append(shift)
            codes.append(code)
        return [(code, True) for code in codes]
