# SPDX-License-Identifier: Apache-2.0
"""Live preview for a CSI camera (Raspberry Pi Camera V2 / IMX219) using only the Python
standard library and numpy: V4L2 ioctls set up the pipeline (what media-ctl would do), raw
Bayer frames are turned into a small RGB image and sent to the page as PNG.

The board image has no GStreamer, OpenCV, Pillow or v4l-utils, and no internet to add them.
"""

from __future__ import annotations

import fcntl
import mmap
import os
import select
import struct
import threading
import time
import zlib
from pathlib import Path

try:
    import numpy as np
except ImportError:  # the panel still runs, the preview reports itself unavailable
    np = None


def _iowr(nr: int, size: int) -> int:
    return (3 << 30) | (size << 16) | (ord("V") << 8) | nr


def _iow(nr: int, size: int) -> int:
    return (1 << 30) | (size << 16) | (ord("V") << 8) | nr


# struct v4l2_subdev_format: which, pad, v4l2_mbus_framefmt, stream, reserved[7]
SUBDEV_FMT = "II" + "IIIII" + "HHHH" + "10H" + "I" + "7I"
VIDIOC_SUBDEV_S_FMT = _iowr(5, struct.calcsize(SUBDEV_FMT))
# struct v4l2_format with v4l2_pix_format (type + 200-byte union, 8-aligned => 208)
PIX_FMT = "I4x" + "12I" + "152x"
VIDIOC_S_FMT = _iowr(5, struct.calcsize(PIX_FMT))
REQBUFS = "IIIIB3x"
VIDIOC_REQBUFS = _iowr(8, struct.calcsize(REQBUFS))
# struct v4l2_buffer on 64-bit Linux is 88 bytes; the fields used here sit at:
# index 0, type 4, memory 60, m.offset 64, length 72
BUF_SIZE = 88


def _buf(index: int) -> bytearray:
    b = bytearray(BUF_SIZE)
    struct.pack_into("II", b, 0, index, V4L2_BUF_TYPE_VIDEO_CAPTURE)
    struct.pack_into("I", b, 60, V4L2_MEMORY_MMAP)
    return b
VIDIOC_QUERYBUF = _iowr(9, BUF_SIZE)
VIDIOC_QBUF = _iowr(15, BUF_SIZE)
VIDIOC_DQBUF = _iowr(17, BUF_SIZE)
VIDIOC_STREAMON = _iow(18, 4)
VIDIOC_STREAMOFF = _iow(19, 4)
# struct v4l2_control: id, value
VIDIOC_S_CTRL = _iowr(28, 8)

V4L2_BUF_TYPE_VIDEO_CAPTURE = 1
V4L2_MEMORY_MMAP = 1
MEDIA_BUS_FMT_SRGGB8_1X8 = 0x3014
V4L2_PIX_FMT_SRGGB8 = int.from_bytes(b"RGGB", "little")
V4L2_CID_EXPOSURE = 0x00980911
V4L2_CID_ANALOGUE_GAIN = 0x009E0903

SENSOR_MODE = (1920, 1080)  # IMX219 mode T3 uses (gem-camera-setup); width must suit the DMA (x16)


def _subdev_by_name(prefix: str) -> str | None:
    for sd in sorted(Path("/sys/class/video4linux").glob("v4l-subdev*")):
        name = (sd / "name").read_text().strip() if (sd / "name").exists() else ""
        if name.startswith(prefix) or prefix in name:
            return f"/dev/{sd.name}"
    return None


def _first_csi_video() -> str | None:
    nodes = []
    for v in Path("/sys/class/video4linux").glob("video*"):
        name = (v / "name").read_text().strip() if (v / "name").exists() else ""
        if "csi2rx" in name and name.endswith("context 0"):
            return f"/dev/{v.name}"
        if "csi2rx" in name:
            nodes.append(v.name)
    return f"/dev/{sorted(nodes)[0]}" if nodes else None


