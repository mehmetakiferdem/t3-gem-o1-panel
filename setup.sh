#!/bin/bash
# T3 Gemstone O1 kontrol panelini, kartın kendi üzerinde, tek komutla kurar:
#   sudo apt-get update && sudo apt-get install -y git
#   git clone https://github.com/mehmetakiferdem/t3-gem-o1-panel
#   cd t3-gem-o1-panel && sudo ./setup.sh
#
# Yaptıkları:
#   1. Ekran için gereken paketleri kurar (cage, WebKit). Paketler zaten kuruluysa internet gerekmez.
#   2. Paneli ~gemstone/gemstone-panel klasörüne kopyalar ve servis olarak kurar (port 8080).
#   3. Waveshare 7" DSI ekranın düzeltilmiş overlay'ini /boot'a koyar ve uEnv.txt'ye ekler.
#   4. Paneli dokunmatik ekranda tam ekran açan kiosk servisini kurar. Kart açılınca panel şifre sormadan
#      ekranda açılır. Masaüstü imajında masaüstü giriş ekranı kapatılır (ekranı kiosk kullanır).
#
# Seçenekler:
#   --ekransiz      Yalnızca web paneli kur (3. ve 4. adımları atla, masaüstüne dokunma).
#   --overlay-yok   Overlay'e dokunma (ekran zaten çalışıyorsa).
#
# Kurulum bitip "Tamam" yazana kadar kartın gücünü kesme.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")" && pwd)
PANEL_USER=gemstone
DIR=/home/$PANEL_USER/gemstone-panel
OVERLAY=k3-am67a-t3-gem-o1-dsi-waveshare-7inch-panel-fix.dtbo
STOCK_OVERLAY=k3-am67a-t3-gem-o1-dsi-waveshare-7inch-panel.dtbo
UENV=/boot/uEnv.txt
# xwayland: the cage in Ubuntu 22.04 (0.1.4) will not start without it
PKGS=(cage xwayland seatd curl python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1 fonts-dejavu-core libgl1-mesa-dri)

EKRAN=1
OVERLAY_KUR=1
for a in "$@"; do
    case "$a" in
        --ekransiz) EKRAN=0 ;;
        --overlay-yok) OVERLAY_KUR=0 ;;
        -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
        *) echo "Bilinmeyen seçenek: $a" >&2; exit 2 ;;
    esac
done

adim() { echo; echo "==> $*"; }

if [ "$(id -u)" -ne 0 ]; then
    echo "sudo ile çalıştır: sudo $0 $*" >&2
    exit 1
fi
if [ "$(uname -m)" != aarch64 ]; then
    echo "Bu betik kartın üzerinde çalışır (aarch64). Bilgisayardan kurmak için: sh deploy/yeni-karta-kur.sh" >&2
    exit 1
fi
if ! id "$PANEL_USER" >/dev/null 2>&1; then
    echo "Kartta '$PANEL_USER' kullanıcısı yok. Panel bu kullanıcıyla çalışır." >&2
    exit 1
fi

# ---------------------------------------------------------------- 1. paketler
if [ "$EKRAN" = 1 ]; then
    adim "1/4 Paketler"
    eksik=()
    for p in "${PKGS[@]}"; do
        dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q "install ok installed" || eksik+=("$p")
    done
    if [ "${#eksik[@]}" -eq 0 ]; then
        echo "Hepsi zaten kurulu."
    else
        echo "Kurulacak: ${eksik[*]}"
        if ! apt-get update; then
            echo "apt-get update başarısız. Kartın internete bağlı olduğundan ve saatinin doğru olduğundan emin ol." >&2
            exit 1
        fi
        DEBIAN_FRONTEND=noninteractive apt-get install -y "${eksik[@]}"
    fi
else
    adim "1/4 Paketler: --ekransiz, atlandı"
fi

# ---------------------------------------------------------------- 2. panel
adim "2/4 Panel dosyaları $DIR klasörüne kopyalanıyor"
install -d -o "$PANEL_USER" -g "$PANEL_USER" "$DIR"
install -o "$PANEL_USER" -g "$PANEL_USER" -m 0644 \
    "$ROOT/web/panel.py" "$ROOT/web/camera.py" "$ROOT/web/deviceinfo.py" \
    "$ROOT/deploy/gemstone-panel.service" "$ROOT/deploy/70-gemstone-leds.rules" "$DIR/"
install -o "$PANEL_USER" -g "$PANEL_USER" -m 0755 \
    "$ROOT/build/gemstone-sensord" "$ROOT/deploy/install.sh" "$ROOT/kiosk/kiosk.py" "$DIR/"
