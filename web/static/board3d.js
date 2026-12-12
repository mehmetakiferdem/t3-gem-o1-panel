// Real 3D model of the T3 Gemstone O1 (three.js, served from the board; no internet needed).
// The model comes from github.com/t3gemstone/hardware (3d/t3_gemstone_o1.glb), simplified and
// meshopt-compressed for the web.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const MODEL_URL = "/static/model/t3-gem-o1.glb";
let modelPromise = null; // shared between views: download and parse once

function loadModel() {
  if (!modelPromise) {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    modelPromise = loader.loadAsync(MODEL_URL).then((gltf) => {
      const root = gltf.scene;
      root.traverse((o) => {
        if (!o.isMesh) return;
        // the source model has positions only; shading needs normals
        if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
        const m = o.material;
        if (m && m.color) {
          const hsl = {};
          m.color.getHSL(hsl);
          // light, unsaturated parts are connector shells and the SoC lid: make them metallic
          const metal = hsl.s < 0.12 && hsl.l > 0.55;
          o.material = new THREE.MeshStandardMaterial({
            color: m.color,
            metalness: metal ? 0.75 : 0.05,
            roughness: metal ? 0.35 : 0.6,
            side: THREE.DoubleSide,
          });
        }
      });
      return root;
    });
  }
  return modelPromise;
}

export function webglAvailable() {
  try {
    const c = document.createElement("canvas");
    return !!(window.WebGL2RenderingContext && c.getContext("webgl2")) || !!c.getContext("webgl");
  } catch {
    return false;
  }
}

// Board frame (from the IMU filter): x forward, y left, z up. three.js: y up, -z into the screen.
// P maps board axes to three axes: three = (-y, z, -x).
const P = new THREE.Matrix4().set(
  0, -1, 0, 0,
  0, 0, 1, 0,
  -1, 0, 0, 0,
  0, 0, 0, 1,
);
const PT = P.clone().transpose();

function orientationQuat(roll, pitch, yaw) {
  const r = THREE.MathUtils.degToRad;
  // body -> world rotation R = Rz(yaw) Ry(pitch) Rx(roll), then expressed in three.js axes
  const R = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(r(roll), r(pitch), r(yaw), "ZYX"));
  const M = new THREE.Matrix4().multiplyMatrices(P, R).multiply(PT);
  return new THREE.Quaternion().setFromRotationMatrix(M);
}

