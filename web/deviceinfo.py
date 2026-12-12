# SPDX-License-Identifier: Apache-2.0
"""Offline identification of things plugged into the board.

- USB: names from the system's usb.ids (part of usbutils, no internet needed) plus a short
  list of boards and adapters common in robotics/maker projects, and the Linux device
  node a program would open (/dev/ttyACM0, /dev/video0, ...).
- CSI camera connectors: reads the chip ID of a camera sensor that is plugged in but has
  no driver enabled yet, so the page can say which setting to turn on.
- The 40-pin header's I2C bus: on request, lists which addresses answer and what usually
  sits at that address.

Motors wired straight to GPIO/PWM pins cannot announce themselves; only a motor driver
that talks USB or I2C can be seen.
"""

from __future__ import annotations

import fcntl
import os
import subprocess
import threading
import time
from pathlib import Path

# --------------------------------------------------------------------------- USB
USB_IDS_PATHS = ("/usr/share/misc/usb.ids", "/var/lib/usbutils/usb.ids", "/usr/share/hwdata/usb.ids")
_usb_ids: dict | None = None
_usb_lock = threading.Lock()


def _load_usb_ids() -> dict:
    """{vid: (vendor, {pid: product})} from usb.ids, parsed once."""
    global _usb_ids
    with _usb_lock:
        if _usb_ids is not None:
            return _usb_ids
        table: dict = {}
        for path in USB_IDS_PATHS:
            try:
                with open(path, encoding="utf-8", errors="replace") as f:
                    vendor = None
                    for line in f:
                        if line.startswith("C "):  # class list follows; vendors are done
                            break
                        if not line.strip() or line.startswith("#"):
                            continue
                        if line[0] != "\t":
                            vid, _, name = line.partition("  ")
                            vendor = vid.strip().lower()
                            table[vendor] = (name.strip(), {})
                        elif line[1] != "\t" and vendor:
                            pid, _, name = line.strip().partition("  ")
                            table[vendor][1][pid.lower()] = name.strip()
                break
            except OSError:
                continue
        _usb_ids = table
        return table


# Boards and adapters people plug in for robots and projects. "what" is shown as a hint.
KNOWN_USB = {
    "2341": ("Arduino", "Arduino kartı (mikrodenetleyici). Motorları, sensörleri ya da ışıkları yöneten kart olabilir."),
    "2a03": ("Arduino", "Arduino kartı (mikrodenetleyici)."),
    "1b4f": ("SparkFun", "SparkFun mikrodenetleyici kartı."),
    "239a": ("Adafruit", "Adafruit mikrodenetleyici kartı."),
    "2e8a": ("Raspberry Pi", "Raspberry Pi Pico (RP2040) mikrodenetleyici kartı."),
    "303a": ("Espressif", "ESP32 kartı (Wi-Fi'li mikrodenetleyici)."),
    "1a86:7523": ("WCH CH340", "USB-seri dönüştürücü (CH340). Çoğunlukla Arduino klonu, ESP kartı ya da motor sürücü kartı."),
    "1a86:55d4": ("WCH CH9102", "USB-seri dönüştürücü (CH9102). Çoğunlukla ESP32 kartı."),
    "10c4:ea60": ("Silicon Labs CP210x", "USB-seri dönüştürücü (CP210x). ESP32 kartı, lidar ya da GPS olabilir."),
    "0403:6001": ("FTDI", "USB-seri dönüştürücü (FTDI). Seri haberleşen motor sürücü, GPS ya da mikrodenetleyici olabilir."),
    "0403:6014": ("FTDI", "USB-seri dönüştürücü (FTDI FT232H). Dynamixel U2D2 gibi servo motor bağdaştırıcıları bunu kullanır."),
    "0403:6015": ("FTDI", "USB-seri dönüştürücü (FTDI)."),
    "067b:2303": ("Prolific", "USB-seri dönüştürücü (PL2303)."),
    "0483:5740": ("STMicroelectronics", "STM32 mikrodenetleyici (sanal seri port). Uçuş kontrolcüsü ya da motor sürücü olabilir."),
    "26ac": ("3D Robotics", "Pixhawk / PX4 uçuş kontrolcüsü."),
    "2dae": ("CubePilot", "Cube uçuş kontrolcüsü."),
    "1209:5740": ("ArduPilot", "ArduPilot uçuş kontrolcüsü."),
    "1209:0d32": ("ODrive", "ODrive motor kontrolcüsü."),
    "16d0:0753": ("Digistump", "Digispark mikrodenetleyici kartı."),
    "1546": ("u-blox", "GPS alıcısı (u-blox)."),
    "8086:0b07": ("Intel", "Intel RealSense derinlik kamerası."),
    "8086:0b3a": ("Intel", "Intel RealSense D435i derinlik kamerası."),
    "8086:0b5c": ("Intel", "Intel RealSense D455 derinlik kamerası."),
    "2bc5": ("Orbbec", "Orbbec derinlik kamerası."),
    "04d8:000a": ("Microchip", "Microchip USB-seri aygıt."),
}

