"""Role-only X11 checks without a display or an accessibility dependency."""
from pathlib import Path
from types import SimpleNamespace
import runpy
import time
import unittest


check = runpy.run_path(str(Path(__file__).parents[1] / 'scripts/x11/document_focus.py'))['_check']


class Node:
    def __init__(self, role, flags='', *children):
        self.role, self.flags, self.children = role, flags.split(), children

    def get_role(self):
        return self.role

    def get_state_set(self):
        return SimpleNamespace(contains=self.flags.__contains__)

    def get_child_count(self):
        return len(self.children)

    def get_child_at_index(self, i):
        return self.children[i]

    def get_process_id(self):
        return 32

    def clear_cache(self):
        pass


class FocusChecks(unittest.TestCase):
    def setUp(self):
        self.edit = Node('TEXT', 'VISIBLE SHOWING ENABLED FOCUSED EDITABLE MULTI_LINE')
        self.frame = Node('FRAME', 'ACTIVE VISIBLE SHOWING ENABLED', self.edit)
        self.app = Node('APP', '', self.frame)
        self.desktop = Node('DESKTOP', '', self.app)
        tags = 'TEXT FRAME ACTIVE SHOWING ENABLED VISIBLE FOCUSED MULTI_LINE EDITABLE DEFUNCT'.split()
        keys = SimpleNamespace(**{k: k for k in tags})
        self.api = SimpleNamespace(get_desktop=lambda _: self.desktop, StateType=keys, Role=keys)

    def accepted(self, pid=32):
        return check(self.api, pid, time.monotonic() + 1)

    def test_editor_only(self):
        self.assertTrue(self.accepted())
        self.assertFalse(self.accepted(42))
        for flag in self.edit.flags[:]:
            self.edit.flags.remove(flag)
            self.assertFalse(self.accepted())
            self.edit.flags.append(flag)
        self.edit.role = 'PASSWORD_TEXT'
        self.assertFalse(self.accepted())

    def test_ambiguous_focus_and_dialog(self):
        self.frame.children = (self.edit, self.edit)
        self.assertFalse(self.accepted())
        self.frame.children = (self.edit,)
        self.app.children = (self.frame, Node('DIALOG'))
        self.assertFalse(self.accepted())
        self.app.children = (self.frame,)
        self.frame.flags.remove('ACTIVE')
        self.assertFalse(self.accepted())

    def test_incomplete_or_expired_observation(self):
        with self.assertRaises(TimeoutError):
            check(self.api, 32, time.monotonic() - 1)
        self.frame.children = (self.edit,) * 321
        with self.assertRaises(ValueError):
            self.accepted()
