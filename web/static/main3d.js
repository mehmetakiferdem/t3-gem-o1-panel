// Wires the 3D board views into the page. Loaded as an ES module after app.js; if the browser
// has no WebGL (or no import maps), the views fall back to the board photo.
import { BoardView, webglAvailable } from "/static/board3d.js?v=11";

const heroEl = document.getElementById("hero-3d");
const motionEl = document.getElementById("motion-3d");
const orient = window.PanelOrient || { ports: "+x", level: null };

// The model's port edge (USB 3.0 + Ethernet) is its +X end. Turning the model by this much
// puts that end where the sensor says the port edge is.
const MOUNT_FOR_PORTS = { "+x": 90, "-x": 270, "+y": 180, "-y": 0 };

function fallback(el, text) {
  el.classList.add("viewer-fallback");
  el.replaceChildren();
  const img = document.createElement("img");
  img.src = "/static/img/kart-on.jpg";
  img.alt = "T3 Gemstone O1 kartının fotoğrafı";
  const p = document.createElement("p");
  p.textContent = text;
  el.append(img, p);
}

let motion = null;
let lastImu = null;

function ensureMotionView() {
  if (motion || !motionEl || motionEl.offsetParent === null) return;
  // fixed camera: the model moves only when the real board moves
  motion = new BoardView(motionEl, { live: true, autoRotate: false, controls: false });
  motion.setMountYaw(MOUNT_FOR_PORTS[orient.ports] ?? 90);
  if (orient.tilt) motion.level({ roll: orient.tilt.roll, pitch: orient.tilt.pitch, yaw: 0 });
  if (lastImu) motion.setOrientation(lastImu.roll, lastImu.pitch, 0);
  motion.ready.catch(() => fallback(motionEl, "3D model yüklenemedi."));
}

if (!webglAvailable()) {
  const msg = "Bu tarayıcıda 3D görüntü desteklenmiyor; kartın fotoğrafı gösteriliyor.";
  if (heroEl) fallback(heroEl, msg);
  if (motionEl) fallback(motionEl, msg);
} else {
  if (heroEl) {
    const hero = new BoardView(heroEl, { live: false, autoRotate: true, zoom: false, idleReturn: 1500 });
    hero.ready.catch(() => fallback(heroEl, "3D model yüklenemedi."));
  }
  window.addEventListener("hashchange", () => setTimeout(ensureMotionView, 0));
  setTimeout(ensureMotionView, 0);
}

// app.js (a classic script) drives the live view through this object
window.Board3D = {
  onImu(imu) {
    lastImu = imu;
    // tilt only: roll and pitch come from gravity and are reliable; the heading (yaw) needs a
    // calibrated compass and would make the model wander while the board lies still
    if (motion) motion.setOrientation(imu.roll, imu.pitch, 0);
  },
  level(ref) { if (motion) motion.level(ref); },
  resetLevel() { if (motion) motion.resetLevel(); },
  turn(deg) { if (motion) motion.turn(deg); },
  setPorts(p) { if (motion) motion.setMountYaw(MOUNT_FOR_PORTS[p] ?? 90); },
};