CLASS_HINT = {
    0x01: "Ses aygıtı (mikrofon, hoparlör).",
    0x02: "Seri haberleşen aygıt: mikrodenetleyici, motor sürücü, GPS ya da modem olabilir.",
    0x03: "Klavye, fare ya da oyun kolu.",
    0x08: "USB bellek ya da disk.",
    0x0E: "USB kamera.",
    0x10: "Ses ve görüntü aygıtı.",
    0xE0: "Kablosuz bağdaştırıcı (Bluetooth ya da Wi-Fi).",
}


def _nodes(d: Path) -> list[str]:
    """Device files Linux created for this USB device (what a program opens)."""
    out = []
    for pat in ("*/tty/tty*", "*/tty*", "*/video4linux/video*", "*/host*/target*/*/block/*", "*/sound/card*"):
        for p in d.glob(pat):
            name = p.name
            if name.startswith(("ttyACM", "ttyUSB", "video", "sd", "card")) and f"/dev/{name}" not in out:
                out.append(f"/dev/{name}" if not name.startswith("card") else f"ses kartı {name[4:]}")
    return sorted(out)


def describe_usb(d: Path, vid: str, pid: str, manufacturer: str, product: str, dev_class: int) -> dict:
    ids = _load_usb_ids()
    vendor_name, products = ids.get(vid, ("", {}))
    known = KNOWN_USB.get(f"{vid}:{pid}") or KNOWN_USB.get(vid)
    name = product or products.get(pid) or (known[0] if known else "") or "USB aygıtı"
    maker = manufacturer or vendor_name or (known[0] if known else "")
    hint = known[1] if known else CLASS_HINT.get(dev_class, "")
    return {"name": name, "maker": maker, "hint": hint, "nodes": _nodes(d)}


# --------------------------------------------------------------------------- CSI cameras
# sensor: (i2c address, chip-id register, expected id, name, overlay suffix)
CSI_PROBES = (
    (0x10, 0x0000, 0x0219, "Raspberry Pi Kamera V2 (Sony IMX219)", "imx219"),
    (0x1A, 0x0016, 0x0477, "Raspberry Pi HQ Kamera (Sony IMX477)", None),
    (0x36, 0x300A, 0x5647, "Raspberry Pi Kamera V1 (OmniVision OV5647)", None),
)


def _bus_of_symbol(symbol: str) -> int | None:
    try:
        target = Path(f"/proc/device-tree/__symbols__/{symbol}").read_bytes().rstrip(b"\0").decode()
    except OSError:
        return None
    for n in Path("/sys/bus/i2c/devices").glob("i2c-*"):
        try:
            if os.path.realpath(n / "of_node").endswith(target):
                return int(n.name[4:])
        except (OSError, ValueError):
            continue
    return None