export class BoardView {
  constructor(container, opts = {}) {
    // idleReturn: ms after the last drag before the camera eases back to its start position
    this.opts = Object.assign({ autoRotate: false, live: false, controls: true, zoom: true, idleReturn: 6000, margin: 1 }, opts);
    this.container = container;
    this.target = new THREE.Quaternion();
    this.tare = new THREE.Quaternion();
    this.userYaw = 0;
    this.mountYaw = 0;
    this.raw = null;
    this.visible = true;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.append(renderer.domElement);
    this.renderer = renderer;

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    scene.add(new THREE.HemisphereLight(0xffffff, 0xd9d6cf, 0.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(0.8, 7, 1.2);
    scene.add(sun);
    // soft contact shadow: a blurred ellipse under the board (cheaper and calmer than shadow maps)
    const cv = document.createElement("canvas");
    cv.width = cv.height = 128;
    const g2 = cv.getContext("2d");
    const grad = g2.createRadialGradient(64, 64, 4, 64, 64, 64);
    grad.addColorStop(0, "rgba(0,0,0,0.38)");
    grad.addColorStop(0.55, "rgba(0,0,0,0.16)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g2.fillStyle = grad;
    g2.fillRect(0, 0, 128, 128);
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(2.9, 2.3),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.42;
    ground.renderOrder = -1;
    scene.add(ground);
    this.scene = scene;

    const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 50);
    // three-quarter view from the front, slightly above; the distance is set by fit() so the
    // whole board stays inside the frame in every orientation
    this.home = new THREE.Spherical().setFromVector3(new THREE.Vector3(0.52, 0.45, 0.73));
    this.home.radius = 4.6;
    camera.position.setFromSpherical(this.home);
    camera.lookAt(0, 0, 0); // OrbitControls does this when present; the fixed view needs it too
    this.camera = camera;
    this.radius = 0; // bounding-sphere radius of the scaled model
    this.dragging = false;
    this.lastDrag = -Infinity;
    this.spin = this.opts.autoRotate;

    if (this.opts.controls) {
      const c = new OrbitControls(camera, renderer.domElement);
      c.enableDamping = true;
      c.enablePan = false;
      // no wheel zoom where the page should scroll instead (the wheel then scrolls the page)
      c.enableZoom = this.opts.zoom;
      c.target.set(0, 0, 0);
      c.autoRotate = this.spin;
      c.autoRotateSpeed = 0.8;
      c.addEventListener("start", () => { this.dragging = true; c.autoRotate = false; });
      c.addEventListener("end", () => { this.dragging = false; this.lastDrag = performance.now(); });
      this.controls = c;
    }

    this.pivot = new THREE.Group(); // driven by the IMU
    this.mount = new THREE.Group(); // fixed alignment between model and sensor axes
    this.pivot.add(this.mount);
    scene.add(this.pivot);

    this.ready = loadModel().then((root) => {
      const model = root.clone(true);
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const s = 2 / Math.max(size.x, size.z); // longest edge = 2 units
      model.scale.setScalar(s);
      model.position.copy(center).multiplyScalar(-s);
      this.mount.add(model);
      ground.position.y = -0.62;
      // the model turns about its centre, so a sphere around it is safe for every orientation
      this.radius = size.multiplyScalar(s / 2).length();
      this.fit(true);
      this.loaded = true;
    });

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    this.resize();
    new IntersectionObserver((e) => { this.visible = e[0].isIntersecting; }).observe(container);
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.fit(false);
  }

  // distance at which the model's bounding sphere just fits the narrower field of view
  fit(jump) {
    if (!this.radius) return;
    const half = Math.min(
      THREE.MathUtils.degToRad(this.camera.fov / 2),
      Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.camera.aspect),
    );
    const d = (this.radius / Math.sin(half)) * this.opts.margin;
    this.home.radius = d;
    if (this.controls) {
      this.controls.minDistance = d * 0.6;
      this.controls.maxDistance = d * 2;
    }
    if (jump) {
      const s = new THREE.Spherical().setFromVector3(this.camera.position);
      s.radius = d;
      this.camera.position.setFromSpherical(s);
      this.camera.lookAt(0, 0, 0);
    }
  }

  // after a drag, drift back to the start view; the spinning view keeps spinning from there
  ease(dt) {
    const c = this.controls;
    if (!c || this.dragging || performance.now() - this.lastDrag < this.opts.idleReturn) return;
    const k = 1 - Math.exp(-dt / 0.9);
    const s = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(c.target));
    s.radius += (this.home.radius - s.radius) * k;
    s.phi += (this.home.phi - s.phi) * k;
    if (this.spin) {
      c.autoRotate = true;
    } else {
      let dth = this.home.theta - s.theta;
      dth = Math.atan2(Math.sin(dth), Math.cos(dth));
      s.theta += dth * k;
    }
    this.camera.position.setFromSpherical(s).add(c.target);
  }

  // live orientation from the IMU (degrees)
  setOrientation(roll, pitch, yaw) {
    this.raw = { roll, pitch, yaw };
    this.target.copy(orientationQuat(roll, pitch, yaw));
  }

  // treat a pose (default: the current one) as "level and facing the viewer"
  level(ref) {
    // the live view runs without heading (yaw 0), so only the tilt is levelled
    const r = ref || this.raw;
    if (!r) return;
    this.tare.copy(orientationQuat(r.roll, r.pitch, 0)).invert();
    this.userYaw = 0;
  }

  resetLevel() { this.tare.identity(); this.userYaw = 0; }
  turn(deg) { this.userYaw += deg; }
  setMountYaw(deg) {
    this.mountYaw = deg;
    this.mount.rotation.y = THREE.MathUtils.degToRad(deg);
  }

  loop(now) {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, ((now || 0) - (this.prev || now || 0)) / 1000);
    this.prev = now;
    if (!this.visible || document.hidden || !this.container.clientWidth) return;
    this.ease(dt);
    if (this.opts.live) {
      const yawQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(this.userYaw));
      const goal = yawQ.multiply(this.tare.clone().multiply(this.target));
      this.pivot.quaternion.slerp(goal, 0.35);
    }
    if (this.controls) this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