rm -rf "$DIR/static"
cp -r "$ROOT/web/static" "$DIR/static"
chown -R "$PANEL_USER:$PANEL_USER" "$DIR/static"
# the root fs is btrfs: unsynced files come back empty after a power cut, and an empty unit file reads as masked
sync

"$DIR/install.sh"

if [ "$EKRAN" = 0 ]; then
    adim "3/4 ve 4/4: --ekransiz, atlandı"
    echo
    sync
    echo "Tamam. Panel: http://$(hostname -I | awk '{print $1}'):8080"
    exit 0
fi

# ---------------------------------------------------------------- 3. overlay
YENIDEN_BASLAT=0
if [ "$OVERLAY_KUR" = 1 ]; then
    adim "3/4 Waveshare 7\" ekran overlay'i"
    if [ ! -f "$UENV" ] || [ ! -d /boot/overlays ]; then
        echo "$UENV ya da /boot/overlays yok; overlay kurulmadı. Ekranı elle ayarlaman gerekebilir." >&2
    else
        if ! cmp -s "$ROOT/overlay/$OVERLAY" "/boot/overlays/$OVERLAY"; then
            install -m 0755 "$ROOT/overlay/$OVERLAY" "/boot/overlays/$OVERLAY"
            YENIDEN_BASLAT=1
        fi
        if grep -qE "^overlays=.*\b$OVERLAY\b" "$UENV"; then
            echo "uEnv.txt'de zaten var."
        else
            yedek="$UENV.bak-$(date +%Y%m%d-%H%M%S)"
            cp "$UENV" "$yedek"
            echo "Yedek: $yedek"
            # the stock overlay points the touch controller at the wrong I2C bus: replace it
            sed -i -E "/^overlays=/ s/(^|[= ])$STOCK_OVERLAY( |$)/\1\2/" "$UENV"
            if grep -q '^overlays=' "$UENV"; then
                sed -i -E "/^overlays=/ { s/$/ $OVERLAY/; s/^overlays= +/overlays=/; s/  +/ /g }" "$UENV"
            else
                echo "overlays=$OVERLAY" >> "$UENV"
            fi
            grep '^overlays=' "$UENV"
            YENIDEN_BASLAT=1
        fi
    fi
else
    adim "3/4 Overlay: --overlay-yok, atlandı"
fi

# ---------------------------------------------------------------- 4. kiosk
adim "4/4 Dokunmatik ekran kiosk servisi"
# Desktop image: a display manager (gdm3, lightdm...) holds the screen and asks for a password.
# The kiosk takes the screen instead; the desktop can be brought back (see README).
dm=""
if [ -L /etc/systemd/system/display-manager.service ]; then
    dm=$(basename "$(readlink -f /etc/systemd/system/display-manager.service)")
fi
if [ -n "$dm" ] && [ "$dm" != gemstone-kiosk.service ]; then
    echo "Masaüstü giriş ekranı ($dm) kapatılıyor; ekranı panel kullanacak."
    systemctl disable "$dm" || true
    rm -f /etc/systemd/system/display-manager.service
    systemctl set-default multi-user.target
    # stopping it here would end a desktop session the script may be running in: takes effect at reboot
    YENIDEN_BASLAT=1
fi
install -m 0644 "$ROOT/kiosk/gemstone-kiosk.service" /etc/systemd/system/gemstone-kiosk.service
systemctl daemon-reload
systemctl enable gemstone-kiosk.service
# The kiosk takes tty1 (screen and keyboard). If someone is logged in there, maybe running this very
# script on the board's own screen, starting it now would hang up their terminal: leave it for the reboot.
# (While the kiosk runs, the tty1 entry in who is its own session: restarting it is fine.)
if [ "$YENIDEN_BASLAT" = 0 ] && ! systemctl -q is-active gemstone-kiosk.service && who | awk '{print $2}' | grep -qx tty1; then
    echo "Kartın ekranında (tty1) açık bir oturum var; kiosk şimdi başlatılmadı, yeniden başlatınca açılır."
    YENIDEN_BASLAT=1
fi
if [ "$YENIDEN_BASLAT" = 0 ]; then
    systemctl restart gemstone-kiosk.service
    sleep 2
    systemctl --no-pager --lines=3 status gemstone-kiosk.service || true
fi
sync

echo
echo "Tamam. Panel: http://$(hostname -I | awk '{print $1}'):8080"
if [ "$YENIDEN_BASLAT" = 1 ]; then
    echo "Kartı yeniden başlat: sudo reboot   (gücü kesme). Panel açılışta ekranda şifresiz açılır."
fi
