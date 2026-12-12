#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Gemstone panel: web dashboard for the T3 Gemstone O1.

Standard library only (the board has no internet access). The page can change only two
things on the board: the red and green user LED, and the compass calibration file.

  GET  /                 dashboard page
  GET  /static/<file>    page assets
  GET  /api/snapshot     everything we know, including history buffers
  GET  /api/stream       Server-Sent Events: "motion" ~10 Hz, "system" 1 Hz
  GET  /api/health       liveness probe
  POST /api/led          {"led": "red"|"green"|"both", "mode": "on"|"off"|"blink"}
  POST /api/magcal       {"action": "start"|"cancel"|"clear"}  compass calibration
  POST /api/imu          {"action": "reset"}  restart the motion sensor (re-levels the filter)
  POST /api/devices      {"action": "scan"}   look for cameras without a driver and I2C devices
  GET  /api/camera/frame one PNG frame from the CSI camera (capture runs while frames are asked for)

Sensor data comes from the gemstone-sensord helper (IMU + barometer over SPI),
the HDC2010 kernel driver (IIO sysfs) and /proc + /sys for system health.
"""

from __future__ import annotations

import argparse
import collections
import json
import mimetypes
import os
import platform
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import camera
import deviceinfo

HERE = Path(__file__).resolve().parent
VERSION = "1.0"


def log(msg: str) -> None:
    print(f"[panel] {msg}", file=sys.stderr, flush=True)


def read_text(path: str | Path, default: str | None = None) -> str | None:
    try:
        return Path(path).read_text().strip("\x00\n ")
    except OSError:
        return default


# --------------------------------------------------------------------------- #
# IMU + barometer (gemstone-sensord)
# --------------------------------------------------------------------------- #
class MotionSource:
    """Runs gemstone-sensord and keeps its latest sample and recent history."""

    FAST_SERIES = ("roll", "pitch", "yaw", "ax", "ay", "az", "gx", "gy", "gz")

    def __init__(self, binary: str, rate: int, mag_cal: str | None, history_s: int):
        self.binary = binary
        self.rate = rate
        self.mag_cal = mag_cal
        self.lock = threading.Lock()
        self.latest_imu: dict | None = None
        self.latest_baro: dict | None = None
        self.last_sample = 0.0  # monotonic, our clock
        self.imu_state = "starting"
        self.baro_state = "starting"
        self.messages: collections.deque = collections.deque(maxlen=30)
        self.history = {k: collections.deque(maxlen=rate * history_s) for k in self.FAST_SERIES}
        self.history_t: collections.deque = collections.deque(maxlen=rate * history_s)
        self.restarts = 0
        self.proc: subprocess.Popen | None = None
        self.mag_retries = 0  # the magnetometer sometimes fails to start; retry a few times
        self.restart_requested = False
        threading.Thread(target=self._run, name="sensord", daemon=True).start()

    def restart(self) -> None:
        """Restart the helper, e.g. to load a new compass calibration."""
        proc = self.proc
        if proc and proc.poll() is None:
            self.restart_requested = True
            proc.terminate()

    def _note(self, stage: str, msg: str) -> None:
        self.messages.append({"at": time.monotonic(), "stage": stage, "msg": msg})

    def _apply_status(self, stage: str, msg: str) -> None:
        with self.lock:
            self._note(stage, msg)
            if stage == "imu":
                self.imu_state = "ok"
                if "no magnetometer" in msg and self.mag_retries < 1:
                    self.mag_retries += 1
                    self._note("mag_retry", f"magnetometer did not start, restarting helper (try {self.mag_retries})")
                    threading.Timer(1.0, self.restart).start()
                elif "magnetometer on" in msg:
                    self.mag_retries = 0
            elif stage == "imu_error":
                self.imu_state = "error"
            elif stage == "gyro_cal":
                self.imu_state = "calibrating"
            elif stage in ("gyro_cal_done", "gyro_cal_error") and self.imu_state == "calibrating":
                self.imu_state = "ok" if stage == "gyro_cal_done" else "uncalibrated"
            elif stage == "baro":
                self.baro_state = "ok"
            elif stage == "baro_error":
                self.baro_state = "error"

    def _apply_data(self, rec: dict) -> None:
        now = time.monotonic()
        with self.lock:
            self.last_sample = now
            imu = rec.get("imu")
            baro = rec.get("baro")
            if imu is not None:
                self.latest_imu = imu
                self.history_t.append(now)
                for k in self.FAST_SERIES:
                    self.history[k].append(imu.get(k))
            else:
                self.latest_imu = None
            self.latest_baro = baro

    def _run(self) -> None:
        backoff = 1.0
        while True:
            cmd = [self.binary, "--rate", str(self.rate)]
            if self.mag_cal and Path(self.mag_cal).is_file():
                cmd += ["--mag-cal", self.mag_cal]
            started = time.monotonic()
            try:
                proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                        text=True, bufsize=1)
                self.proc = proc
            except OSError as exc:
                with self.lock:
                    self.imu_state = self.baro_state = "error"
                    self._note("spawn_error", f"cannot start sensor helper: {exc}")
                time.sleep(min(backoff, 30))
                backoff *= 2
                continue

            assert proc.stdout is not None
            for line in proc.stdout:
                if not line.startswith("{"):
                    continue  # driver chatter that is not ours
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                if rec.get("type") == "data":
                    self._apply_data(rec)
                elif rec.get("type") == "status":
                    self._apply_status(str(rec.get("stage", "")), str(rec.get("msg", "")))

            code = proc.wait()
            with self.lock:
                self.restarts += 1
                self.latest_imu = None
                self.latest_baro = None
                self.imu_state = self.baro_state = "restarting"
                self._note("exit", f"sensor helper exited with code {code}, restarting")
            log(f"sensord exited ({code}); restarting")
            # a helper that ran for a while (or was restarted on purpose) comes back promptly
            if self.restart_requested:
                self.restart_requested = False
                backoff = 0.2
            else:
                backoff = 1.0 if time.monotonic() - started > 30 else min(backoff * 2, 30)
            time.sleep(backoff)

    def snapshot(self, with_history: bool) -> dict:
        now = time.monotonic()
        with self.lock:
            out = {
                "imu": self.latest_imu,
                "baro": self.latest_baro,
                "imu_state": self.imu_state,
                "baro_state": self.baro_state,
                "age": (now - self.last_sample) if self.last_sample else None,
                "restarts": self.restarts,
                "messages": [{"ago": round(now - m["at"], 1), "stage": m["stage"], "msg": m["msg"]}
                             for m in list(self.messages)[-10:]],
            }
            if with_history:
                out["history"] = {
                    "t": [round(t - now, 2) for t in self.history_t],
                    **{k: list(v) for k, v in self.history.items()},
                }
        return out


# --------------------------------------------------------------------------- #
# HDC2010 temperature / humidity (IIO sysfs)
# --------------------------------------------------------------------------- #
def find_iio(name: str) -> Path | None:
    base = Path("/sys/bus/iio/devices")
    for dev in sorted(base.glob("iio:device*")):
        if read_text(dev / "name") == name:
            return dev
    return None


def read_hdc2010(dev: Path | None) -> dict | None:
    if dev is None:
        return None
    try:
        t_raw = float(read_text(dev / "in_temp_raw"))
        t_scale = float(read_text(dev / "in_temp_scale"))
        t_off = float(read_text(dev / "in_temp_offset", "0"))
        h_raw = float(read_text(dev / "in_humidityrelative_raw"))
        h_scale = float(read_text(dev / "in_humidityrelative_scale"))
    except (TypeError, ValueError):
        return None
    # IIO reports milli-degrees Celsius and milli-percent
    return {"temp": round((t_raw + t_off) * t_scale / 1000.0, 2),
            "humidity": round(h_raw * h_scale / 1000.0, 1)}


# --------------------------------------------------------------------------- #
# System health
# --------------------------------------------------------------------------- #
def read_cpu_times() -> list[tuple[int, int]]:
    """(busy, total) jiffies for the aggregate CPU followed by each core."""
    out = []
    for line in Path("/proc/stat").read_text().splitlines():
        if not line.startswith("cpu"):
            break
        f = [int(x) for x in line.split()[1:]]
        idle = f[3] + (f[4] if len(f) > 4 else 0)
        total = sum(f[:8])
        out.append((total - idle, total))
    return out


def read_meminfo() -> dict:
    vals = {}
    for line in Path("/proc/meminfo").read_text().splitlines():
        k, _, rest = line.partition(":")
        vals[k] = int(rest.split()[0]) * 1024
    return vals


def read_trips(zone: Path) -> dict[str, float]:
    """Lowest trip temperature per type (critical, hot, passive) in degC; fan stages are skipped."""
    trips: dict[str, float] = {}
    for tf in zone.glob("trip_point_*_temp"):
        kind = read_text(str(tf).replace("_temp", "_type"))
        if kind not in ("critical", "hot", "passive"):
            continue
        try:
            val = int(read_text(tf) or "") / 1000.0
        except ValueError:
            continue
        trips[kind] = min(val, trips.get(kind, val))
    return trips


def read_thermal() -> list[dict]:
    zones = []
    for z in sorted(Path("/sys/class/thermal").glob("thermal_zone*")):
        t = read_text(z / "temp")
        if t is None:
            continue
        try:
            zones.append({"name": read_text(z / "type", z.name), "temp": round(int(t) / 1000.0, 1),
                          "trips": read_trips(z)})
        except ValueError:
            continue
    return zones


def read_net() -> list[dict]:
    ifaces = []
    try:
        raw = subprocess.run(["ip", "-j", "addr"], capture_output=True, text=True, timeout=2).stdout
        data = json.loads(raw)
    except (OSError, ValueError, subprocess.SubprocessError):
        data = []
    for itf in data:
        name = itf.get("ifname", "")
        if name == "lo" or name.startswith("dummy"):
            continue
        stats = Path("/sys/class/net") / name / "statistics"
        addrs = [a["local"] for a in itf.get("addr_info", []) if a.get("family") == "inet"]
        ifaces.append({
            "name": name,
            "up": "UP" in itf.get("flags", []) and "LOWER_UP" in itf.get("flags", []),
            "carrier": read_text(Path("/sys/class/net") / name / "carrier", "0") == "1",
            "ipv4": addrs,
            "mac": itf.get("address"),
            "rx": int(read_text(stats / "rx_bytes", "0") or 0),
            "tx": int(read_text(stats / "tx_bytes", "0") or 0),
        })
    return ifaces


def os_release() -> str:
    for line in (read_text("/etc/os-release", "") or "").splitlines():
        if line.startswith("PRETTY_NAME="):
            return line.split("=", 1)[1].strip('"')
    return platform.platform()


class SystemSource:
    """Samples /proc and /sys once a second and keeps a slow history."""

    def __init__(self, history_s: int):
        self.lock = threading.Lock()
        self.static = {
            "hostname": socket.gethostname(),
            "model": read_text("/proc/device-tree/model", "unknown board"),
            "os": os_release(),
            "kernel": platform.release(),
            "arch": platform.machine(),
            "cpus": os.cpu_count(),
            "panel_version": VERSION,
        }
        self.hdc_dev = find_iio("hdc2010")
        self.current: dict = {}
        self.env: dict | None = None
        self.hist = {k: collections.deque(maxlen=history_s)
                     for k in ("cpu", "cpu_temp", "env_temp", "humidity", "pressure", "mem", "thermal")}
        self._prev_cpu = read_cpu_times()
        self._prev_net: dict[str, tuple[int, int, float]] = {}
        self._net_cache: list[dict] = []
        self._net_at = 0.0
        threading.Thread(target=self._run, name="system", daemon=True).start()

    def _run(self) -> None:
        while True:
            try:
                self._sample()
            except Exception as exc:  # keep sampling whatever happens
                log(f"system sample failed: {exc!r}")
            time.sleep(1.0)

    def _sample(self) -> None:
        cur = read_cpu_times()
        usage = []
        for (b1, t1), (b0, t0) in zip(cur, self._prev_cpu):
            dt = t1 - t0
            usage.append(round(100.0 * (b1 - b0) / dt, 1) if dt > 0 else 0.0)
        self._prev_cpu = cur

        mem = read_meminfo()
        st = os.statvfs("/")
        thermal = read_thermal()
        load = os.getloadavg()
        uptime = float((read_text("/proc/uptime", "0") or "0").split()[0])

        now = time.monotonic()
        if now - self._net_at >= 3 or not self._net_cache:
            self._net_cache = read_net()
            self._net_at = now
        net = []
        for itf in self._net_cache:
            stats = Path("/sys/class/net") / itf["name"] / "statistics"
            rx = int(read_text(stats / "rx_bytes", "0") or 0)
            tx = int(read_text(stats / "tx_bytes", "0") or 0)
            prev = self._prev_net.get(itf["name"])
            rx_rate = tx_rate = None
            if prev and now > prev[2]:
                rx_rate = max(0.0, (rx - prev[0]) / (now - prev[2]))
                tx_rate = max(0.0, (tx - prev[1]) / (now - prev[2]))
            self._prev_net[itf["name"]] = (rx, tx, now)
            net.append({**itf, "rx": rx, "tx": tx, "rx_rate": rx_rate, "tx_rate": tx_rate})

        env = read_hdc2010(self.hdc_dev)
        if env is None and self.hdc_dev is None:
            self.hdc_dev = find_iio("hdc2010")  # driver may load late

        mem_total = mem.get("MemTotal", 0)
        mem_avail = mem.get("MemAvailable", 0)
        current = {
            "cpu": usage[0] if usage else None,
            "cpu_cores": usage[1:],
            "load": [round(x, 2) for x in load],
            "mem_total": mem_total,
            "mem_used": mem_total - mem_avail,
            "swap_total": mem.get("SwapTotal", 0),
            "swap_used": mem.get("SwapTotal", 0) - mem.get("SwapFree", 0),
            "disk_total": st.f_blocks * st.f_frsize,
            "disk_used": (st.f_blocks - st.f_bfree) * st.f_frsize,
            "thermal": thermal,
            "uptime": uptime,
            "net": net,
        }
        cpu_temp = max((z["temp"] for z in thermal), default=None)
        with self.lock:
            self.current = current
            self.env = env
            self.hist["cpu"].append(current["cpu"])
            self.hist["cpu_temp"].append(cpu_temp)
            self.hist["thermal"].append([z["temp"] for z in thermal])
            self.hist["mem"].append(round(100.0 * current["mem_used"] / mem_total, 1) if mem_total else None)
            self.hist["env_temp"].append(env["temp"] if env else None)
            self.hist["humidity"].append(env["humidity"] if env else None)

    def push_pressure(self, hpa: float | None) -> None:
        with self.lock:
            self.hist["pressure"].append(hpa)

    def snapshot(self, with_history: bool) -> dict:
        with self.lock:
            out = {"static": self.static, "current": self.current, "env": self.env}
            if with_history:
                out["history"] = {k: list(v) for k, v in self.hist.items()}
        return out



# --------------------------------------------------------------------------- #
# Cameras and USB devices (polled; shows what gets plugged in)
# --------------------------------------------------------------------------- #
VIDIOC_QUERYCAP = 0x80685600          # _IOR('V', 0, struct v4l2_capability), 104 bytes
V4L2_CAP_VIDEO_CAPTURE = 0x00000001
V4L2_CAP_VIDEO_CAPTURE_MPLANE = 0x00001000
V4L2_CAP_VIDEO_M2M = 0x00008000
V4L2_CAP_VIDEO_M2M_MPLANE = 0x00004000
V4L2_CAP_DEVICE_CAPS = 0x80000000

USB_CLASSES = {
    0x01: "Ses aygıtı", 0x02: "İletişim aygıtı", 0x03: "Klavye / fare / oyun kolu",
    0x06: "Fotoğraf makinesi", 0x07: "Yazıcı", 0x08: "USB bellek / disk", 0x09: "USB çoklayıcı (hub)",
    0x0A: "İletişim aygıtı", 0x0B: "Kart okuyucu", 0x0E: "Kamera", 0x10: "Ses / görüntü aygıtı",
    0xE0: "Kablosuz bağdaştırıcı", 0xEF: "Çok işlevli aygıt", 0xFF: "Üreticiye özel aygıt",
}


def v4l2_querycap(dev: str) -> dict | None:
    import fcntl
    import struct
    try:
        fd = os.open(dev, os.O_RDWR | os.O_NONBLOCK)
    except OSError:
        return None
    try:
        buf = bytearray(104)
        fcntl.ioctl(fd, VIDIOC_QUERYCAP, buf, True)
    except OSError:
        return None
    finally:
        os.close(fd)
    driver, card, bus = (bytes(buf[a:b]).split(b"\0", 1)[0].decode(errors="replace")
                         for a, b in ((0, 16), (16, 48), (48, 80)))
    caps, dcaps = struct.unpack_from("<II", buf, 84)
    eff = dcaps if caps & V4L2_CAP_DEVICE_CAPS else caps
    return {"driver": driver, "card": card, "bus": bus, "caps": eff}


CSI_SENSORS = {
    "imx219": "Raspberry Pi Kamera V2 (Sony IMX219)",
    "imx477": "Raspberry Pi HQ Kamera (Sony IMX477)",
    "imx230": "Sony IMX230 kamera",
    "ov5647": "Raspberry Pi Kamera V1 (OmniVision OV5647)",
    "ov5640": "OmniVision OV5640 kamera",
}


def csi_connector(i2c_bus: str) -> str | None:
    """Which camera connector (CSI0/CSI1) an I2C bus belongs to, from the device tree."""
    try:
        node = os.path.realpath(f"/sys/bus/i2c/devices/i2c-{i2c_bus}/of_node")
    except OSError:
        return None
    for i in range(4):
        sym = read_text(f"/proc/device-tree/__symbols__/csi{i}_i2c")
        if sym and node.endswith(sym):
            return f"CSI{i}"
    return None


def list_cameras() -> list[dict]:
    """One entry per real camera. A CSI receiver registers a capture node for every DMA
    context (six on this board) whether or not a sensor is attached, so CSI cameras are
    counted by their image-sensor sub-devices instead."""
    cams = []
    csi_nodes = []
    for v in sorted(Path("/sys/class/video4linux").glob("video*"), key=lambda p: int(p.name[5:] or 0)):
        info = v4l2_querycap(f"/dev/{v.name}")
        if not info:
            continue
        c = info["caps"]
        capture = c & (V4L2_CAP_VIDEO_CAPTURE | V4L2_CAP_VIDEO_CAPTURE_MPLANE)
        m2m = c & (V4L2_CAP_VIDEO_M2M | V4L2_CAP_VIDEO_M2M_MPLANE)
        if not capture or m2m:
            continue  # codecs, ISPs and metadata nodes are not cameras
        if info["bus"].startswith("usb"):
            cams.append({"dev": f"/dev/{v.name}", "name": info["card"] or read_text(v / "name", v.name),
                         "driver": info["driver"], "bus": info["bus"], "kind": "USB kamera"})
        else:
            csi_nodes.append(f"/dev/{v.name}")
    for sd in sorted(Path("/sys/class/video4linux").glob("v4l-subdev*")):
        name = read_text(sd / "name", "") or ""          # e.g. "imx219 5-0010"
        model = name.split(" ")[0].lower()
        if model not in CSI_SENSORS:
            continue
        bus = name.split(" ")[1].split("-")[0] if " " in name and "-" in name else ""
        conn = csi_connector(bus) if bus else None
        alias = sorted(Path("/dev").glob(f"video-{model}-cam*"))
        dev = str(alias[0]) if alias else (csi_nodes[0] if csi_nodes else f"/dev/{sd.name}")
        cams.append({"dev": dev, "name": CSI_SENSORS[model], "driver": model, "bus": "csi",
                     "kind": f"Şerit kablolu kamera · {conn} konnektörü" if conn else "Şerit kablolu kamera (CSI)",
                     "sensor": name})
    return cams


def list_usb() -> list[dict]:
    out = []
    for d in sorted(Path("/sys/bus/usb/devices").iterdir()):
        if ":" in d.name or d.name.startswith("usb") or not (d / "idVendor").exists():
            continue
        dev_class = int(read_text(d / "bDeviceClass", "0") or "0", 16)
        if dev_class == 0x09:
            continue  # the board's own hubs
        if dev_class == 0x00:  # class is defined per interface
            for itf in sorted(d.glob(d.name + ":*")):
                c = int(read_text(itf / "bInterfaceClass", "0") or "0", 16)
                if c:
                    dev_class = c
                    break
        vid, pid = (read_text(d / "idVendor") or "").lower(), (read_text(d / "idProduct") or "").lower()
        info = deviceinfo.describe_usb(d, vid, pid, read_text(d / "manufacturer", "") or "",
                                       read_text(d / "product", "") or "", dev_class)
        out.append({
            "port": d.name,
            "id": f"{vid}:{pid}",
            "maker": info["maker"],
            "product": info["name"],
            "name": info["name"],
            "hint": info["hint"],
            "nodes": info["nodes"],
            "kind": USB_CLASSES.get(dev_class, "USB aygıtı"),
            "speed": read_text(d / "speed", ""),
        })
    return out


class DeviceSource:
    """Polls cameras and USB devices every 2 s and remembers what changed."""

    def __init__(self):
        self.lock = threading.Lock()
        self.cameras: list[dict] = []
        self.usb: list[dict] = []
        self.events: collections.deque = collections.deque(maxlen=20)
        self.csi_pending: list[dict] = []   # camera sensors that answer but have no driver
        self.i2c: dict | None = None        # last scan of the 40-pin header's I2C bus
        self._first = True
        threading.Thread(target=self._run, name="devices", daemon=True).start()

    def scan(self) -> None:
        """CSI cameras are not hot-pluggable and I2C has no plug events, so these are
        looked for at start-up and when the user asks."""
        pending = deviceinfo.probe_csi()
        header = deviceinfo.scan_header_i2c()
        with self.lock:
            self.csi_pending, self.i2c = pending, header

    def _run(self) -> None:
        try:
            self.scan()
        except Exception as exc:
            log(f"device probe failed: {exc!r}")
        while True:
            try:
                cams, usb = list_cameras(), list_usb()
                with self.lock:
                    if not self._first:
                        self._diff([c["dev"] + c["name"] for c in self.cameras], [c["dev"] + c["name"] for c in cams],
                                   {c["dev"] + c["name"]: c for c in cams + self.cameras}, "camera")
                        self._diff([u["port"] + u["id"] for u in self.usb], [u["port"] + u["id"] for u in usb],
                                   {u["port"] + u["id"]: u for u in usb + self.usb}, "usb")
                    self._first = False
                    self.cameras, self.usb = cams, usb
            except Exception as exc:
                log(f"device scan failed: {exc!r}")
            time.sleep(2.0)

    def _diff(self, before, after, by_key, what) -> None:
        now = time.monotonic()
        for k in set(after) - set(before):
            self.events.append({"at": now, "what": what, "change": "added", "item": by_key[k]})
        for k in set(before) - set(after):
            self.events.append({"at": now, "what": what, "change": "removed", "item": by_key[k]})

    def snapshot(self) -> dict:
        now = time.monotonic()
        with self.lock:
            return {"cameras": list(self.cameras), "usb": list(self.usb),
                    "csi_pending": list(self.csi_pending), "i2c": self.i2c,
                    "preview": PREVIEW.status(),
                    "events": [{**e, "ago": round(now - e["at"], 1)} for e in list(self.events)[-10:]]}


PREVIEW = camera.CsiCamera()


# --------------------------------------------------------------------------- #
# Static files: types that every OS agrees on, and cached gzip for big assets
# --------------------------------------------------------------------------- #
for _ext, _type in ((".js", "text/javascript"), (".mjs", "text/javascript"), (".css", "text/css"),
                    (".svg", "image/svg+xml"), (".webp", "image/webp"), (".glb", "model/gltf-binary"),
                    (".json", "application/json"), (".html", "text/html")):
    mimetypes.add_type(_type, _ext)

COMPRESSIBLE = {".js", ".css", ".html", ".svg", ".json", ".glb"}
_gzip_cache: dict[str, tuple[float, bytes]] = {}
_gzip_lock = threading.Lock()


def gzip_cached(path: Path, body: bytes) -> bytes:
    import gzip
    key, mtime = str(path), path.stat().st_mtime
    with _gzip_lock:
        hit = _gzip_cache.get(key)
        if hit and hit[0] == mtime:
            return hit[1]
    data = gzip.compress(body, compresslevel=6)
    with _gzip_lock:
        _gzip_cache[key] = (mtime, data)
    return data


# --------------------------------------------------------------------------- #
# Compass (magnetometer) calibration
# --------------------------------------------------------------------------- #
def solve4(a: list[list[float]], b: list[float]) -> list[float] | None:
    """Gaussian elimination with partial pivoting for a 4x4 system."""
    m = [row[:] + [b[i]] for i, row in enumerate(a)]
    n = 4
    for c in range(n):
        piv = max(range(c, n), key=lambda r: abs(m[r][c]))
        if abs(m[piv][c]) < 1e-9:
            return None
        m[c], m[piv] = m[piv], m[c]
        for r in range(n):
            if r != c:
                f = m[r][c] / m[c][c]
                for k in range(c, n + 1):
                    m[r][k] -= f * m[c][k]
    return [m[i][n] / m[i][i] for i in range(n)]


class MagCalibrator:
    """Collects raw magnetometer readings while the user turns the board in every direction,
    fits a sphere (hard-iron offset) plus per-axis scale, and writes the file gemstone-sensord
    reads with --mag-cal (same format as the T3 imu example's mag_cal_save)."""

    MAX_S = 60.0
    MIN_SAMPLES = 150
    MIN_PER_FACE = 8

    def __init__(self, motion: "MotionSource", path: str):
        self.motion = motion
        self.path = Path(path)
        self.lock = threading.Lock()
        self.state = "idle"        # idle | collecting | done | failed
        self.message = ""
        self.samples: list[tuple[float, float, float]] = []
        self.started = 0.0
        self.result: dict | None = None
        self.gen = 0

    def snapshot(self) -> dict:
        with self.lock:
            faces = self._faces(self.samples) if self.state == "collecting" else None
            return {
                "state": self.state,
                "message": self.message,
                "samples": len(self.samples),
                "elapsed": round(time.monotonic() - self.started, 1) if self.state == "collecting" else None,
                "max_s": self.MAX_S,
                "faces": faces,
                "result": self.result,
                "saved": self.path.is_file(),
            }

    def command(self, action: str) -> tuple[bool, str]:
        with self.lock:
            if action == "start":
                imu = self.motion.snapshot(False).get("imu") or {}
                if not imu.get("mag"):
                    # never restart the sensor from here: tilt measurements would stop for seconds
                    self.state = "failed"
                    self.message = ("Pusula çipi şu an çalışmıyor, bu yüzden ayar yapılamıyor. "
                                    "Kartı kapatıp açınca (sudo poweroff, kabloyu çıkar-tak) genellikle düzelir.")
                    return True, "ok"
                self.gen += 1
                self.state, self.message, self.samples, self.result = "collecting", "", [], None
                self.started = time.monotonic()
                threading.Thread(target=self._collect, args=(self.gen,), daemon=True).start()
                return True, "ok"
            if action == "cancel":
                self.gen += 1
                self.state, self.message, self.samples = "idle", "", []
                return True, "ok"
            if action == "clear":
                self.gen += 1
                self.state, self.message, self.samples, self.result = "idle", "", [], None
                try:
                    self.path.unlink(missing_ok=True)
                except OSError as e:
                    return False, e.strerror or "delete failed"
        if action == "clear":
            self.motion.restart()
            return True, "ok"
        return False, "bad request"

    @staticmethod
    def _faces(samples) -> list[int]:
        """How many readings point to each of the six sides (+x -x +y -y +z -z), around the
        middle of what has been seen so far."""
        if not samples:
            return [0] * 6
        cx = sum(s[0] for s in samples) / len(samples)
        cy = sum(s[1] for s in samples) / len(samples)
        cz = sum(s[2] for s in samples) / len(samples)
        out = [0] * 6
        for x, y, z in samples:
            v = (x - cx, y - cy, z - cz)
            i = max(range(3), key=lambda k: abs(v[k]))
            out[2 * i + (0 if v[i] >= 0 else 1)] += 1
        return out

    def _collect(self, gen: int) -> None:
        last = None
        while True:
            time.sleep(0.1)
            with self.lock:
                if self.gen != gen:
                    return
                elapsed = time.monotonic() - self.started
            imu = self.motion.snapshot(False).get("imu")
            if imu and imu.get("mx") is not None:
                v = (float(imu["mx"]), float(imu["my"]), float(imu["mz"]))
                if last is None or sum((a - b) ** 2 for a, b in zip(v, last)) >= 1.0:
                    last = v
                    with self.lock:
                        self.samples.append(v)
            with self.lock:
                n = len(self.samples)
                faces = self._faces(self.samples)
            covered = n >= self.MIN_SAMPLES and min(faces) >= self.MIN_PER_FACE
            if covered or elapsed >= self.MAX_S:
                break
        self._finish(gen)

    def _finish(self, gen: int) -> None:
        with self.lock:
            if self.gen != gen:
                return
            pts = list(self.samples)
        fail = None
        res = None
        if len(pts) < 60:
            fail = "Yeterli ölçüm toplanamadı. Kartı daha geniş hareketlerle çevirerek yeniden dene."
        else:
            # x^2+y^2+z^2 = 2cx x + 2cy y + 2cz z + d   (least squares, normal equations)
            ata = [[0.0] * 4 for _ in range(4)]
            atb = [0.0] * 4
            for x, y, z in pts:
                row = (2 * x, 2 * y, 2 * z, 1.0)
                rhs = x * x + y * y + z * z
                for i in range(4):
                    atb[i] += row[i] * rhs
                    for j in range(4):
                        ata[i][j] += row[i] * row[j]
            sol = solve4(ata, atb)
            if sol is None:
                fail = "Ölçümlerden bir sonuç çıkmadı. Kartı her yöne çevirerek yeniden dene."
            else:
                c = sol[:3]
                r2 = sol[3] + sum(v * v for v in c)
                radius = r2 ** 0.5 if r2 > 0 else 0.0
                centred = [(x - c[0], y - c[1], z - c[2]) for x, y, z in pts]
                half = [(max(p[i] for p in centred) - min(p[i] for p in centred)) / 2 for i in range(3)]
                mean_half = sum(half) / 3
                scale = [min(1.25, max(0.8, mean_half / h)) if h > 0 else 1.0 for h in half]
                err = (sum((sum(v * v for v in p) ** 0.5 - radius) ** 2 for p in centred) / len(centred)) ** 0.5
                faces = self._faces(pts)
                res = {"offset": [round(v, 2) for v in c], "scale": [round(v, 3) for v in scale],
                       "radius": round(radius, 1), "fit_error": round(err / radius, 3) if radius else None,
                       "samples": len(pts), "faces": faces}
                if min(faces) < self.MIN_PER_FACE // 2:
                    fail = "Kart her yöne yeterince çevrilmedi. Yüzü yukarı, aşağı ve dört yana bakacak şekilde çevirerek yeniden dene."
                elif not radius or err / radius > 0.12:
                    fail = "Ölçümler tutarsız. Yakında mıknatıs, hoparlör, dizüstü bilgisayar ya da metal olabilir; ondan uzakta yeniden dene."
                elif not 15 <= radius <= 120:
                    fail = "Ölçülen manyetik alan beklenenden çok farklı. Kartı metal ve elektronik eşyalardan uzaklaştırıp yeniden dene."
                else:
                    try:
                        self.path.write_text(
                            "# ICM-20948 / AK09916 magnetometer calibration (gemstone panel)\n"
                            "# corrected = (raw - offset) * scale, values in uT\n"
                            f"offset {c[0]:.6f} {c[1]:.6f} {c[2]:.6f}\n"
                            f"scale {scale[0]:.6f} {scale[1]:.6f} {scale[2]:.6f}\n"
                            f"radius {radius:.6f}\n")
                    except OSError as e:
                        fail = f"Ayar dosyası yazılamadı: {e.strerror}"
        with self.lock:
            if self.gen != gen:
                return
            self.result = res
            if fail:
                self.state, self.message = "failed", fail
            else:
                self.state, self.message = "done", "Pusula ayarlandı."
        if not fail:
            self.motion.restart()  # sensord loads the new file on start

# --------------------------------------------------------------------------- #
# User LEDs
# --------------------------------------------------------------------------- #
class LedControl:
    """Red and green user LEDs via /sys/class/leds. Writing needs the udev rule that
    install.sh adds (group gpio may write brightness); without it the page explains that."""

    NAMES = {"red": "RED", "green": "GREEN"}
    BLINK_S = 6.0

    def __init__(self, root: str = "/sys/class/leds"):
        self.root = Path(root)
        self.lock = threading.Lock()
        self.gen = 0          # bumps on every command; a running blink stops when it changes
        self.blinking: set[str] = set()

    def _file(self, key: str) -> Path:
        return self.root / self.NAMES[key] / "brightness"

    def _write(self, key: str, on: bool) -> None:
        self._file(key).write_text("1" if on else "0")

    def snapshot(self) -> dict:
        out = {"available": False, "writable": False}
        for key in self.NAMES:
            f = self._file(key)
            val = read_text(f)
            if val is None:
                continue
            out["available"] = True
            out["writable"] = os.access(f, os.W_OK)
            out[key] = {"on": val not in ("0", ""), "blinking": key in self.blinking}
        return out

    def command(self, led: str, mode: str) -> tuple[bool, str]:
        keys = list(self.NAMES) if led == "both" else [led]
        if any(k not in self.NAMES for k in keys) or mode not in ("on", "off", "blink"):
            return False, "bad request"
        with self.lock:
            self.gen += 1
            gen = self.gen
            try:
                for k in keys:
                    self.blinking.discard(k)
                    self._write(k, mode == "on")
            except OSError as e:
                return False, e.strerror or "write failed"
            if mode == "blink":
                self.blinking.update(keys)
                threading.Thread(target=self._blink, args=(keys, gen), daemon=True).start()
        return True, "ok"

    def _blink(self, keys: list[str], gen: int) -> None:
        end = time.monotonic() + self.BLINK_S
        on = True
        while time.monotonic() < end:
            with self.lock:
                if self.gen != gen:
                    return
                try:
                    for k in keys:
                        self._write(k, on)
                except OSError:
                    break
            on = not on
            time.sleep(0.25)
        with self.lock:
            if self.gen == gen:
                for k in keys:
                    self.blinking.discard(k)
                    try:
                        self._write(k, False)
                    except OSError:
                        pass


# --------------------------------------------------------------------------- #
# HTTP
# --------------------------------------------------------------------------- #
class Panel:
    def __init__(self, args):
        self.motion = MotionSource(args.sensord, args.rate, args.mag_cal, history_s=120)
        self.system = SystemSource(history_s=1800)
        self.devices = DeviceSource()
        self.leds = LedControl()
        self.magcal = MagCalibrator(self.motion, args.mag_cal)
        self.static_dir = Path(args.static).resolve()
        self.started = time.monotonic()
        self.stream_slots = threading.BoundedSemaphore(args.max_clients)
        threading.Thread(target=self._pressure_sampler, daemon=True).start()

    def _pressure_sampler(self) -> None:
        # pressure trends live in the 1 Hz history next to temperature/humidity
        while True:
            time.sleep(1.0)
            baro = self.motion.snapshot(False)["baro"]
            self.system.push_pressure(baro["pressure"] if baro else None)

    def snapshot(self, with_history: bool = True) -> dict:
        return {
            "motion": self.motion.snapshot(with_history),
            "system": self.system.snapshot(with_history),
            "devices": self.devices.snapshot(),
            "leds": self.leds.snapshot(),
            "magcal": self.magcal.snapshot(),
            "server_uptime": round(time.monotonic() - self.started, 1),
        }


def make_handler(panel: Panel):
    page_files = {"/": "index.html"}

    class Handler(BaseHTTPRequestHandler):
        server_version = "gemstone-panel/" + VERSION
        protocol_version = "HTTP/1.1"
        disable_nagle_algorithm = True  # 10 Hz events are small; send them at once

        def log_message(self, fmt, *args):  # keep journald quiet
            pass

        def _send(self, code: int, body: bytes, ctype: str, cache: str = "no-store") -> None:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, obj, code: int = 200) -> None:
            self._send(code, json.dumps(obj, separators=(",", ":")).encode(), "application/json")

        def do_POST(self):
            path = self.path.split("?", 1)[0]
            if path not in ("/api/led", "/api/magcal", "/api/imu", "/api/devices"):
                return self._send(404, b"not found\n", "text/plain; charset=utf-8")
            # Only the panel's own page may change the LEDs: a JSON body cannot be sent
            # cross-site without a CORS preflight (which we never answer), and the Origin,
            # when present, must be this server.
            origin = self.headers.get("Origin")
            host = self.headers.get("Host", "")
            if (self.headers.get("Content-Type", "").split(";")[0].strip() != "application/json"
                    or (origin and origin.split("://", 1)[-1] != host)):
                return self._json({"ok": False, "error": "forbidden"}, 403)
            try:
                n = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(min(n, 1024)) or b"{}")
                if path == "/api/devices":
                    if body.get("action") != "scan":
                        return self._json({"ok": False, "error": "bad request"}, 400)
                    panel.devices.scan()
                    return self._json({"ok": True, "error": None, "devices": panel.devices.snapshot()})
                if path == "/api/imu":
                    if body.get("action") != "reset":
                        return self._json({"ok": False, "error": "bad request"}, 400)
                    panel.motion.restart()
                    return self._json({"ok": True, "error": None})
                if path == "/api/magcal":
                    ok, msg = panel.magcal.command(str(body.get("action", "")))
                    code = 200 if ok else (400 if msg == "bad request" else 503)
                    return self._json({"ok": ok, "error": None if ok else msg, "magcal": panel.magcal.snapshot()}, code)
                ok, msg = panel.leds.command(str(body.get("led", "")), str(body.get("mode", "")))
            except (ValueError, TypeError):
                ok, msg = False, "bad request"
            code = 200 if ok else (400 if msg == "bad request" else 503)
            self._json({"ok": ok, "error": None if ok else msg, "leds": panel.leds.snapshot()}, code)

        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/api/snapshot":
                return self._json(panel.snapshot(True))
            if path == "/api/health":
                return self._json({"ok": True})
            if path == "/api/stream":
                return self._stream()
            if path == "/api/camera/frame":
                frame, err = PREVIEW.get_frame()
                if frame is None:
                    return self._json({"ok": False, "error": err or "starting"}, 503 if err else 202)
                return self._send(200, frame, "image/png")
            if path in page_files or path.startswith("/static/"):
                return self._static(page_files.get(path) or path[len("/static/"):])
            self._send(404, b"not found\n", "text/plain; charset=utf-8")

        def _static(self, rel: str) -> None:
            target = (panel.static_dir / rel).resolve()
            if panel.static_dir not in target.parents or not target.is_file():
                return self._send(404, b"not found\n", "text/plain; charset=utf-8")
            ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "image/svg+xml"):
                ctype += "; charset=utf-8"
            body = target.read_bytes()
            gz = None
            if target.suffix in COMPRESSIBLE and "gzip" in (self.headers.get("Accept-Encoding") or ""):
                gz = gzip_cached(target, body)
            # small files on a LAN: always revalidate so updates show up at once
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Vary", "Accept-Encoding")
            if gz is not None:
                body = gz
                self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _stream(self) -> None:
            if not panel.stream_slots.acquire(blocking=False):
                return self._send(503, b"too many viewers\n", "text/plain; charset=utf-8")
            try:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Accel-Buffering", "no")
                self.send_header("Connection", "keep-alive")
                self.end_headers()
                self.wfile.write(b"retry: 2000\n\n")
                tick = 0
                while True:
                    motion = panel.motion.snapshot(False)
                    motion.pop("messages", None)
                    self._event("motion", motion)
                    if tick % 10 == 0:
                        self._event("system", {**panel.system.snapshot(False),
                                               "messages": panel.motion.snapshot(False)["messages"],
                                               "devices": panel.devices.snapshot(),
                                               "leds": panel.leds.snapshot(),
                                               "magcal": panel.magcal.snapshot()})
                    tick += 1
                    time.sleep(0.1)
            except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
                pass
            finally:
                panel.stream_slots.release()
                self.close_connection = True

        def _event(self, name: str, data) -> None:
            payload = json.dumps(data, separators=(",", ":"))
            self.wfile.write(f"event: {name}\ndata: {payload}\n\n".encode())
            self.wfile.flush()

    return Handler


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--bind", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--sensord", default=str(HERE / "gemstone-sensord"))
    ap.add_argument("--rate", type=int, default=10, help="IMU/barometer samples per second")
    ap.add_argument("--mag-cal", default=str(HERE / "imu_mag_cal.conf"))
    ap.add_argument("--static", default=str(HERE / "static"))
    ap.add_argument("--max-clients", type=int, default=16)
    args = ap.parse_args()

    panel = Panel(args)
    server = ThreadingHTTPServer((args.bind, args.port), make_handler(panel))
    server.daemon_threads = True
    log(f"listening on http://{args.bind}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
