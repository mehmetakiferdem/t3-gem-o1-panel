#!/bin/sh
# Gemstone panelini USB-C ile bağlı bir T3 Gemstone O1 kartına kurar.
# Linux ya da macOS bilgisayarda, paketin kök klasöründen çalıştır:
#   sh deploy/yeni-karta-kur.sh
# Kartın şifresini en fazla iki kez sorar: biri SSH anahtarı için, biri sudo için.
set -eu

HOST=${GEMSTONE_HOST:-192.168.7.2}
USER_ON_BOARD=${GEMSTONE_USER:-gemstone}
TARGET="$USER_ON_BOARD@$HOST"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
KEY="$HOME/.ssh/id_ed25519"

echo "1/5 Kart aranıyor ($HOST)..."
i=0
until ping -c 1 -W 2 "$HOST" >/dev/null 2>&1; do
    i=$((i + 1))
    if [ "$i" -ge 30 ]; then
        echo "Kart görünmüyor. Veri taşıyan bir USB-C kablo kullandığından ve kartın açık olduğundan emin ol." >&2
        exit 1
    fi
    sleep 2
done

echo "2/5 Bu adresteki eski kartın SSH kimliği siliniyor (yeni kart farklı kimlikle gelir)..."
ssh-keygen -R "$HOST" >/dev/null 2>&1 || true

echo "3/5 Şifresiz giriş anahtarı karta kopyalanıyor (kartın şifresini sorar)..."
if [ ! -f "$KEY.pub" ]; then
    mkdir -p "$HOME/.ssh"
    ssh-keygen -t ed25519 -N "" -f "$KEY" >/dev/null
fi
ssh-copy-id -o StrictHostKeyChecking=accept-new -i "$KEY.pub" "$TARGET"

echo "4/5 Panel dosyaları kopyalanıyor..."
ssh "$TARGET" 'mkdir -p ~/gemstone-panel'
scp -q "$ROOT/web/panel.py" "$ROOT/web/camera.py" "$ROOT/web/deviceinfo.py" "$ROOT/build/gemstone-sensord" \
    "$ROOT/deploy/gemstone-panel.service" "$ROOT/deploy/install.sh" "$ROOT/deploy/70-gemstone-leds.rules" \
    "$TARGET:gemstone-panel/"
# whole folder at once (works with both the old scp protocol and the newer SFTP mode)
(cd "$ROOT/web" && tar -cf - static) | ssh "$TARGET" 'tar -xf - -C ~/gemstone-panel 2>/dev/null'
ssh "$TARGET" 'chmod 755 ~/gemstone-panel/install.sh ~/gemstone-panel/gemstone-sensord'

echo "5/5 Panel servis olarak kuruluyor (kartın şifresini sorar)..."
ssh -t "$TARGET" 'sudo ~/gemstone-panel/install.sh'

echo
echo "Tamam. Panel: http://$HOST:8080"
