"""Offline transfer operator. Only run inside a fresh xvfb-run seat as a disposable user."""
import base64
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import random
import re
import secrets
import signal
import subprocess
import sys
import tempfile
import time

from PIL import ImageGrab

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts' / 'x11'))
import fixture
from surface import Desktop, now


def material(seed):
    if not re.fullmatch('[0-9a-f]{16}', seed):
        raise ValueError('unknown seed')
    rng = random.Random(seed)
    places = rng.sample(fixture.CITIES, len(fixture.CITIES))
    codes = rng.sample(range(10000, 100000), len(places))
    return places, codes


def screen(seat, audit=None):
    before = seat.check()
    view = ImageGrab.grab(xdisplay=os.environ['DISPLAY'])
    if view.size != (1920, 1080) or seat.check() != before:
        raise ValueError('seat changed')
    buf = BytesIO()
    view.convert('RGB').save(buf, 'JPEG', quality=92)
    if audit is not None:
        audit.append(bool(before[0] == seat.write))
    return before[1], base64.b64encode(buf.getvalue()).decode()


def prepare(folder, state, seed, *, native=False, editor_app='mousepad'):
    places, codes = material(seed)
    source = folder / 'source.html'
    source.write_text(fixture.page(places, codes, False))
    dest = folder / 'trial.txt'
    dest.write_bytes(b'')
    fixture.TRIAL = folder / 'state.json'
    grant = folder / 'grant.json'
    fixture.call('mousemove', 2, 2)
    left, right = (12, 966) if int(seed, 16) % 2 else (966, 12)
    launch = {'mousepad': ['mousepad', '--disable-server'], 'pluma': ['pluma']}[editor_app]
    editor = fixture.launch(state, folder, [*launch, str(dest)], 'editor', right, 920)
    browser = fixture.launch(state, folder, ['chromium', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--disable-sync', '--password-store=basic', '--disable-features=Translate',
        '--proxy-server=http://127.0.0.1:1', '--user-data-dir='+str(folder/'profile'),
        '--app='+source.as_uri()], 'browser', left, 920)
    time.sleep(.75)
    fixture.check_editor(editor)
    if int(fixture.call('getactivewindow')) != browser:
        raise RuntimeError('unexpected launch focus')
    grant.write_text(json.dumps(dict(token=secrets.token_hex(16), windows=state['windows'],
                                     write=editor, expires=time.time()+55)))
    return Desktop(grant, document_only=native), grant, editor, dest, places, codes


def serve(folder, state):
    initial = json.loads(sys.stdin.readline())
    seat, grant, editor, dest, places, codes = prepare(
        folder, state, initial['seed'], native=initial.get('native') is True,
        editor_app=initial.get('editor', 'mousepad'))
    keyboard = initial.get('keyboard') is True
    if initial.get('front') == 'editor':
        fixture.call('windowactivate', '--sync', editor)
        time.sleep(.35)
        if seat.check()[0] != editor:
            raise RuntimeError('unexpected editor focus')
    # Let transient startup notices expire before the paired screenshot.
    # Window audit data stays with the file judge until revocation. The
    # opt-in native result is a separate check of the actual input target.
    time.sleep(2)
    audit = [] if initial.get('audit') is True else None
    stamp, jpeg = screen(seat, audit)
    def send(**data):
        print(json.dumps(data), flush=True)
    refreshed = False
    send(jpeg=jpeg, grant=('keyboard' if keyboard else 'native') if seat.document_only else 'pixels')
    count = 0
    for line in sys.stdin:
        message = json.loads(line)
        if message == {'judge': True}:
            grant.unlink()
            time.sleep(.25)
            data = dest.read_bytes()
            send(final=sha256(data).hexdigest(), size=len(data), count=count,
                 keys=places, codes=codes, **({'writable': audit} if audit is not None else {}))
            return
        if seat.document_only and message == {'focus': True}:
            send(content=seat.document_focused(stamp) if screen(seat) == (stamp, jpeg) else None)
            continue
        if seat.document_only and message == {'refresh': True} and not refreshed:
            refreshed = True
            # Expired grants, a change of window, another keyboard owner or
            # a dialog end the turn. A transient redraw gets one new view.
            current, fresh = screen(seat)
            if current != stamp or seat.obstructed(seat.check()[0]) or (
                    seat.check()[0] == editor and not seat.document_focused(stamp)):
                send(jpeg=None)
                continue
            jpeg = fresh
            send(jpeg=jpeg)
            continue
        if message == {'match': True}:
            send(same=screen(seat) == (stamp, jpeg))
            continue
        command = message['input']
        if not isinstance(command, dict) or set(command) - {'action', 'key', 'x', 'y', 'text'}:
            raise ValueError('unexpected input envelope')
        if keyboard and command.get('action') == 'click':
            send(blocked='seat_veto')
            continue
        if count >= 8 or screen(seat) != (stamp, jpeg):
            send(blocked='stale_or_limit')
            continue
        if command != {'action': 'wait'}:
            switch = command['action'] == 'key' and command.get('key') == 'alt+tab'
            if command['action'] in ('type', 'key') and not switch and seat.check()[0] != editor:
                send(blocked='read_only_window')
                continue
            command = {**command, 'seen': now(), 'stamp': stamp,
                       'requireFocus': command['action'] != 'click' and not switch}
            if seat.input(command) is not True:
                send(blocked='seat_veto')
                continue
        count += 1
        time.sleep(.30)
        stamp, jpeg = screen(seat, audit)
        send(jpeg=jpeg, **(dict(documentFocus=seat.document_focused(stamp)) if seat.document_only else {}))


def main(operation=serve):
    if os.geteuid() == 0 or os.environ.get('USER') != 'fdtrial' or not re.fullmatch(r':[1-9][0-9]{1,3}', os.environ['DISPLAY']):
        raise RuntimeError('dedicated xvfb-run seat required')
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        os.environ.update(HOME=tmp, XDG_CONFIG_HOME=tmp+'/config', XDG_CACHE_HOME=tmp+'/cache',
                          XDG_DATA_HOME=tmp+'/data', GSETTINGS_BACKEND='memory')
        gtk = folder / 'config' / 'gtk-3.0'
        gtk.mkdir(parents=True)
        (gtk/'settings.ini').write_text('[Settings]\ngtk-cursor-blink=false\ngtk-enable-animations=false\n')
        state = dict(groups=[], windows={})
        with subprocess.Popen(['xfwm4', '--compositor=off'], stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as wm:
            try:
                time.sleep(.45)
                operation(folder, state)
            finally:
                for pid in state['groups']:
                    try:
                        if os.getpgid(pid) == pid:
                            os.killpg(pid, signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                wm.terminate()
                time.sleep(.30)


if __name__ == '__main__':
    main()
