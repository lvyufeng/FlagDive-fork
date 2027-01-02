"""Optional role-only check for a grant to one isolated X11 document editor."""
import time


def focused_document(pid):
    # A missing or unresponsive accessibility bus must never downgrade a
    # native grant to a window-only grant. No labels, text or values.
    try:
        import gi
        gi.require_version('Atspi', '2.0')
        from gi.repository import Atspi
        Atspi.init()
        Atspi.set_timeout(120, 250)
        return _check(Atspi, pid, time.monotonic() + .35)
    except Exception:
        return False


def _check(api, pid, deadline):
    budget = 320

    def children(node):
        nonlocal budget
        count = node.get_child_count()
        if not 0 <= count <= budget:
            raise ValueError('incomplete focus evidence')
        budget -= count
        for i in range(count):
            if time.monotonic() >= deadline:
                raise TimeoutError
            yield node.get_child_at_index(i)

    apps = [a for a in children(api.get_desktop(0)) if a.get_process_id() == pid]
    if len(apps) != 1:
        return False
    app = apps[0]
    frames = list(children(app))
    if len(frames) != 1 or frames[0].get_role() != api.Role.FRAME:
        return False
    state = api.StateType
    pending = frames[:]
    found = False
    while pending:
        node = pending.pop()
        node.clear_cache()
        flags = node.get_state_set()
        if flags.contains(state.DEFUNCT):
            return False
        if node is frames[0] and not all(flags.contains(s) for s in
                (state.ACTIVE, state.ENABLED, state.SHOWING, state.VISIBLE)):
            return False
        if flags.contains(state.FOCUSED):
            if found or node.get_role() != api.Role.TEXT or not all(flags.contains(s) for s in
                    (state.SHOWING, state.VISIBLE, state.ENABLED, state.EDITABLE, state.MULTI_LINE)):
                return False
            found = True
        if flags.contains(state.SHOWING) and flags.contains(state.VISIBLE):
            pending.extend(children(node))
    return found and time.monotonic() < deadline