def _set_subdev_fmt(dev: str, pad: int, w: int, h: int, code: int) -> None:
    fd = os.open(dev, os.O_RDWR)
    try:
        buf = bytearray(struct.pack(SUBDEV_FMT, 1, pad, w, h, code, 1, 0, *([0] * 4), *([0] * 10), 0, *([0] * 7)))
        fcntl.ioctl(fd, VIDIOC_SUBDEV_S_FMT, buf)
    finally:
        os.close(fd)


def _set_ctrl(dev: str, cid: int, value: int) -> None:
    fd = os.open(dev, os.O_RDWR)
    try:
        fcntl.ioctl(fd, VIDIOC_S_CTRL, bytearray(struct.pack("Ii", cid, value)))
    finally:
        os.close(fd)


def png_rgb(rgb) -> bytes:
    """Encode an HxWx3 uint8 array as PNG with zlib (no Pillow on the board)."""
    h, w, _ = rgb.shape
    raw = np.zeros((h, w * 3 + 1), dtype=np.uint8)
    raw[:, 1:] = rgb.reshape(h, w * 3)
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw.tobytes(), 1)) + chunk(b"IEND", b""))


class CsiCamera:
    """Captures from the IMX219 on demand. Runs only while someone is watching: it stops
    a few seconds after the last frame request, so the camera is free otherwise."""

    IDLE_STOP_S = 5.0

    def __init__(self):
        self.lock = threading.Lock()
        self.thread: threading.Thread | None = None
        self.frame: bytes | None = None
        self.frame_no = 0
        self.last_request = 0.0
        self.error: str | None = None
        self.fps = 0.0
        self.size = (0, 0)
        self.gain = 1.0

    @staticmethod
    def available() -> bool:
        return np is not None and _subdev_by_name("imx219") is not None and _first_csi_video() is not None

    def status(self) -> dict:
        with self.lock:
            return {"available": self.available(), "running": bool(self.thread and self.thread.is_alive()),
                    "error": self.error, "fps": round(self.fps, 1), "size": self.size}

    def get_frame(self) -> tuple[bytes | None, str | None]:
        with self.lock:
            self.last_request = time.monotonic()
            if not (self.thread and self.thread.is_alive()):
                self.error = None
                self.thread = threading.Thread(target=self._run, name="camera", daemon=True)
                self.thread.start()
            return self.frame, self.error

    def _configure(self) -> str:
        sensor = _subdev_by_name("imx219")
        bridge = _subdev_by_name("csi-bridge")
        rx = _subdev_by_name("ticsi2rx")
        video = _first_csi_video()
        if not (sensor and bridge and rx and video):
            raise OSError("kamera hattı bulunamadı")
        w, h = SENSOR_MODE
        _set_subdev_fmt(sensor, 0, w, h, MEDIA_BUS_FMT_SRGGB8_1X8)
        for dev in (bridge, rx):
            _set_subdev_fmt(dev, 0, w, h, MEDIA_BUS_FMT_SRGGB8_1X8)
            _set_subdev_fmt(dev, 1, w, h, MEDIA_BUS_FMT_SRGGB8_1X8)
        try:  # a brighter default than the driver's; refined by the software gain below
            _set_ctrl(sensor, V4L2_CID_ANALOGUE_GAIN, 160)
            _set_ctrl(sensor, V4L2_CID_EXPOSURE, 1700)
        except OSError:
            pass
        return video

    def _run(self) -> None:
        fd = -1
        maps = []
        try:
            video = self._configure()
            fd = os.open(video, os.O_RDWR | os.O_NONBLOCK)
            w, h = SENSOR_MODE
            fmt = bytearray(struct.pack(PIX_FMT, V4L2_BUF_TYPE_VIDEO_CAPTURE, w, h, V4L2_PIX_FMT_SRGGB8,
                                        1, 0, 0, 0, 0, 0, 0, 0, 0))
            fcntl.ioctl(fd, VIDIOC_S_FMT, fmt)
            vals = struct.unpack(PIX_FMT, fmt)
            w, h, stride = vals[1], vals[2], vals[5]
            req = bytearray(struct.pack(REQBUFS, 3, V4L2_BUF_TYPE_VIDEO_CAPTURE, V4L2_MEMORY_MMAP, 0, 0))
            fcntl.ioctl(fd, VIDIOC_REQBUFS, req)
            count = struct.unpack(REQBUFS, req)[0]
            for i in range(count):
                b = _buf(i)
                fcntl.ioctl(fd, VIDIOC_QUERYBUF, b)
                offset = struct.unpack_from("I", b, 64)[0]
                length = struct.unpack_from("I", b, 72)[0]
                maps.append(mmap.mmap(fd, length, mmap.MAP_SHARED, mmap.PROT_READ, offset=offset))
                fcntl.ioctl(fd, VIDIOC_QBUF, b)
            fcntl.ioctl(fd, VIDIOC_STREAMON, struct.pack("I", V4L2_BUF_TYPE_VIDEO_CAPTURE))
            with self.lock:
                self.size = (w // 4, h // 4)
            t0, n = time.monotonic(), 0
            while True:
                with self.lock:
                    if time.monotonic() - self.last_request > self.IDLE_STOP_S:
                        break
                r, _, _ = select.select([fd], [], [], 2.0)
                if not r:
                    raise OSError("kameradan görüntü gelmiyor")
                # The sensor runs at 30 fps but developing a frame takes longer, so finished
                # frames pile up in the queue. Take all of them, keep only the newest and
                # hand the rest straight back: otherwise the picture lags by several frames.
                b = _buf(0)
                fcntl.ioctl(fd, VIDIOC_DQBUF, b)
                while True:
                    newer = _buf(0)
                    try:
                        fcntl.ioctl(fd, VIDIOC_DQBUF, newer)
                    except BlockingIOError:
                        break
                    fcntl.ioctl(fd, VIDIOC_QBUF, b)
                    b = newer
                idx = struct.unpack_from("I", b, 0)[0]
                raw = np.frombuffer(maps[idx], dtype=np.uint8, count=stride * h).reshape(h, stride)[:, :w]
                png = self._develop(raw)
                fcntl.ioctl(fd, VIDIOC_QBUF, b)
                n += 1
                now = time.monotonic()
                with self.lock:
                    self.frame, self.frame_no = png, self.frame_no + 1
                    if now - t0 >= 2:
                        self.fps, t0, n = n / (now - t0), now, 0
        except Exception as e:  # keep the panel alive whatever the camera does
            with self.lock:
                self.error = (getattr(e, "strerror", None) or str(e)) or type(e).__name__
        finally:
            if fd >= 0:
                try:
                    fcntl.ioctl(fd, VIDIOC_STREAMOFF, struct.pack("I", V4L2_BUF_TYPE_VIDEO_CAPTURE))
                except OSError:
                    pass
                for m in maps:
                    m.close()
                os.close(fd)
            with self.lock:
                self.fps = 0.0

    # 8-bit RAW from the IMX219 has a black level of 16 (64 in 10-bit)
    BLACK = 16.0
    GAMMA_LUT = None

    def _develop(self, raw) -> bytes:
        """RGGB Bayer -> 480x270 RGB: black level, gray-world white balance, auto
        brightness, sRGB-like gamma. Sub-sampling first keeps this cheap on the A53s."""
        if CsiCamera.GAMMA_LUT is None:
            CsiCamera.GAMMA_LUT = (255.0 * np.power(np.linspace(0, 1, 1024), 1 / 2.2)).astype(np.uint8)
        r = raw[0::4, 0::4].astype(np.float32) - self.BLACK
        g = raw[0::4, 1::4].astype(np.float32) - self.BLACK
        b = raw[1::4, 1::4].astype(np.float32) - self.BLACK
        mr, mg, mb = max(r.mean(), 0.5), max(g.mean(), 0.5), max(b.mean(), 0.5)
        # aim the green mean at ~18 % grey in linear light
        want = min(16.0, max(0.5, (0.18 * 239.0) / mg))
        self.gain += (want - self.gain) * 0.35
        k = self.gain * 1023.0 / 239.0
        rgb = np.empty(r.shape + (3,), dtype=np.uint16)
        for i, (ch, wb) in enumerate(((r, mg / mr), (g, 1.0), (b, mg / mb))):
            rgb[..., i] = np.clip(ch * (wb * k), 0, 1023)
        return png_rgb(CsiCamera.GAMMA_LUT[rgb])
