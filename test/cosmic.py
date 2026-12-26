"""Exercise the COSMIC helper against stand-in connections. No desktop is touched."""
import ctypes
import os
import runpy
import socket
import struct
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

gi = Mock()
gi.repository.GLib.IOCondition = Mock(IN=1, HUP=16)
with patch.dict("sys.modules", {"gi": gi, "gi.repository": gi.repository}):
    portal = runpy.run_path(str(Path(__file__).parents[1] / "app/gnome-portal.py"))
cosmic, pipewire = portal["cosmic"], portal["pipewire"]
CTRL = 0xFFE3
IDLE = "ext_idle_notifier_v1"

# The first layout has a and 1 where a US keyboard does. On the second, q is where
# a was and 1 needs Shift. The third has no Latin letters.
KEYMAP = b"""xkb_keymap {
xkb_keycodes { minimum = 8; maximum = 255;
  <ONE> = 10; <CTL> = 37; <A> = 38; <SHF> = 50; <INS> = 118; };
xkb_types {
  type "ONE_LEVEL" { modifiers = none; map[none] = Level1; };
  type "TWO_LEVEL" { modifiers = Shift; map[Shift] = Level2; };
  type "ALPHABETIC" { modifiers = Shift; map[Shift] = Level2; }; };
xkb_compatibility { };
xkb_symbols {
  key <ONE> { [ 1, exclam ], [ ampersand, 1 ], [ 1, exclam ] };
  key <A> { [ a, A ], [ q, Q ], [ Cyrillic_ef, Cyrillic_EF ] };
  key <CTL> { [ Control_L ] }; key <SHF> { [ Shift_L ] };
  key <INS> { [ Insert ] }; };
};
"""


class Stand(threading.Thread):
    """One end of a connection that answers like COSMIC."""

    def __init__(self):
        super().__init__(daemon=True)
        self.ours, self.theirs = socket.socketpair()
        self.problem = None

    def run(self):
        data = b""
        try:
            while True:
                got = self.ours.recv(65536)
                if not got:
                    return
                data += got
                while len(data) >= self.HEADER:
                    target, request, size = self.unpack(data)
                    if len(data) < size:
                        break
                    self.request(target, request, data[self.HEADER : size])
                    data = data[size:]
        except OSError:
            pass
        except Exception as error:
            self.problem = error
            self.ours.close()


