#!/bin/sh
# FD_GUEST must be an operator-provided, pinned SSH launcher accepting a
# single, fixed remote command. No action arguments are shell-interpolated.
set -eu
case "${FD_GUEST:?Set FD_GUEST to the pinned guest launcher}" in /*) ;; *) exit 2;; esac
if [ "$#" = 3 ] && [ "$1" = isolated ] && [ "$2" = --x11 ] && [ "$3" = --rtc ]; then
  exec "$FD_GUEST" 'sudo -n -Hu fdtrial env DISPLAY=:0 /usr/bin/python3 /home/fdtrial/bench/surface.py --rtc'
elif [ "$#" = 2 ] && [ "$1" = --pixel-input ] && [ "$2" = isolated ]; then
  exec "$FD_GUEST" 'sudo -n -Hu fdtrial env DISPLAY=:0 /usr/bin/python3 /home/fdtrial/bench/surface.py --input'
elif [ "$#" = 2 ] && [ "$1" = --document-input ] && [ "$2" = isolated ]; then
  exec "$FD_GUEST" 'sudo -n -Hu fdtrial env DISPLAY=:0 XDG_RUNTIME_DIR=/run/fdtrial DBUS_SESSION_BUS_ADDRESS=unix:path=/run/fdtrial/bus /usr/bin/python3 /home/fdtrial/bench/surface.py --document-input'
elif [ "$#" = 2 ] && [ "$1" = --snapshot ] && [ "$2" = isolated ]; then
  exec "$FD_GUEST" 'sudo -n -Hu fdtrial env DISPLAY=:0 /usr/bin/python3 /home/fdtrial/bench/surface.py --snapshot'
fi
exit 2