def probe_csi() -> list[dict]:
    """Camera sensors that answer on a CSI connector's I2C bus but have no driver bound."""
    found = []
    for conn, sym in (("CSI0", "csi0_i2c"), ("CSI1", "dsi0_csi1_i2c")):
        bus = _bus_of_symbol(sym)
        if bus is None:
            continue
        for addr, reg, want, name, overlay in CSI_PROBES:
            if Path(f"/sys/bus/i2c/devices/{bus}-{addr:04x}/driver").exists():
                continue  # driver already bound: listed as a working camera elsewhere
            try:
                r = subprocess.run(["i2ctransfer", "-y", str(bus), f"w2@0x{addr:02x}", f"0x{reg >> 8:02x}",
                                    f"0x{reg & 0xFF:02x}", "r2"], capture_output=True, text=True, timeout=3)
            except (OSError, subprocess.TimeoutExpired):
                return found
            parts = r.stdout.split()
            if r.returncode == 0 and len(parts) == 2 and (int(parts[0], 16) << 8 | int(parts[1], 16)) == want:
                ov = f"k3-am67a-t3-gem-o1-{conn.lower()}-{overlay}.dtbo" if overlay else None
                if ov and not Path(f"/boot/overlays/{ov}").exists():
                    ov = None
                found.append({"connector": conn, "name": name, "overlay": ov, "bus": bus, "addr": f"0x{addr:02x}"})
    return found


# --------------------------------------------------------------------------- header I2C
I2C_SLAVE = 0x0703
I2C_GUESS = [
    ((0x40, 0x40), "PCA9685 servo / motor sürücü kartı ya da INA219 akım sensörü"),
    ((0x41, 0x45), "INA219 / INA226 akım-gerilim sensörü"),
    ((0x60, 0x67), "Motor sürücü kartı (ör. Adafruit Motor HAT) ya da DAC"),
    ((0x68, 0x69), "MPU-6050 / MPU-9250 hareket sensörü ya da DS3231 saat"),
    ((0x3C, 0x3D), "SSD1306 OLED ekran"),
    ((0x76, 0x77), "BME280 / BMP280 sıcaklık-basınç sensörü"),
    ((0x48, 0x4B), "ADS1115 analog okuyucu ya da sıcaklık sensörü"),
    ((0x29, 0x29), "VL53L0X / VL53L1X mesafe sensörü ya da renk sensörü"),
    ((0x23, 0x23), "BH1750 ışık sensörü"),
    ((0x20, 0x27), "Pin genişletici (MCP23017 / PCF8574) ya da LCD ekran sürücüsü"),
    ((0x70, 0x70), "TCA9548A I2C çoklayıcı"),
    ((0x5A, 0x5A), "MLX90614 kızılötesi termometre ya da dokunmatik sensör"),
    ((0x1E, 0x1E), "HMC5883L pusula"),
    ((0x53, 0x53), "ADXL345 ivmeölçer"),
    ((0x50, 0x57), "EEPROM bellek"),
]


def guess_i2c(addr: int) -> str:
    for (lo, hi), text in I2C_GUESS:
        if lo <= addr <= hi:
            return text
    return "Bilinmeyen I2C cihazı"


def scan_header_i2c() -> dict:
    """Which addresses answer on the 40-pin header's I2C1 (read probe, like i2cdetect -r)."""
    bus = _bus_of_symbol("mcu_i2c0")
    if bus is None:
        return {"bus": None, "devices": [], "error": "Pin başlığındaki I2C hattı bulunamadı."}
    devs = []
    try:
        fd = os.open(f"/dev/i2c-{bus}", os.O_RDWR)
    except OSError as e:
        return {"bus": bus, "devices": [], "error": f"/dev/i2c-{bus} açılamadı: {e.strerror}"}
    try:
        for addr in range(0x08, 0x78):
            try:
                fcntl.ioctl(fd, I2C_SLAVE, addr)
            except OSError:  # a kernel driver owns this address
                devs.append({"addr": f"0x{addr:02x}", "guess": guess_i2c(addr), "in_use": True})
                continue
            try:
                os.read(fd, 1)
            except OSError:
                continue
            devs.append({"addr": f"0x{addr:02x}", "guess": guess_i2c(addr), "in_use": False})
    finally:
        os.close(fd)
    return {"bus": bus, "devices": devs, "error": None, "at": time.time()}
