#!/bin/sh
# Installs the panel as a system service on the board. Run once with sudo:
#   sudo ~/gemstone-panel/install.sh
set -eu

DIR=/home/gemstone/gemstone-panel
UNIT=/etc/systemd/system/gemstone-panel.service

if [ "$(id -u)" -ne 0 ]; then
    echo "Run with sudo: sudo $0" >&2
    exit 1
fi

for f in panel.py camera.py deviceinfo.py gemstone-sensord static/index.html static/app.js static/style.css gemstone-panel.service 70-gemstone-leds.rules; do
    [ -e "$DIR/$f" ] || { echo "missing $DIR/$f" >&2; exit 1; }
done

chmod 755 "$DIR/gemstone-sensord"
install -m 0644 "$DIR/gemstone-panel.service" "$UNIT"

# let the panel switch the red/green user LEDs (group gpio)
install -m 0644 "$DIR/70-gemstone-leds.rules" /etc/udev/rules.d/70-gemstone-leds.rules
udevadm control --reload
udevadm trigger --subsystem-match=leds --action=change

# a copy started by hand would hold the port
pkill -u gemstone -f "^python3 panel.py" 2>/dev/null || true

systemctl daemon-reload
systemctl enable gemstone-panel.service
systemctl restart gemstone-panel.service
sleep 2
systemctl --no-pager --lines=3 status gemstone-panel.service || true
echo
echo "Panel: http://$(hostname -I | awk '{print $1}'):8080"
