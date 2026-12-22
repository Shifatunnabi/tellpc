"""Return a window identity only when AT-SPI reports one active window."""
import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi

active = []
for app in Atspi.get_desktop(0):
    for window in app:
        if window.get_state_set().contains(Atspi.StateType.ACTIVE):
            active.append((app.get_process_id(), window.path))

if len(active) == 1 and active[0][0] and active[0][1]:
    print(*active[0])
