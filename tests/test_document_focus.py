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


class DocumentEvidence(unittest.TestCase):
    def test_matched_inputs_and_independent_file_scores(self):
        from collections import defaultdict
        import csv
        import hashlib
        import random
        root = Path(__file__).resolve().parents[1]
        cities = runpy.run_path(str(root / 'scripts/x11/fixture.py'))['CITIES']
        digest = lambda s: hashlib.sha256(s.encode()).hexdigest()
        pairs = defaultdict(list)
        with (root / 'benchmarks/document-control.csv').open(encoding='utf8') as f:
            for row in csv.DictReader(f):
                pairs[row['pair']].append(row)
                rng = random.Random(row['seed'])
                labels = rng.sample(cities, len(cities))
                codes = rng.sample(range(10000, 100000), len(cities))
                requested = [row['city'], row['second']]
                value = '-'.join(str(codes[labels.index(k)]) for k in requested if k)
                self.assertEqual(row['expected'], digest(value))
                self.assertEqual(int(row['exact']), row['final'] in [digest(value), digest(value+'\n')])
                steps = row['posts'].split()
                self.assertLessEqual(len(steps), 8)
                self.assertEqual(len(row['active']), 1 + len([s for s in steps if s not in ('DONE','FAIL')]))
                self.assertEqual(len(row['typed_match']), steps.count('TYPING'))
                if row['arm'] == 'keyboard':
                    self.assertNotIn('CLICK', steps)
                if row['arm'] != 'scoped':
                    self.assertGreaterEqual(row['role'].count('1'), steps.count('TYPING'))
                    for i, action in enumerate(steps):
                        if action in ('TYPING', 'ctrl+s', 'ctrl+a', 'ctrl+z', 'backspace'):
                            self.assertEqual(row['active'][i], '1')
        self.assertEqual(len(pairs), 20)
        for trials in pairs.values():
            self.assertCountEqual([r['arm'] for r in trials], ['scoped', 'native', 'keyboard'])
            for key in ('seed', 'editor', 'front', 'city', 'second', 'initial', 'expected'):
                self.assertEqual(len({r[key] for r in trials}), 1, key)

    def test_voice_evidence_keeps_file_and_finish_separate(self):
        from collections import defaultdict
        import csv
        import random
        root = Path(__file__).resolve().parents[1]
        cities = runpy.run_path(str(root / 'scripts/x11/fixture.py'))['CITIES']
        trials = defaultdict(list)
        with (root / 'benchmarks/document-voice.csv').open(encoding='utf8') as f:
            for r in csv.DictReader(f):
                trials[r['seed']].append(r['arm'])
                labels = random.Random(r['seed']).sample(cities, len(cities))
                self.assertEqual(labels.index('杭州') + 1, int(r['row']))
                self.assertEqual(int(r['done']), int(r['verified']) and int(r['requested']))
                if int(r['verified']):
                    self.assertEqual((r['saved'], r['exact']), ('1', '1'))
                    self.assertIn('type', r['posted'].split())
                    self.assertTrue(r['save_ms'])
                    self.assertEqual(r['frames'], r['accepted'])
                self.assertEqual(r['other_planners'], '0')
                if r['arm'] == 'quiet':
                    self.assertEqual((r['speech_packets'], r['listen_units']), ('0', '96'))
                if r['arm'] != 'pixels':
                    self.assertNotIn('click', r['posted'].split())
        self.assertEqual(len(trials), 5)
        for arms in trials.values():
            self.assertCountEqual(arms, ['voice', 'pixels', 'quiet'])