class Wayland(Stand):
    """The part of the Wayland socket that says when input arrived."""

    HEADER = 8

    def __init__(self, offers=None):
        super().__init__()
        self.offers = offers or {"wl_seat": 9, IDLE: 2}
        self.objects, self.made, self.asked = {1: "display"}, {}, []
        self.start()

    def unpack(self, data):
        target, head = struct.unpack_from("=II", data)
        return target, head & 0xFFFF, head >> 16

    def event(self, target, event, body=b""):
        head = struct.pack("=II", target, (8 + len(body)) << 16 | event)
        self.ours.sendall(head + body)

    def make(self, number, kind):
        # A real compositor ends the connection if a number is skipped.
        assert number == max(self.objects) + 1, "skipped an object number"
        self.objects[number], self.made[kind] = kind, number

    def request(self, target, request, body):
        kind = self.objects[target]
        self.asked.append((kind, request))
        numbers = struct.unpack("=%dI" % (len(body) // 4), body)
        if (kind, request) == ("display", 0):
            self.make(numbers[0], "callback")
            self.event(numbers[0], 0, struct.pack("=I", 0))
        elif (kind, request) == ("display", 1):
            self.make(numbers[0], "registry")
            for n, (name, version) in enumerate(self.offers.items()):
                about = struct.pack("=I", n) + cosmic.text(name)
                self.event(numbers[0], 0, about + struct.pack("=I", version))
        elif kind == "registry":
            name = list(self.offers)[numbers[0]]
            assert numbers[-2] <= self.offers[name]
            self.make(numbers[-1], name)
        elif kind == IDLE:
            assert numbers[1:] == (cosmic.PAUSE, self.made["wl_seat"])
            self.make(numbers[0], "notice")
        else:
            raise AssertionError((kind, request))

    def idled(self):
        self.event(self.made["notice"], 0)

    def resumed(self):
        self.event(self.made["notice"], 1)


class Ei(Stand):
    """The part of an EI server that Opensky sends input to. Keeps what arrives."""

    HEADER = 16
    FIRST = 0xFF00000000000000
    KEYS, POINTER = FIRST + 10, FIRST + 20

    def __init__(
        self, keymap=KEYMAP, group=0, locked=0, lacks=(), regions=((0, 0, 1),)
    ):
        super().__init__()
        self.keymap, self.group, self.locked = keymap, group, locked
        self.regions, self.got, self.frames = regions, [], 0
        names = [n for n in cosmic.WANTED if n not in lacks]
        self.masks = {name: 1 << n for n, name in enumerate(names)}
        self.names = {self.FIRST + 30 + n: name for n, name in enumerate(names)}
        numbers = {name: number for number, name in self.names.items()}
        self.keyboard = numbers["ei_keyboard"]
        self.awake = set()
        self.event(0, 0, struct.pack("=I", 1))
        self.start()

    def unpack(self, data):
        target, size, request = struct.unpack_from("=QII", data)
        return target, request, size

    def event(self, target, event, body=b"", fds=()):
        head = struct.pack("=QII", target, 16 + len(body), event)
        socket.send_fds(self.ours, [head + body], list(fds))

    def request(self, target, request, body):
        first = self.FIRST
        if target == 0:
            if request == 1:
                self.event(0, 2, struct.pack("=IQI", 1, first, 1))
                self.event(first, 1, struct.pack("=QI", first + 1, 1))
                for name, mask in self.masks.items():
                    about = struct.pack("=Q", mask) + cosmic.text(name)
                    self.event(first + 1, 2, about)
                self.event(first + 1, 3)
        elif target == first and request == 0:
            (number, _) = struct.unpack("=QI", body)
            self.event(number, 0, struct.pack("=Q", 0))
        elif target == first + 1 and request == 1:
            assert struct.unpack("=Q", body)[0] == sum(self.masks.values())
            for device in (self.KEYS, self.POINTER):
                self.add(device)
        elif target in (self.KEYS, self.POINTER):
            if request == 1:
                self.awake.add(target)
            elif request == 3:
                self.frames += 1
        else:
            name = self.names[target]
            device = self.KEYS if name == "ei_keyboard" else self.POINTER
            assert device in self.awake, "input before COSMIC was ready"
            kinds = {"ei_pointer": "ff", "ei_pointer_absolute": "ff", "ei_scroll": "ii"}
            values = struct.unpack("=" + kinds.get(name, "II"), body)
            self.got.append((name[3:], *values))

    def add(self, device):
        self.event(self.FIRST + 1, 4, struct.pack("=QI", device, 1))
        for number, name in self.names.items():
            if (name == "ei_keyboard") == (device == self.KEYS):
                about = struct.pack("=Q", number) + cosmic.text(name)
                self.event(device, 5, about + struct.pack("=I", 1))
        if device == self.KEYS:
            with tempfile.TemporaryFile() as file:
                file.write(self.keymap + b"\0")
                file.flush()
                size = struct.pack("=II", 1, len(self.keymap) + 1)
                self.event(self.keyboard, 1, size, [file.fileno()])
            self.switch(self.group)
        else:
            for x, y, scale in self.regions:
                self.event(device, 4, struct.pack("=IIIIf", x, y, 1920, 1080, scale))
        self.event(device, 6)
        self.event(device, 7, struct.pack("=I", 5))

    def switch(self, group):
        if group is not None:
            state = struct.pack("=5I", 6, 0, self.locked, 0, group)
            self.event(self.keyboard, 3, state)

    def take(self):
        got, self.got = self.got, []
        return got


class Clock:
    now = 100.0

    def __call__(self):
        return self.now


class CosmicTest(unittest.TestCase):
    def ends(self, stand):
        self.addCleanup(lambda: self.assertIsNone(stand.problem))
        self.addCleanup(stand.ours.close)
        self.addCleanup(stand.theirs.close)
        return stand

    def listen(self, **options):
        self.wayland, self.clock = self.ends(Wayland(**options)), Clock()
        return cosmic.Activity(self.wayland.theirs, self.clock)

    def desktop(self, **options):
        self.ei = self.ends(Ei(**options))
        desktop = portal["Desktop"](Mock(), Mock(), True)
        desktop.origin = (0, 0)
        reply, fds = Mock(), Mock()
        reply.unpack.return_value = (0,)
        fds.get.return_value = os.dup(self.ei.theirs.fileno())
        desktop.call = Mock(return_value=(reply, fds))
        desktop.connect()
        self.addCleanup(desktop.input.close)
        self.assertEqual(desktop.call.call_args.args[1], "ConnectToEIS")
        desktop.call.reset_mock()
        desktop.keyboard.latin = {"a": 30}.__getitem__
        return desktop


class ActivityTest(CosmicTest):
    def test_input_after_a_pause_is_noticed_at_once(self):
        activity = self.listen()
        self.clock.now += 0.02
        self.wayland.idled()
        activity.receive(wait=True)
        self.clock.now += 5
        self.assertAlmostEqual(activity.idle(), 5.02)
        self.wayland.resumed()
        activity.receive(wait=True)
        self.assertEqual(activity.idle(), 0)
        # Nothing more arrived, so the last input stays where it was.
        self.clock.now += 0.02
        self.wayland.idled()
        activity.receive(wait=True)
        self.assertAlmostEqual(activity.idle(), 0.02)

    def test_input_that_goes_on_counts_until_its_end(self):
        activity = self.listen()
        self.wayland.resumed()
        activity.receive(wait=True)
        self.clock.now += 1
        self.wayland.idled()
        activity.receive(wait=True)
        self.assertAlmostEqual(activity.idle(), cosmic.PAUSE / 1000)

    def person(self, before, after):
        """Whether Opensky pauses for input this long after its own."""
        activity, judge = self.listen(), portal["Activity"]()
        judge.sent = self.clock.now
        self.clock.now += before
        self.wayland.resumed()
        activity.receive(wait=True)
        self.clock.now += after
        self.wayland.idled()
        activity.receive(wait=True)
        for _ in range(4):
            judge.update(self.clock.now, activity.idle())
            self.clock.now += 0.04
        return judge.active(self.clock.now)

    def test_a_late_notice_about_our_own_input_is_not_the_person(self):
        self.assertFalse(self.person(0, 0.02 + cosmic.LATE / 2))

    def test_a_key_press_by_the_person_pauses_opensky(self):
        self.assertTrue(self.person(1, 0.02))

    def test_input_counts_while_a_video_keeps_the_screen_awake(self):
        self.listen()
        self.assertIn((IDLE, 2), self.wayland.asked)
        self.listen(offers={"wl_seat": 9, IDLE: 1})
        self.assertIn((IDLE, 1), self.wayland.asked)

    def test_it_never_asks_to_share_without_a_way_to_notice_the_person(self):
        wayland = self.ends(Wayland({"wl_seat": 9}))
        desktop = portal["Desktop"](Mock(), Mock(), True)
        desktop.request = Mock()
        with patch.object(cosmic.Activity, "connect", lambda *_: wayland.theirs):
            with self.assertRaisesRegex(RuntimeError, "Update it"):
                desktop.start(None, Mock(), Mock())
        desktop.request.assert_not_called()

    def test_sharing_ends_when_a_connection_does(self):
        desktop = self.desktop()
        heard = gi.repository.GLib.io_add_watch.call_args.args[-1]
        self.assertTrue(heard(0, 0))
        desktop.closed = Mock()
        self.ei.ours.shutdown(socket.SHUT_RDWR)
        self.assertFalse(heard(0, 0))
        desktop.closed.assert_called_once()


class PointerTest(CosmicTest):
    def test_input_goes_straight_to_cosmic_in_order(self):
        # The portal answers before it has passed input on, and can mix it up.
        desktop = self.desktop()
        desktop.node = 7
        desktop.notify("NotifyPointerMotionAbsolute", "(oa{sv}udd)", 7, 30.0, 40.0)
        desktop.notify("NotifyPointerMotion", "(oa{sv}dd)", 1.5, -2.0)
        desktop.notify("NotifyPointerButton", "(oa{sv}iu)", 0x110, 1)
        desktop.notify("NotifyPointerButton", "(oa{sv}iu)", 0x110, 0)
        desktop.scroll({"steps": -3})
        self.assertEqual(
            self.ei.take(),
            [
                ("pointer_absolute", 30, 40),
                ("pointer", 1.5, -2),
                ("button", 0x110, 1),
                ("button", 0x110, 0),
                ("scroll", 0, -360),
            ],
        )
        self.assertEqual(self.ei.frames, 5)
        desktop.call.assert_not_called()

    def test_a_scaled_second_monitor(self):
        desktop = self.desktop(regions=((0, 0, 1), (1920, 0, 2)))
        desktop.input.origin = (1920, 0)
        desktop.notify("NotifyPointerMotionAbsolute", "(oa{sv}udd)", 7, 100.0, 50.0)
        self.assertEqual(self.ei.take(), [("pointer_absolute", 1970, 25)])

    def test_input_is_refused_while_cosmic_is_not_ready(self):
        desktop = self.desktop()
        self.ei.event(self.ei.POINTER, 8, struct.pack("=I", 9))
        desktop.input.settle()
        with self.assertRaisesRegex(RuntimeError, "^Paused"):
            desktop.scroll({"steps": 1})
        self.assertEqual(self.ei.take(), [])

    def test_a_replaced_device_takes_over(self):
        desktop = self.desktop()
        self.ei.event(self.ei.POINTER, 0, struct.pack("=I", 9))
        self.ei.awake.discard(self.ei.POINTER)
        self.ei.add(self.ei.POINTER)
        desktop.input.settle()
        desktop.scroll({"steps": 1})
        self.assertEqual(self.ei.take(), [("scroll", 0, 120)])

    def test_a_version_without_every_kind_of_input_is_too_old(self):
        with self.assertRaisesRegex(RuntimeError, "Update it"):
            self.desktop(lacks=("ei_scroll",))


class KeyboardTest(CosmicTest):
    def setUp(self):
        try:
            ctypes.CDLL("libxkbcommon.so.0")
        except OSError:
            if os.environ.get("OPENSKY_TEST_XVFB") == "1":
                raise
            self.skipTest("needs libxkbcommon")

    def held(self, *codes):
        """Pressed in this order, then let go in the opposite one."""
        down = [("keyboard", code, 1) for code in codes]
        return down + [("keyboard", code, 0) for code in reversed(codes)]

    def test_a_shortcut_holds_its_keys(self):
        desktop = self.desktop()
        desktop.press({"keys": [CTRL, "a"]})
        self.assertEqual(self.ei.take(), self.held(29, 30))
        desktop.paste({})
        self.assertEqual(self.ei.take(), self.held(42, 110))

    def test_keys_follow_the_active_layout(self):
        desktop = self.desktop(group=1)
        desktop.press({"keys": [CTRL, "q"]})
        self.assertEqual(self.ei.take(), self.held(29, 30))
        desktop.press({"keys": [CTRL, "1"]})
        self.assertEqual(self.ei.take(), self.held(29, 42, 2))
        self.ei.switch(0)
        desktop.input.settle()
        desktop.press({"keys": [CTRL, "1"]})
        self.assertEqual(self.ei.take(), self.held(29, 2))

    def test_a_layout_without_latin_letters_uses_their_position(self):
        desktop = self.desktop(group=2)
        desktop.press({"keys": [CTRL, "a"]})
        self.assertEqual(self.ei.take(), self.held(29, 30))

    def test_text_is_typed_on_the_layout_or_left_to_paste(self):
        desktop = self.desktop()
        self.assertEqual(desktop.typable({"text": "aA1!"}), {"typable": True})
        desktop.type({"text": "aA"})
        self.assertEqual(self.ei.take(), self.held(30) + self.held(42, 30))
        self.assertEqual(desktop.typable({"text": "a\u00df"}), {"typable": False})
        for text in ("\x1b", "\x7f"):
            with self.assertRaises(ValueError):
                desktop.type({"text": text})
        self.assertEqual(self.ei.take(), [])

    def test_caps_lock_leaves_letters_to_paste(self):
        desktop = self.desktop(locked=2)
        self.assertEqual(desktop.typable({"text": "a1"}), {"typable": False})
        self.assertEqual(desktop.typable({"text": "1!"}), {"typable": True})

    def test_an_unknown_layout_sends_nothing(self):
        for options in ({"group": None}, {"group": 3}, {"keymap": b"nonsense"}):
            with self.subTest(options):
                desktop = self.desktop(**options)
                for send in (
                    lambda: desktop.press({"keys": [CTRL, "a"]}),
                    lambda: desktop.type({"text": "a"}),
                    lambda: desktop.paste({}),
                ):
                    with self.assertRaisesRegex(RuntimeError, "^Unknown keyboard"):
                        send()
                self.assertEqual(self.ei.take(), [])

    def test_a_key_the_layout_lacks_sends_nothing(self):
        desktop = self.desktop()
        with self.assertRaisesRegex(RuntimeError, "^Unknown keyboard"):
            desktop.press({"keys": [CTRL, 0xFF50]})
        self.assertEqual(self.ei.take(), [])


class PictureTest(unittest.TestCase):
    def test_only_cosmic_is_offered_rgba(self):
        rgba = struct.pack("=I", pipewire.RGBA)

        def offered(*options):
            (offer,) = pipewire.formats(*options)
            # The kinds follow the field, a choice header and the preferred kind.
            at = offer.index(struct.pack("=II", pipewire.VIDEO_FORMAT, 0)) + 8
            size = struct.unpack_from("=I", offer, at)[0]
            return offer[at + 24 : at + 8 + size]

        self.assertNotIn(rgba, offered())
        self.assertIn(rgba, offered(True))

    def test_colors_reach_opensky_in_its_own_order(self):
        desktop = portal["Desktop"](Mock(), Mock(), True)
        row = bytes((1, 2, 3, 4, 5, 6, 7, 8))
        for stride in (8, 12):
            pixels = (row + bytes(stride - 8)) * 2
            desktop.shown = pipewire.Picture(2, 2, stride, pixels, True)
            about, payload = desktop.frame({})
            self.assertEqual(about["format"], "BGRA")
            self.assertEqual(payload, bytes((3, 2, 1, 4, 7, 6, 5, 8)) * 2)
        desktop.shown = pipewire.Picture(2, 2, 8, row * 2)
        self.assertEqual(desktop.frame({})[1], row * 2)


if __name__ == "__main__":
    unittest.main()
