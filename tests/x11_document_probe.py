"""Actuator control only. Never use this as a model attempt."""
import sys
import time

import x11_transfer as lab


def probe(folder, state):
    seat, grant, editor, path, *_ = lab.prepare(
        folder, state, '0f9c94a8715fb54e', native=True, editor_app=sys.argv[1])

    def send(stamp, **action):
        return seat.input(dict(action, seen=lab.now(), stamp=stamp))

    def press(chord):
        lab.fixture.call('key', chord)
        time.sleep(.4)

    source = seat.check()[1]
    assert not seat.document_focused(source)
    assert not send(source, action='type', text='wrong')
    press('alt+Tab')
    active, stamp, _ = seat.check()
    assert active == editor and seat.document_focused(stamp)
    assert not send(source, action='type', text='stale')
    # Simulate a takeover between approval and submission. Editors can
    # implement Find as a control in the same client or as a new dialog.
    press('ctrl+f')
    try:
        assert seat.check()[1] == stamp
        assert not seat.document_focused(stamp)
        assert send(stamp, action='type', text='wrong') is False
        assert send(stamp, action='key', key='ctrl+s') is False
        variant = 'same-client'
    except PermissionError:
        variant = 'window-change'
    press('Escape')
    assert seat.document_focused(stamp)
    assert send(stamp, action='type', text='probe') is True
    time.sleep(.25)
    assert send(stamp, action='key', key='ctrl+s') is True
    time.sleep(.4)
    grant.unlink()
    assert path.read_bytes() in (b'probe', b'probe\n')
    print(sys.argv[1], variant, 'recovered, saved and independently verified')


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('run without -O')
    lab.main(probe)
