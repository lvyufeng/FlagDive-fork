from pathlib import Path
import runpy
import unittest

surface = runpy.run_path(str(Path(__file__).parents[1] / "scripts/x11/surface.py"))


class X11GuardTests(unittest.TestCase):
    def load_rows(self, name):
        import csv
        filename = Path(__file__).parents[1] / 'benchmarks' / name
        with filename.open(encoding='utf-8') as stream:
            return list(csv.DictReader(stream))

    def verify_files(self, rows):
        import hashlib
        import random
        cities = runpy.run_path(str(Path(__file__).parents[1] / 'scripts' / 'x11' / 'fixture.py'))['CITIES']
        digest = lambda text: hashlib.sha256(text.encode()).hexdigest()
        for row in rows:
            self.assertRegex(row['initial'], r'^[0-9a-f]{64}$')
            self.assertRegex(row['final'], r'^[0-9a-f]{64}$')
            rng = random.Random(row['seed'])
            labels = rng.sample(cities, len(cities))
            codes = rng.sample(range(10000, 100000), len(cities))
            wanted = str(codes[labels.index(row['city'])])
            self.assertEqual(digest(wanted), row['expected'])
            exact = row['final'] in [digest(wanted), digest(wanted + '\n')]
            self.assertEqual(int(row['exact']), int(exact))
            if exact:
                self.assertIn(int(row['size']), [5, 6])
            if not int(row['size']):
                self.assertEqual(row['final'], digest(''))
            self.assertEqual(int(row['calls']) + int(row['invalid']), int(row['applied']))
            posts = row['posts'].split()
            self.assertLessEqual(len(posts), 8)
            self.assertEqual(bool(set(posts) - {'WAIT', 'DONE', 'FAIL'}), bool(row['first_ms']))
            if row['first_ms']:
                self.assertLessEqual(int(row['first_ms']), int(row['elapsed_ms']))
            if row['change_ms']:
                self.assertTrue(int(row['first_ms']) <= int(row['change_ms']) <= int(row['elapsed_ms']))

    def test_scoped_field_diagnostics(self):
        rows = self.load_rows("focus-scope.csv")
        self.verify_files(rows)
        self.assertEqual(len(rows), 60)
        conditions = [("ordinary", "resume"), ("ordinary", "scoped"), ("yield", "scoped")]
        for n, row in enumerate(rows):
            self.assertEqual((row["service"], row["arm"]), conditions[n // 20])
            self.assertEqual(int(row["pair"]), n % 20)
            self.assertEqual(int(row["wire"]), int(row["wire_applied"]) + int(row["retired"]))
            self.assertLessEqual(int(row["restores"]), int(row["scopes"]))
            self.assertLessEqual(int(row["scopes"]), int(row["agree"]))
            if row["service"] == "ordinary":
                for k in ("seed", "city", "initial", "expected"):
                    self.assertEqual(row[k], rows[n % 20][k])
                self.assertFalse(row["active"] or row["fields"])
                continue
            steps = [p for p in row["posts"].split() if p not in ("FAIL", "DONE")]
            self.assertEqual(len(steps) + 1, len(row["active"]))
            self.assertRegex(row["active"], "^0[01]*$")
            fields = row["fields"].split()
            self.assertEqual(len(fields), int(row["reads"]))
            agrees = 0
            for entry in fields:
                step, purpose, role, calls, valid = entry.split("/")
                self.assertTrue(0 <= int(step) <= len(steps))
                if valid != "1" or calls != "1":
                    self.assertEqual(role, "none")
                agrees += purpose == role
            self.assertEqual(agrees, int(row["agree"]))
        for r in self.load_rows("focus-replay.csv"):
            old = rows[20+int(r["pair"])]
            for k in ("initial", "seed"):
                self.assertEqual(old[k], r[k])
            self.assertIn(r["editor"], ("0", "1"))

    def test_focus_controls_change_only_the_reader(self):
        controls = self.load_rows("focus-controls.csv") + self.load_rows("focus-one.csv")
        images = {}
        observations = set()
        for r in controls:
            key = (int(r["pair"]), r["control"])
            self.assertRegex(r["digest"], "^[a-f0-9]{64}$")
            pair = (r["seed"], r["digest"])
            self.assertEqual(images.setdefault(key, pair), pair)
            observations.add((*key, int(r["slices"])))
        self.assertEqual(len(observations), len(controls))
        self.assertEqual(len({v[1] for v in images.values()}), 20)
        self.assertEqual(observations, {(i, kind, n) for i in range(10)
                         for kind in ("source", "document") for n in (1, 4, 9)})
        for file in ("focus-prompt.csv", "focus-compact.csv"):
            seen = set()
            for r in self.load_rows(file):
                key = (int(r["pair"]), r["control"])
                self.assertNotIn(key, seen)
                self.assertEqual(images[key], (r["seed"], r["digest"]))
                self.assertEqual(int(r["slices"]), 4)
                seen.add(key)
            self.assertEqual(seen, set(images))

    def test_transfer_rows_match_the_seeded_file_and_grant_boundary(self):
        rows = self.load_rows('x11-transfer.csv')
        self.verify_files(rows)
        self.assertEqual(len(rows), 100)
        self.assertEqual(len(set(r['seed'] for r in rows)), 20)
        for i, row in enumerate(rows):
            posts = row['posts'].split()
            pair = i % 40 // 2 if i < 80 else i - 80
            self.assertEqual(int(row['pair']), pair)
            self.assertEqual(row['scope'], 'broad' if i < 40 else 'seat')
            self.assertEqual(row['mode'], ('base', 'cold')[(i + pair) % 2] if i < 80 else 'review')
            for field in ['seed', 'city', 'expected']:
                self.assertEqual(row[field], rows[2 * pair][field])
            failures = row['failures'].split()
            if row['mode'] == 'review':
                self.assertEqual(len(row['denials'].split()), failures.count('outside_input_grant'))
                self.assertEqual(int(bool(row['withheld'])), failures.count('verify_after_rejected_input'))
                if row['withheld']:
                    self.assertTrue(row['denials'])
                    self.assertTrue(0 <= int(row['withheld']) <= len(posts))
            else:
                self.assertFalse(row['denials'] or row['withheld'])
            if row['recovery']:
                self.assertEqual(row['mode'], 'cold')
                self.assertIn(row['match'], ['0', '1'])
            if row['reopen_ms']:
                self.assertEqual(row['match'], '1')
                self.assertGreaterEqual(int(row['contexts']), 2)
                if row['fresh'] == '0':
                    self.assertFalse(posts)

    def test_feedback_triplets_reconcile_grants_challenges_and_exact_bytes(self):
        original = {r['seed']: r['city'] for r in self.load_rows('x11-transfer.csv')}
        rows = self.load_rows('x11-feedback.csv')
        self.verify_files(rows)
        self.assertEqual(len(rows), 120)
        self.assertEqual(len({r['seed'] for r in rows}), 40)
        self.assertEqual({r['seed'] for r in rows if r['group'] == 'prior'}, set(original))
        for i, row in enumerate(rows):
            self.assertEqual(int(row['index']), i)
            group = rows[i // 3 * 3:i // 3 * 3 + 3]
            self.assertEqual({r['mode'] for r in group}, {'review', 'limits', 'reserve'})
            for key in ('group', 'seed', 'city', 'expected', 'initial'):
                self.assertEqual(len({r[key] for r in group}), 1)
            if row['seed'] in original:
                self.assertEqual(row['group'], 'prior')
                self.assertEqual(row['city'], original[row['seed']])
            else:
                self.assertEqual(row['group'], 'new')
            failures = row['failures'].split()
            self.assertEqual(len(row['denials'].split()), failures.count('outside_input_grant'))
            self.assertEqual(int(bool(row['challenge_step'])), failures.count('verify_after_rejected_input'))
            if row['extra'] == '1':
                self.assertEqual((row['mode'], row['remaining']), ('reserve', '0'))
                self.assertEqual((row['sent'], row['matched']), ('1', '1'))
                self.assertTrue(int(row['next_proposals']) or int(row['next_idle']) or row['stop'])
            if not row['challenge_step']:
                self.assertFalse(row['remaining'] or row['sent'] or row['matched'] or row['after'])
                continue
            posts = row['posts'].split()
            step = int(row['challenge_step'])
            self.assertTrue(0 <= step <= len(posts))
            self.assertEqual(row['after'].split(), posts[step:])
            self.assertGreaterEqual(int(row['next_proposals']), int(row['next_refusals']))
            if row['remaining'] == '0' and row['mode'] != 'reserve':
                self.assertEqual(row['next_proposals'], '0')
                self.assertFalse(row['after'])
            if row['after']:
                self.assertEqual((row['sent'], row['matched']), ('1', '1'))
                self.assertGreater(int(row['next_proposals']), 0)

    def test_keyboard_focus_requires_mapped_descendant_of_current_grant(self):
        from unittest.mock import Mock
        app = surface["Desktop"].__new__(surface["Desktop"])
        app.root, app.d, app.write = Mock(id=1), Mock(), 2
        client, child = Mock(id=2), Mock(id=3)
        for window in (client, child):
            window.get_attributes.return_value.map_state = 2
        child.query_tree.return_value.parent = client
        client.query_tree.return_value.parent = app.root
        focus = app.d.get_input_focus.return_value
        focus.focus = child
        self.assertTrue(app.owns_keyboard(2))
        self.assertFalse(app.owns_keyboard(3))
        child.get_attributes.return_value.map_state = 0
        self.assertFalse(app.owns_keyboard(2))
        for target in (app.root, 0, 1):
            focus.focus = target
            self.assertFalse(app.owns_keyboard(2))


    def test_fixture_requires_document_not_recovery_prompt(self):
        check = runpy.run_path(str(Path(__file__).parents[1] / "scripts/x11/fixture.py"))["check_editor"]
        for title, height, valid in [
            ("Mousepad", 694, False), ("trial.txt - Mousepad", 135, False),
            ("~/bench/example/trial.txt - Mousepad", 694, True),
        ]:
            check.__globals__["call"] = lambda op, *args: (
                title if op == "getwindowname" else f"WIDTH=480\nHEIGHT={height}")
            if valid:
                check(10)
            else:
                with self.assertRaises(RuntimeError):
                    check(10)

    def test_pair_reuses_data_only_and_rejects_injected_fixture_content(self):
        import json
        import tempfile
        material = runpy.run_path(str(Path(__file__).parents[1] / "scripts/x11/fixture.py"))["material"]
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            material.__globals__["ROOT"] = root
            cities, codes = material()
            trial = root / "copy1"
            trial.mkdir()
            path = trial / "material.json"
            path.write_text(json.dumps(dict(cities=cities, codes=codes)))
            self.assertEqual(material("copy1"), (cities, codes))
            with self.assertRaises(ValueError):
                material("../copy1")
            for key, entries in (("cities", ["<script>"] * 5), ("codes", ["12345"] * 5),
                                 ("codes", [10001] * 5)):
                data = dict(cities=cities, codes=codes)
                data[key] = entries
                path.write_text(json.dumps(data))
                with self.assertRaises(ValueError):
                    material("copy1")

    def test_normalized_bounds(self):
        pixel = surface["pixel"]
        self.assertEqual([pixel(x,1024) for x in (0,500,1000)], [0,512,1023])
        for x in (-1,1001,0.25,True,"5"):
            with self.assertRaises(ValueError):
                pixel(x,1024)

    def test_no_stale_or_unbound_input(self):
        allowed = surface["allowed"]
        for action in [dict(action="type",text="1234"),dict(action="key",key="ctrl+s")]:
            c = dict(action,stamp="win",seen=100)
            self.assertTrue(allowed(c,True,"win",600))
            for args in [(False,"win",600),(True,"old",101),(True,"win",601),(True,"win",99)]:
                self.assertFalse(allowed(c,*args))
        for action in [dict(action="type",text="bad\n"),dict(action="key",key="ctrl+v"),
                       dict(action="click",x=True,y=7),dict(action="open",path="/")]:
            self.assertFalse(allowed(dict(action,stamp="win",seen=1),True,"win",100))
        self.assertTrue(allowed(dict(action="key",key="alt+tab",stamp="win",seen=1),False,"win",100))

    def test_persistent_editor_rejects_a_replaced_grant_before_observing(self):
        from unittest.mock import Mock
        app = surface["Desktop"].__new__(surface["Desktop"])
        app.expires = float("inf")
        app._document_grant = b'initial'
        app.grant = Mock()
        app.grant.read_bytes.return_value = b'replacement'
        with self.assertRaisesRegex(PermissionError, 'replaced grant'):
            app.check()

    def test_untrusted_window_order(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        app = surface["Desktop"].__new__(surface["Desktop"])
        app._document_grant = None
        app.expires = float("inf")
        app.grant = Mock()
        app.windows = {1: 10, 2: 20}
        app.active, app.client, app.clients = "active", "stack", "clients"
        props = {"active": SimpleNamespace(value=[1]), "clients": SimpleNamespace(value=[1, 2])}
        app.root = Mock()
        app.root.get_full_property.side_effect = lambda k, _: props.get(k)
        with self.assertRaisesRegex(PermissionError, "stacking"):
            app.check()
        props["clients"].value.append(3)
        with self.assertRaisesRegex(PermissionError, "client list"):
            app.check()
        app.windows = {1: 10}
        props["clients"].value = [1]
        app.d = Mock()
        app.d.create_resource_object.return_value.get_attributes.return_value.map_state = 0
        with self.assertRaisesRegex(PermissionError, "not mapped"):
            app.check()

    def test_capture_rejects_geometry_changes_and_foreign_focus(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        app = surface["Desktop"].__new__(surface["Desktop"])
        app.geometry = SimpleNamespace(width=2, height=2)
        app.d = Mock()
        app.d.get_display_name.return_value = ":99"
        app.check = Mock(return_value=(1, "current", []))
        grab = Mock(return_value=((2, 2), bytes(16)))
        pil = SimpleNamespace(Image=SimpleNamespace(core=SimpleNamespace(grabscreen_x11=grab)))
        with patch.dict("sys.modules", {"PIL": pil}), patch("sys.byteorder", "little"):
            self.assertEqual(app.capture()[1:], ("current", bytes(16)))
            grab.assert_called_once_with(':99')
            grab.return_value = ((1, 4), bytes(16))
            with self.assertRaises(PermissionError):
                app.capture()
            grab.return_value = ((2, 2), bytes(16))
            app.check.side_effect = [(1, "current", []), (2, "other", [])]
            with self.assertRaises(PermissionError):
                app.capture()

    def test_local_change_requires_persistent_contrast_and_clamps_at_edges(self):
        from PIL import Image
        patch, changed = surface["patch"], surface["persistent_change"]
        size = (110, 80)
        def crop(image):
            return patch(image.tobytes("raw", "BGRX"), size, 0, 0)
        blank = Image.new("RGB", size, "white")
        before = crop(blank)
        self.assertEqual(before.size, (33, 33))
        result = blank.copy()
        result.paste("black", (40, 40, 70, 70))
        self.assertFalse(changed(before, crop(result), crop(result)))
        result.paste("blue", (0, 0, 8, 8))
        self.assertFalse(changed(before, crop(result), before))
        self.assertTrue(changed(before, crop(result), crop(result)))
        other = blank.copy()
        other.paste("blue", (12, 12, 20, 20))
        self.assertFalse(changed(before, crop(result), crop(other)))
        self.assertFalse(changed(before, before, before))

    def test_popup_guard_ignores_unmapped_offscreen_and_lower_windows(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        app = surface["Desktop"].__new__(surface["Desktop"])
        top, menu = Mock(id=10), Mock(id=11)
        app.geometry = SimpleNamespace(width=1024, height=768)
        app.window_frame = Mock(return_value=top)
        app.root = Mock()
        stack = app.root.query_tree.return_value
        stack.children = [top, menu]
        flags = menu.get_attributes.return_value
        flags.win_class, flags.map_state, flags.override_redirect = 1, 2, True
        g = menu.get_geometry.return_value
        g.x, g.y, g.width, g.height = 710, 81, 200, 240
        self.assertTrue(app.obstructed(10))
        flags.map_state = 0
        self.assertFalse(app.obstructed(10))
        flags.map_state = 2
        g.x = -300
        self.assertFalse(app.obstructed(10))
        g.x = 710
        stack.children = [menu, top]
        self.assertFalse(app.obstructed(10))
        stack.children = []
        with self.assertRaises(PermissionError):
            app.obstructed(10)


class OwlBoundaryTests(unittest.TestCase):
    def test_sglang_uses_one_image_and_strict_parser(self):
        import os
        import sys
        from unittest.mock import Mock, patch
        locator = runpy.run_path(str(Path(__file__).parents[1] / 'scripts/x11/owl/server.py'))['locator']
        processor, engine = Mock(), Mock()
        processor.apply_chat_template.return_value = "rendered"
        image = object()
        with patch.dict(os.environ), patch.dict(sys.modules, {
            "torch": Mock(inference_mode=lambda: lambda fn: fn),
            "transformers": Mock(AutoProcessor=Mock(from_pretrained=Mock(return_value=processor))),
            "sglang": Mock(Engine=Mock(return_value=engine)),
        }):
            locate = locator(Path.cwd(), "fixed", sglang=True)
            engine.generate.return_value = {"text": "try 100, 200"}
            self.assertIsNone(locate(image, "button"))
            engine.generate.assert_called_once_with(
                prompt="rendered", image_data=[image],
                sampling_params={"temperature": 0, "max_new_tokens": 96})
            self.assertEqual(os.environ["HF_HUB_OFFLINE"], "1")
            self.assertEqual(os.environ["SGLANG_VLM_CACHE_SIZE_MB"], "0")

    def test_no_actions_or_guessed_points_from_grounder(self):
        parse = runpy.run_path(str(Path(__file__).parents[1] / 'scripts/x11/owl/server.py'))['point']
        call = '<tool_call>{"name":"computer_use","arguments":{"action":"left_click","coordinate":[0,1000]}}</tool_call>'
        self.assertEqual(parse(call), [0, 1000])
        self.assertEqual(parse(call.replace('left_click', 'mouse_move')), [0, 1000])
        for bad in [call + call, '0,1000', 'I think ' + call, call.replace('left_click', 'type'),
                    call.replace('0,1000', '1,1001'), call.replace('0,1000', 'false,3'),
                    call.replace('"coordinate"', '"key":"x","coordinate"'),
                    call.replace('"action"', '"action":"type","action"')]:
            self.assertIsNone(parse(bad))

    def test_snapshot_is_grant_bound(self):
        from types import SimpleNamespace
        import base64
        import hashlib
        data = bytes(4 * 3 * 4)
        desk = SimpleNamespace(geometry=SimpleNamespace(width=4, height=3), capture=lambda: (1, 'w', data))
        snapshot = surface['Desktop'].snapshot
        self.assertRaises(PermissionError, snapshot, desk, 'other')
        result = snapshot(desk, 'w')
        self.assertEqual(result['frame'], hashlib.sha256(data).hexdigest())
        self.assertTrue(base64.b64decode(result['png']).startswith(b'\x89PNG'))
