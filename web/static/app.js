// Gemstone O1 panel - client. No dependencies; the board has no internet access.
"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const MINUS = "−";

  // ================================================================ format
  const nfCache = new Map();
  function fixed(v, d = 1) {
    if (v == null || !isFinite(v)) return "—";
    let f = nfCache.get(d);
    if (!f) {
      f = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: false });
      nfCache.set(d, f);
    }
    return f.format(v).replace("-", MINUS);
  }
  const pct = (v, d = 0) => (v == null || !isFinite(v) ? "—" : `%${fixed(v, d)}`);
  function fmtBytes(n) {
    if (n == null) return "—";
    const u = ["B", "KB", "MB", "GB", "TB"];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return fixed(n, n < 10 && i > 0 ? 1 : 0) + " " + u[i];
  }
  function fmtDur(s) {
    if (s == null) return "—";
    s = Math.floor(s);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    if (d) return `${d} gün ${h} saat`;
    if (h) return `${h} saat ${m} dakika`;
    if (m) return `${m} dakika`;
    return `${s} saniye`;
  }
  function fmtAgo(s) {
    if (s == null) return "—";
    if (s < 2) return "şimdi";
    if (s < 90) return `${Math.round(s)} sn önce`;
    if (s < 5400) return `${Math.round(s / 60)} dk önce`;
    return `${Math.round(s / 3600)} sa önce`;
  }
  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const rad = (d) => (d * Math.PI) / 180;
  const cap = (s) => s.charAt(0).toLocaleUpperCase("tr-TR") + s.slice(1);

  const DIRS = ["kuzey", "kuzeydoğu", "doğu", "güneydoğu", "güney", "güneybatı", "batı", "kuzeybatı"];
  const dirName = (h) => DIRS[Math.round((((h % 360) + 360) % 360) / 45) % 8];

  // ---------------------------------------------------------------- board orientation
  // The IMU's axes do not line up with the board's edges in an obvious way, so the page talks
  // about two edges people can see: the port edge (USB 3.0 + Ethernet) and the HDMI edge, which
  // is 90° clockwise from it seen from above. Which sensor axis points at the port edge is taught
  // once with "Yönü öğret" and kept in this browser.
  // Filter convention (North-West-Up, ZYX Euler): roll > 0 = sensor's right side down,
  // pitch > 0 = sensor's front down.
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* no storage */ } },
  };
  const PORT_DIRS = { "+x": [1, 0], "-x": [-1, 0], "+y": [0, 1], "-y": [0, -1] };
  const PORT_HEADING = { "+x": 0, "-y": 90, "-x": 180, "+y": 270 }; // clockwise from the sensor's front
  const PORT_SIDE = { "+x": "ön", "-x": "arka", "+y": "sol", "-y": "sağ" };
  const orient = { ports: "+x", level: null };
  try {
    orient.ports = PORT_DIRS[store.get("gemstone-ports", "+x")] ? store.get("gemstone-ports", "+x") : "+x";
    orient.level = JSON.parse(store.get("gemstone-level", "null"));
  } catch (e) { orient.level = null; }
  const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
  // tilt and heading on the page always come straight from the sensor
  // "Düzle" stores the tilt the user calls level (desk not flat); null = plain sensor values
  try { orient.tilt = JSON.parse(store.get("gemstone-tilt", "null")); } catch (e) { orient.tilt = null; }
  function rel(imu) {
    const l = orient.tilt;
    return l ? { roll: wrap(imu.roll - l.roll), pitch: wrap(imu.pitch - l.pitch) } : { roll: imu.roll, pitch: imu.pitch };
  }
  const edgeUp = (d, roll, pitch) => -pitch * d[0] + roll * d[1];
  function edges(roll, pitch) {
    const p = PORT_DIRS[orient.ports];
    const h = [p[1], -p[0]]; // port edge turned 90° clockwise
    return { ports: edgeUp(p, roll, pitch), hdmi: edgeUp(h, roll, pitch) };
  }
  function poseText(roll, pitch, long) {
    if (Math.abs(roll) > 135) return long ? "Kart ters çevrilmiş duruyor." : "Ters duruyor";
    if (Math.abs(roll) > 70 || Math.abs(pitch) > 70) return long ? "Kart dik duruyor." : "Dik duruyor";
    const e = edges(roll, pitch);
    const parts = [];
    if (Math.abs(e.ports) >= 3) parts.push([`portlu kenar${long ? "ı" : ""}`, e.ports]);
    if (Math.abs(e.hdmi) >= 3) parts.push(["HDMI kenarı", e.hdmi]);
    if (!parts.length) return long ? "Kart düz duruyor." : "Düz duruyor";
    const t = parts.map(([n, v]) => `${n} ${Math.round(Math.abs(v))}° ${v > 0 ? "yukarıda" : "aşağıda"}`).join(", ");
    return long ? `Kartın ${t}.` : cap(t);
  }
  const portHeading = (imu) => (((imu.heading + PORT_HEADING[orient.ports]) % 360) + 360) % 360;

  // ================================================================ colors
  const colors = {};
  (function readColors() {
    const cs = getComputedStyle(document.documentElement);
    for (const k of ["ink", "ink-2", "ink-3", "rule", "rule-2", "surface", "accent", "sx", "sy", "sz", "font"]) {
      colors[k] = cs.getPropertyValue("--" + k).trim();
    }
  })();

  // ================================================================ charts
  const charts = [];

  function niceStep(span, target) {
    const raw = span / target;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
  }

  class LineChart {
    constructor(fig, opt) {
      this.opt = Object.assign({ windowS: 60, decimals: 1, minSpan: 1, maxPoints: 2000, gapMs: 1500 }, opt);
      this.fig = fig;
      this.t = [];
      this.v = opt.series.map(() => []);
      this.hoverX = null;
      this.build();
      charts.push(this);
    }

    build() {
      const o = this.opt;
      const head = document.createElement("div");
      head.className = "chart-head";
      const title = document.createElement("span");
      title.className = "chart-title";
      title.textContent = o.title;
      const unit = document.createElement("span");
      unit.className = "chart-unit";
      unit.textContent = o.caption || "";
      head.append(title, unit);
      if (o.series.length > 1) {
        const lg = document.createElement("span");
        lg.className = "legend";
        for (const s of o.series) {
          const item = document.createElement("span");
          const key = document.createElement("i");
          key.style.background = `var(--${s.color})`;
          item.append(key, document.createTextNode(s.label));
          lg.append(item);
        }
        head.append(lg);
      }
      const body = document.createElement("div");
      body.className = "chart-body";
      this.canvas = document.createElement("canvas");
      this.canvas.tabIndex = 0;
      this.canvas.setAttribute("role", "img");
      this.canvas.setAttribute("aria-label", `${o.title} grafiği`);
      this.tip = document.createElement("div");
      this.tip.className = "tip";
      this.tip.hidden = true;
      body.append(this.canvas, this.tip);
      this.fig.append(head, body);
      this.body = body;

      body.addEventListener("pointermove", (e) => {
        this.hoverX = e.clientX - this.canvas.getBoundingClientRect().left;
      });
      body.addEventListener("pointerleave", () => { this.hoverX = null; this.tip.hidden = true; });
      this.canvas.addEventListener("focus", () => { this.hoverX = -1; });
      this.canvas.addEventListener("blur", () => { this.hoverX = null; this.tip.hidden = true; });
    }

    push(tMs, vals) {
      this.t.push(tMs);
      this.opt.series.forEach((s, i) => this.v[i].push(vals[i] == null || !isFinite(vals[i]) ? null : vals[i]));
      const cut = tMs - this.opt.windowS * 1000 - 2000;
      let drop = 0;
      while (drop < this.t.length && this.t[drop] < cut) drop++;
      if (this.t.length - drop > this.opt.maxPoints) drop = this.t.length - this.opt.maxPoints;
      if (drop > 0) {
        this.t.splice(0, drop);
        for (const a of this.v) a.splice(0, drop);
      }
    }

    visible() { return this.fig.offsetParent !== null; }

    fmt(v) {
      const o = this.opt;
      return o.unit === "%" ? pct(v, o.decimals) : `${fixed(v, o.decimals)} ${o.unit}`;
    }

    nearestIndex(tMs) {
      let lo = 0, hi = this.t.length - 1;
      if (hi < 0) return -1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (this.t[mid] < tMs) lo = mid; else hi = mid;
      }
      return Math.abs(this.t[lo] - tMs) <= Math.abs(this.t[hi] - tMs) ? lo : hi;
    }

    draw(now) {
      const o = this.opt;
      const dpr = window.devicePixelRatio || 1;
      const W = this.body.clientWidth, H = this.body.clientHeight;
      if (!W || !H) return;
      if (this.canvas.width !== Math.round(W * dpr) || this.canvas.height !== Math.round(H * dpr)) {
        this.canvas.width = Math.round(W * dpr);
        this.canvas.height = Math.round(H * dpr);
      }
      const ctx = this.canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      const padL = 56, padR = 16, padT = 14, padB = 28;
      const pw = W - padL - padR, ph = H - padT - padB;
      const t1 = now, t0 = now - o.windowS * 1000;
      const x = (t) => padL + ((t - t0) / (t1 - t0)) * pw;

      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < this.t.length; i++) {
        if (this.t[i] < t0) continue;
        for (const a of this.v) {
          const val = a[i];
          if (val == null) continue;
          if (val < lo) lo = val;
          if (val > hi) hi = val;
        }
      }
      if (o.fixedMin != null) lo = isFinite(lo) ? Math.min(o.fixedMin, lo) : o.fixedMin;
      if (o.fixedMax != null) hi = isFinite(hi) ? Math.max(o.fixedMax, hi) : o.fixedMax;
      if (!isFinite(lo) || !isFinite(hi)) { lo = 0; hi = 1; }
      if (hi - lo < o.minSpan) {
        const mid = (hi + lo) / 2;
        lo = mid - o.minSpan / 2;
        hi = mid + o.minSpan / 2;
        if (o.fixedMin != null && lo < o.fixedMin) { hi += o.fixedMin - lo; lo = o.fixedMin; }
      }
      const step = niceStep(hi - lo, 4);
      lo = Math.floor(lo / step + 1e-9) * step;
      hi = Math.ceil(hi / step - 1e-9) * step;
      const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * ph;

      ctx.font = `14px ${colors.font || "sans-serif"}`;
      ctx.lineWidth = 1;
      ctx.textBaseline = "middle";
      ctx.textAlign = "right";
      const tickDec = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
      for (let v = lo; v <= hi + step / 2; v += step) {
        const yy = Math.round(y(v)) + 0.5;
        ctx.strokeStyle = colors.rule;
        ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + pw, yy); ctx.stroke();
        ctx.fillStyle = colors["ink-3"];
        ctx.fillText(fixed(Math.abs(v) < step / 2 ? 0 : v, tickDec), padL - 10, yy);
      }
      // time axis: five evenly spaced labels, in seconds or minutes
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      const minutes = o.windowS >= 300;
      const span = minutes ? o.windowS / 60 : o.windowS;
      // whole-number steps, at most six labels
      const tstep = [1, 2, 5, 10, 15, 20, 30].find((st) => span / st <= 5) || span;
      for (let m = 0; m <= span + 1e-9; m += tstep) {
        const sec = minutes ? m * 60 : m;
        const xx = clamp(x(now - sec * 1000), padL + 22, padL + pw - 22);
        ctx.fillStyle = colors["ink-3"];
        ctx.fillText(m === 0 ? "şimdi" : `${m} ${minutes ? "dk" : "sn"} önce`, xx, H - 8);
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT - 3, pw, ph + 6);
      ctx.clip();
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      o.series.forEach((s, si) => {
        const a = this.v[si];
        ctx.strokeStyle = colors[s.color];
        ctx.beginPath();
        let pen = false, prevT = null;
        for (let i = 0; i < this.t.length; i++) {
          const val = a[i];
          const gap = prevT != null && this.t[i] - prevT > o.gapMs;
          prevT = this.t[i];
          if (val == null) { pen = false; continue; }
          if (gap) pen = false;
          const px = x(this.t[i]), py = y(val);
          if (!pen) { ctx.moveTo(px, py); pen = true; } else ctx.lineTo(px, py);
        }
        ctx.stroke();
      });
      ctx.restore();

      const n = this.t.length;
      if (n) {
        o.series.forEach((s, si) => {
          const val = this.v[si][n - 1];
          if (val == null) return;
          ctx.fillStyle = colors[s.color];
          ctx.strokeStyle = colors.surface;
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(x(this.t[n - 1]), y(val), 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        });
      }

      if (this.hoverX != null && n) {
        const hx = this.hoverX < 0 ? x(this.t[n - 1]) : this.hoverX;
        const idx = this.nearestIndex(t0 + ((hx - padL) / pw) * (t1 - t0));
        if (idx >= 0 && this.t[idx] >= t0) {
          const cx = Math.round(x(this.t[idx])) + 0.5;
          ctx.strokeStyle = colors["ink-3"];
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + ph); ctx.stroke();
          o.series.forEach((s, si) => {
            const val = this.v[si][idx];
            if (val == null) return;
            ctx.fillStyle = colors[s.color];
            ctx.strokeStyle = colors.surface;
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.arc(cx, y(val), 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          });
          this.showTip(idx, cx, W, now);
        }
      }
    }

    showTip(idx, cx, W, now) {
      const tip = this.tip;
      tip.replaceChildren();
      const head = document.createElement("div");
      head.className = "tip-t";
      head.textContent = fmtAgo((now - this.t[idx]) / 1000);
      tip.append(head);
      this.opt.series.forEach((s, si) => {
        const row = document.createElement("div");
        row.className = "row";
        const key = document.createElement("i");
        key.style.background = `var(--${s.color})`;
        const lbl = document.createElement("span");
        lbl.textContent = s.label;
        const val = document.createElement("b");
        val.textContent = this.fmt(this.v[si][idx]);
        row.append(key, lbl, val);
        tip.append(row);
      });
      tip.hidden = false;
      const tw = tip.offsetWidth;
      tip.style.left = `${cx + 14 + tw > W ? cx - 14 - tw : cx + 14}px`;
      tip.style.top = "10px";
    }
  }

  const XYZ = [{ label: "X", color: "sx" }, { label: "Y", color: "sy" }, { label: "Z", color: "sz" }];
  const one = (label) => [{ label, color: "accent" }];
  const C = {
    shake: new LineChart($("ch-shake"), { title: "Sallanma", caption: "son 30 saniye", unit: "g", decimals: 2, minSpan: 0.1, fixedMin: 0, windowS: 30, series: one("Sallanma") }),
    accel: new LineChart($("ch-accel"), { title: "İvme", caption: "g, son 60 saniye", unit: "g", decimals: 2, minSpan: 0.2, series: XYZ }),
    gyro: new LineChart($("ch-gyro"), { title: "Dönme hızı", caption: "°/s, son 60 saniye", unit: "°/s", decimals: 1, minSpan: 2, series: XYZ }),
    temp: new LineChart($("ch-temp"), { title: "Sıcaklık", caption: "son 10 dakika", unit: "°C", decimals: 1, minSpan: 1, windowS: 600, gapMs: 5000, series: one("Sıcaklık") }),
    hum: new LineChart($("ch-hum"), { title: "Nem", caption: "son 10 dakika", unit: "%", decimals: 0, minSpan: 4, windowS: 600, gapMs: 5000, series: one("Nem") }),
    press: new LineChart($("ch-press"), { title: "Basınç", caption: "son 30 dakika", unit: "hPa", decimals: 2, minSpan: 0.4, windowS: 1800, gapMs: 5000, series: one("Basınç") }),
    cputemp: new LineChart($("ch-cputemp"), { title: "İşlemci sıcaklığı", caption: "son 10 dakika", unit: "°C", decimals: 0, minSpan: 10, windowS: 600, gapMs: 5000, series: one("Sıcaklık") }),
    cpu: new LineChart($("ch-cpu"), { title: "Meşguliyet", caption: "son 10 dakika", unit: "%", decimals: 0, fixedMin: 0, fixedMax: 100, windowS: 600, gapMs: 5000, series: one("Meşguliyet") }),
  };
  const pressHist = []; // 1 Hz, for the trend sentence

  // ================================================================ instruments
  const SVGNS = "http://www.w3.org/2000/svg";
  function svgEl(tag, attrs, parent) {
    const el = document.createElementNS(SVGNS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    parent.append(el);
    return el;
  }
  (function buildCompass() {
    const card = $("cmp-card");
    const names = { 0: "K", 90: "D", 180: "G", 270: "B" };
    for (let a = 0; a < 360; a += 10) {
      const major = a % 90 === 0;
      svgEl("line", { x1: 0, y1: -90, x2: 0, y2: major ? -72 : a % 30 === 0 ? -79 : -84, class: major ? "major" : "", transform: `rotate(${a})` }, card);
      if (major) {
        const t = svgEl("text", { x: 0, y: -54, "text-anchor": "middle", transform: `rotate(${a})`, class: a === 0 ? "n" : "" }, card);
        t.textContent = names[a];
      }
    }
  })();

  function levelWord(roll, pitch) {
    if (Math.abs(roll) > 90) return "Ters";
    const e = edges(roll, pitch);
    if (Math.abs(e.ports) < 2 && Math.abs(e.hdmi) < 2) return "Düz";
    const t = poseText(roll, pitch, false);
    return t === "Düz duruyor" ? "Düz" : t;
  }

  function updateMotionVisuals(imu) {
    const r = rel(imu);
    const e = edges(r.roll, r.pitch);
    // side view with the port edge on the right
    $("mini-board-g").setAttribute("transform", `rotate(${clamp(-e.ports, -180, 180).toFixed(1)})`);

    const bubble = $("lv-bubble");
    if (Math.abs(r.roll) > 90 || Math.abs(r.pitch) > 80) {
      bubble.classList.add("off");
      bubble.setAttribute("transform", "translate(0 0)");
    } else {
      bubble.classList.remove("off");
      // top of the drawing = port edge, right = HDMI edge; the bubble floats to the higher side
      const k = 66 / Math.sin(rad(30));
      let bx = Math.sin(rad(e.hdmi)) * k, by = -Math.sin(rad(e.ports)) * k;
      const rr = Math.hypot(bx, by);
      if (rr > 66) { bx *= 66 / rr; by *= 66 / rr; }
      bubble.setAttribute("transform", `translate(${bx.toFixed(1)} ${by.toFixed(1)})`);
    }
    setText($("lv-word"), levelWord(r.roll, r.pitch));

    if (imu.mag && imu.mag_cal) {
      const hp = portHeading(imu);
      $("cmp-card").setAttribute("transform", `rotate(${(-hp).toFixed(1)})`);
      setText($("cmp-read"), `${Math.round(hp) % 360}°`);
      setText($("cmp-word"), cap(dirName(hp)));
    } else {
      setText($("cmp-read"), "—");
      setText($("cmp-word"), imu.mag ? "Ayar gerekli" : "Pusula kapalı");
    }
  }


  // ================================================================ 3D view controls
  const b3d = (fn) => { if (window.Board3D) fn(window.Board3D); };
  function imuNow() { return state.motion && state.motion.imu; }
  try { localStorage.removeItem("gemstone-level"); } catch (e) { /* no storage */ }
  function levelNote() {
    const t = orient.tilt;
    setText($("v-msg"), t ? `Düzlendi: eğim, kartın ${fixed(Math.hypot(t.roll, t.pitch), 1)}° eğik durduğu konuma göre gösteriliyor. Kaldırmak için Sıfırla.` : "");
  }
  levelNote();
  $("v-level").addEventListener("click", () => {
    const imu = imuNow();
    if (!imu) return;
    orient.tilt = { roll: imu.roll, pitch: imu.pitch };
    store.set("gemstone-tilt", JSON.stringify(orient.tilt));
    b3d((b) => b.level({ roll: imu.roll, pitch: imu.pitch, yaw: 0 }));
    levelNote();
    updateMotionVisuals(imu);
  });
  // undo "Düzle" only: the sensor keeps running and the taught port direction stays
  $("v-reset").addEventListener("click", () => {
    orient.tilt = null;
    store.set("gemstone-tilt", null);
    b3d((b) => b.resetLevel());
    levelNote();
    const imu = imuNow();
    if (imu) updateMotionVisuals(imu);
  });

  function setPorts(p) {
    orient.ports = p;
    store.set("gemstone-ports", p);
    $("v-ports").value = p;
    b3d((b) => b.setPorts(p));
    const imu = imuNow();
    if (imu) updateMotionVisuals(imu);
  }
  $("v-ports").value = orient.ports;
  $("v-ports").addEventListener("change", () => setPorts($("v-ports").value));

  $("v-teach").addEventListener("click", () => {
    const panel = $("teach");
    panel.hidden = !panel.hidden;
    $("v-teach").setAttribute("aria-expanded", String(!panel.hidden));
    setText($("teach-msg"), "");
  });
  $("teach-now").addEventListener("click", () => {
    const imu = imuNow();
    const msg = $("teach-msg");
    if (!imu) { setText(msg, "Hareket sensöründen ölçüm gelmiyor."); return; }
    const r = rel(imu);
    const ranked = Object.entries(PORT_DIRS).map(([k, d]) => [k, edgeUp(d, r.roll, r.pitch)]).sort((a, b) => b[1] - a[1]);
    if (ranked[0][1] < 8) {
      msg.dataset.s = "warn";
      setText(msg, "Kart yeterince eğilmedi. Portlu kenarı biraz daha kaldırıp (en az 10°) yeniden bas.");
      return;
    }
    setPorts(ranked[0][0]);
    msg.dataset.s = "ok";
    setText(msg, `Tamam: portlu kenar sensörün ${PORT_SIDE[ranked[0][0]]} tarafındaymış. Yazılar ve su terazisi buna göre hizalandı. Kartı masaya bırakabilirsin.`);
  });

  // ================================================================ state
  const state = {
    motion: null, system: null,
    eventAt: 0, connected: false, frozen: false,
    uptime: null, uptimeAt: 0,
  };

  // ================================================================ motion stream (10 Hz)
  function onMotion(m) {
    const now = performance.now();
    state.motion = m;
    testMotion(m);
    const imu = m.imu;
    const fresh = m.age != null && m.age < 0.6;

    $("motion-fail").hidden = !!imu;
    if (imu) {
      updateMotionVisuals(imu);
      if (window.Board3D) window.Board3D.onImu(imu);
      const r = rel(imu);
      setText($("c-motion"), poseText(r.roll, r.pitch, false));
      setText($("pose"), poseText(r.roll, r.pitch, true));
      setText($("c-motion-n"), !imu.mag ? "Pusula kapalı" : !imu.mag_cal ? "Pusula ayarlanmadı"
        : `Portlu kenar ${dirName(portHeading(imu))} yönüne bakıyor (${Math.round(portHeading(imu)) % 360}°)`);

      const raw = [["ax", 2], ["ay", 2], ["az", 2], ["gx", 1], ["gy", 1], ["gz", 1], ["mx", 1], ["my", 1], ["mz", 1]];
      for (const [k, d] of raw) setText($("raw-" + k), fixed(imu[k], d));
      const an = Math.hypot(imu.ax, imu.ay, imu.az);
      setText($("raw-an"), fixed(an, 2));
      setText($("raw-mn"), imu.mx != null ? fixed(Math.hypot(imu.mx, imu.my, imu.mz), 1) : "—");
      setText($("raw-roll"), `${fixed(imu.roll, 1)}°`);
      setText($("raw-pitch"), `${fixed(imu.pitch, 1)}°`);
      setText($("raw-yaw"), `${fixed(imu.yaw, 1)}°`);
      setText($("raw-heading"), imu.mag ? `${fixed(imu.heading, 0)}°` : "—");
      setText($("raw-temp"), `${fixed(imu.temp, 1)} °C`);
      setText($("raw-magcal"), !imu.mag ? "Manyetometre kapalı" : imu.mag_cal ? "Yapıldı" : "Yapılmadı: pusula yönü birkaç on derece kayık olabilir. Eğim değerleri bundan etkilenmez.");
      setText($("e-imu-t"), `${fixed(imu.temp, 1)} °C`);
      if (fresh) {
        C.shake.push(now, [Math.abs(an - 1)]);
        C.accel.push(now, [imu.ax, imu.ay, imu.az]);
        C.gyro.push(now, [imu.gx, imu.gy, imu.gz]);
      }
    } else {
      setText($("c-motion"), "Ölçüm alınamıyor");
      setText($("c-motion-n"), " ");
      setText($("pose"), "—");
    }

    const baro = m.baro;
    $("press-fail").hidden = !!baro;
    setText($("c-press"), baro ? fixed(baro.pressure, 1) : "—");
    setText($("p-now"), baro ? fixed(baro.pressure, 1) : "—");
    setText($("p-precise"), baro ? `${fixed(baro.pressure, 2)} hPa` : "—");
    setText($("p-temp"), baro ? `${fixed(baro.temp, 1)} °C` : "—");
    setText($("e-baro-t"), baro ? `${fixed(baro.temp, 1)} °C` : "—");
  }

  // ================================================================ system stream (1 Hz)
  const IFACE = { usb0: "USB bağlantısı", eth0: "Kablolu ağ", wlan0: "Kablosuz ağ (Wi-Fi)", can0: "CAN veri yolu" };
  const hasIp = (n) => n.ipv4 && n.ipv4.length > 0;
  function ifaceState(n) {
    if (n.name === "can0") return n.up ? "Açık" : "Kapalı";
    if (n.up && hasIp(n)) return "Bağlı";
    if (n.carrier) return "Kablo takılı, adres alınamadı";
    return "Bağlı değil";
  }
  function critOf(zones) {
    const vals = zones.map((z) => (z.trips && (z.trips.critical || z.trips.hot)) || 125);
    return vals.length ? Math.min(...vals) : 125;
  }

  function onSystem(s) {
    const now = performance.now();
    state.system = s;
    const st = s.static || {};
    const cur = s.current || {};
    if (cur.uptime != null) { state.uptime = cur.uptime; state.uptimeAt = now; }

    // ---- temperature and humidity
    const env = s.env;
    $("env-fail").hidden = !!env;
    setText($("c-temp"), env ? fixed(env.temp, 1) : "—");
    setText($("c-hum"), env ? pct(env.humidity) : "—");
    setText($("e-temp"), env ? fixed(env.temp, 1) : "—");
    setText($("e-hum"), env ? pct(env.humidity) : "—");
    C.temp.push(now, [env ? env.temp : null]);
    C.hum.push(now, [env ? env.humidity : null]);

    // ---- pressure trend
    const baro = state.motion && state.motion.baro;
    const p = baro ? baro.pressure : null;
    pressHist.push(p);
    if (pressHist.length > 600) pressHist.shift();
    C.press.push(now, [p]);
    updatePressureTrend();

    // ---- health
    const zones = cur.thermal || [];
    const tmax = zones.length ? Math.max(...zones.map((z) => z.temp)) : null;
    const crit = critOf(zones);
    const tS = tmax == null ? "wait" : tmax >= crit - 5 ? "crit" : tmax >= crit - 20 ? "warn" : "ok";
    hrow("h-temp", tmax == null ? 0 : (tmax / crit) * 100, tmax == null ? "—" : `${fixed(tmax, 0)} °C`, tS);
    setText($("h-temp").querySelector(".h-help"), {
      ok: `Serin. Kırmızı çizgi ${fixed(crit, 0)} °C sınırıdır; kart bu sıcaklıkta kendini korumak için kapanır.`,
      warn: `Kart çok ısındı. ${fixed(crit, 0)} °C'ye ulaşırsa kendini kapatır; havalandırmayı kontrol et.`,
      crit: `Kart kapanmak üzere (sınır ${fixed(crit, 0)} °C). Yükü azalt ya da kartı soğut.`,
      wait: "",
    }[tS]);

    const cpu = cur.cpu;
    setText($("h-cpu").querySelector(".h-val"), cpu == null ? "—" : `${pct(cpu)} ${cpu < 50 ? "rahat" : cpu < 90 ? "meşgul" : "çok meşgul"}`);
    renderCores(cur.cpu_cores || []);

    const memPct = cur.mem_total ? (100 * cur.mem_used) / cur.mem_total : null;
    const memS = memPct == null ? "wait" : memPct >= 97 ? "crit" : memPct >= 90 ? "warn" : "ok";
    hrow("h-mem", memPct, `${fmtBytes(cur.mem_total)}'ın ${fmtBytes(cur.mem_used)}'ı kullanılıyor`, memS);
    const diskPct = cur.disk_total ? (100 * cur.disk_used) / cur.disk_total : null;
    const diskS = diskPct == null ? "wait" : diskPct >= 97 ? "crit" : diskPct >= 90 ? "warn" : "ok";
    hrow("h-disk", diskPct, `${fmtBytes(cur.disk_total)}'ın ${fmtBytes(cur.disk_used)}'ı dolu`, diskS);

    C.cputemp.push(now, [tmax]);
    C.cpu.push(now, [cpu]);

    setText($("h-zones"), zones.map((z) => `${z.name.replace("-thermal", "")} ${fixed(z.temp, 1)} °C (sınır ${fixed((z.trips || {}).critical, 0)})`).join("   "));
    setText($("h-load"), (cur.load || []).map((v) => fixed(v, 2)).join("  /  "));
    setText($("h-swap"), cur.swap_total ? `${fmtBytes(cur.swap_used)} / ${fmtBytes(cur.swap_total)}` : "yok");
    setText($("h-os"), st.os || "—");
    setText($("h-kernel"), [st.kernel, st.arch].filter(Boolean).join(" · ") || "—");
    setText($("h-host"), [st.hostname, st.model].filter(Boolean).join(" · ") || "—");

    renderNet(cur.net || []);
    renderLog(s.messages || []);
    if (s.devices) { state.devices = s.devices; renderDevices(s.devices); }
    if (s.leds) renderLeds(s.leds);
    if (s.magcal) renderMagcal(s.magcal);
    testSystem(s);
    testUpdate();
    renderHeroLine(tmax, cur.net || []);
    state.health = { tmax, tS, memS, diskS, memPct, diskPct, cpu };
    renderVerdict(state.health);
  }

  function hrow(id, p, valText, s) {
    const row = $(id);
    row.dataset.s = s;
    row.querySelector(".h-fill").style.width = `${clamp(p || 0, 0, 100)}%`;
    setText(row.querySelector(".h-val"), valText);
  }

  function renderCores(cores) {
    const box = $("cores");
    if (box.childElementCount !== cores.length) {
      box.style.setProperty("--n", cores.length);
      box.replaceChildren(...cores.map(() => {
        const c = document.createElement("div");
        c.className = "core";
        const bar = document.createElement("div");
        bar.className = "core-bar";
        bar.append(document.createElement("span"));
        c.append(bar, document.createElement("small"));
        return c;
      }));
    }
    cores.forEach((v, i) => {
      const c = box.children[i];
      c.querySelector("span").style.width = `${clamp(v, 0, 100)}%`;
      setText(c.querySelector("small"), `Çekirdek ${i + 1}: ${pct(v)}`);
    });
  }

  function updatePressureTrend() {
    const vals = pressHist.filter((v) => v != null);
    let text = "Hesaplanıyor; birkaç dakikalık ölçüm gerekiyor.";
    let note = "Değişim hesaplanıyor";
    if (vals.length >= 60) {
      const mins = Math.round(vals.length / 60);
      const d = vals[vals.length - 1] - vals[0];
      if (Math.abs(d) < 0.1) {
        text = `Son ${mins} dakikada neredeyse hiç değişmedi.`;
        note = `Son ${mins} dakikada değişmedi`;
      } else {
        text = `Son ${mins} dakikada ${fixed(Math.abs(d), 2)} hPa ${d > 0 ? "yükseldi" : "düştü"}.`;
        note = `Son ${mins} dakikada ${d > 0 ? "yükseldi" : "düştü"}`;
      }
    }
    setText($("p-trend"), text);
    setText($("c-press-n"), note);
  }

  function renderNet(list) {
    const here = location.hostname;
    const named = list.filter((n) => n.name in IFACE || hasIp(n));
    named.sort((a, b) => (b.ipv4 || []).includes(here) - (a.ipv4 || []).includes(here) || hasIp(b) - hasIp(a));
    const current = named.find((n) => (n.ipv4 || []).includes(here));

    setText($("c-addr"), location.host);
    if (current) {
      const how = { usb0: "USB kablosuyla bağlı", eth0: "Kablolu ağ ile bağlı", wlan0: "Wi-Fi ile bağlı" }[current.name] || `${current.name} ile bağlı`;
      setText($("c-net"), how);
    } else {
      setText($("c-net"), named.some((n) => n.up && hasIp(n)) ? "Bağlı" : "Ağ bağlantısı yok");
    }

    setText($("n-here"), location.host);
    setText($("n-rate"), current && current.tx_rate != null
      ? `Şu an saniyede ${fmtBytes(current.tx_rate)} gönderiyor, ${fmtBytes(current.rx_rate)} alıyor.`
      : " ");

    const ul = $("links");
    while (ul.children.length > named.length) ul.lastChild.remove();
    named.forEach((n, i) => {
      let li = ul.children[i];
      if (!li) {
        li = document.createElement("li");
        const name = document.createElement("span");
        name.className = "link-name";
        name.append(document.createTextNode(""), document.createElement("small"));
        const stateEl = document.createElement("span");
        stateEl.className = "link-state";
        li.append(name, stateEl);
        ul.append(li);
      }
      const up = n.up && hasIp(n) && n.name !== "can0";
      li.classList.toggle("up", up);
      li.classList.toggle("here", n === current);
      li.firstChild.firstChild.nodeValue = IFACE[n.name] || n.name;
      setText(li.firstChild.lastChild, n.name);
      setText(li.lastChild, up ? `${ifaceState(n)} · ${n.ipv4.join(", ")}${n === current ? " · şu an bunu kullanıyorsun" : ""}` : ifaceState(n));
    });

    const tb = document.querySelector("#net-table tbody");
    while (tb.rows.length > list.length) tb.deleteRow(-1);
    list.forEach((n, i) => {
      const tr = tb.rows[i] || tb.insertRow();
      const cells = [n.name, ifaceState(n), (n.ipv4 || []).join(", ") || "—", n.mac || "—",
        n.up ? `${fmtBytes(n.rx_rate)}/s` : "—", n.up ? `${fmtBytes(n.tx_rate)}/s` : "—"];
      cells.forEach((text, j) => {
        const td = tr.cells[j] || tr.insertCell();
        td.className = j === 1 ? "txt" : j >= 4 ? "num" : "";
        setText(td, text);
      });
    });
  }

  const STAGE_TEXT = {
    baro: "Basınç sensörü hazır",
    baro_error: "Basınç sensörüne ulaşılamadı",
    imu: "Hareket sensörü hazır",
    imu_error: "Hareket sensörü yanıt vermiyor",
    gyro_cal: "Hareket sensörü ayarlanıyor; kart kıpırdatılmamalı",
    gyro_cal_done: "Hareket sensörü ayarlandı",
    gyro_cal_error: "Kart kıpırdadığı için hareket sensörü ayarlanamadı",
    mag_cal: "Pusula ayarı",
    running: "Ölçüm başladı",
    degraded: "Hiçbir sensör açılamadı, yeniden deneniyor",
    exit: "Sensör programı durdu, yeniden başlatılıyor",
    spawn_error: "Sensör programı başlatılamadı",
    stopped: "Sensör programı kapandı",
  };
  let logKey = "";
  function renderLog(msgs) {
    const ol = $("log");
    const key = msgs.map((m) => m.stage + m.msg).join("|");
    const rev = msgs.slice().reverse();
    if (key !== logKey) {
      logKey = key;
      ol.replaceChildren(...rev.map((m) => {
        const li = document.createElement("li");
        const ago = document.createElement("span");
        ago.className = "ago";
        const text = document.createElement("span");
        text.textContent = STAGE_TEXT[m.stage] || m.msg;
        text.title = `${m.stage}: ${m.msg}`;
        li.append(ago, text);
        return li;
      }));
    }
    rev.forEach((m, i) => setText(ol.children[i].firstChild, fmtAgo(m.ago)));
  }

  // ================================================================ verdicts
  const ICON = { ok: "#i-ok", warn: "#i-warn", crit: "#i-warn", wait: "#i-wait", you: "#i-you" };
  function setStatus(el, s, text) {
    el.dataset.s = s;
    const use = el.querySelector("use");
    if (use.getAttribute("href") !== ICON[s]) use.setAttribute("href", ICON[s]);
    setText(el.querySelector("span"), text);
  }

  function renderVerdict(h) {
    const m = state.motion || {};
    const s = state.system || {};
    const issues = [];
    let worst = "ok";
    const add = (lvl, text) => { issues.push(text); if (lvl === "crit" || worst === "ok") worst = lvl; };
    if (m.imu_state === "calibrating") add("wait", "Hareket sensörü ayarlanıyor, kartı birkaç saniye kıpırdatma");
    else if (state.motion && !m.imu) add("warn", "Hareket sensöründen ölçüm alınamıyor");
    if (state.motion && !m.baro) add("warn", "Basınç sensöründen ölçüm alınamıyor");
    if (s.static && !s.env) add("warn", "Sıcaklık ve nem sensöründen ölçüm alınamıyor");
    if (h.tS === "warn" || h.tS === "crit") add(h.tS, `İşlemci çok ısındı (${fixed(h.tmax, 0)} °C)`);
    if (h.memS === "warn" || h.memS === "crit") add(h.memS, `Bellek dolmak üzere (${pct(h.memPct)})`);
    if (h.diskS === "warn" || h.diskS === "crit") add(h.diskS, `Depolama dolmak üzere (${pct(h.diskPct)})`);

    setStatus($("verdict"), worst, issues.length ? issues.join(". ") + "." : "Her şey yolunda");

    const hs = [h.tS, h.memS, h.diskS];
    const hWorst = hs.includes("crit") ? "crit" : hs.includes("warn") ? "warn" : "ok";
    setStatus($("h-verdict"), hWorst, hWorst === "ok"
      ? "Kart sağlıklı çalışıyor"
      : "Dikkat edilmesi gereken bir şey var; renkli gösterilen satıra bak");
    const card = $("card-health");
    card.dataset.s = hWorst;
    setText($("c-health"), hWorst === "ok" ? "Her şey yolunda" : hWorst === "warn" ? "Dikkat gerekiyor" : "Sorun var");
    setText($("c-health-n"), `İşlemci ${h.tmax == null ? "—" : fixed(h.tmax, 0) + " °C"} · ${pct(h.cpu)} meşgul`);
  }


  // ================================================================ devices
  function renderHeroLine(tmax, net) {
    const here = location.hostname;
    const cur = net.find((n) => (n.ipv4 || []).includes(here));
    const how = cur ? ({ usb0: "USB kablosuyla bağlı", eth0: "kablolu ağa bağlı", wlan0: "Wi-Fi'ye bağlı" }[cur.name] || "ağa bağlı") : null;
    const parts = ["Bu sayfa şu an bu kartın üzerinde çalışıyor"];
    if (tmax != null) parts.push(`işlemci ${fixed(tmax, 0)} °C`);
    if (how) parts.push(how);
    setText($("hero-live"), parts.join(" · ") + ".");
  }

  function fillList(ul, items, render) {
    while (ul.children.length > items.length) ul.lastChild.remove();
    items.forEach((it, i) => {
      let li = ul.children[i];
      if (!li) {
        li = document.createElement("li");
        const name = document.createElement("span");
        name.className = "link-name";
        name.append(document.createTextNode(""), document.createElement("small"));
        const st = document.createElement("span");
        st.className = "link-state";
        li.append(name, st);
        ul.append(li);
      }
      const [title, small, state] = render(it);
      li.firstChild.firstChild.nodeValue = title;
      setText(li.firstChild.lastChild, small);
      setText(li.lastChild, state);
    });
  }

  function devItem(title, lines) {
    const li = document.createElement("li");
    const b = document.createElement("b");
    b.textContent = title;
    li.append(b);
    for (const [cls, txt] of lines) {
      if (!txt) continue;
      const sp = document.createElement("span");
      sp.className = cls;
      sp.textContent = txt;
      li.append(sp);
    }
    return li;
  }

  function renderDevices(d) {
    const cams = d.cameras || [], usb = d.usb || [], ev = d.events || [], pend = d.csi_pending || [];
    state.devicesLast = d;
    fillList($("cam-list"), cams, (c) => [c.name || "Kamera", c.dev, c.kind]);
    $("cam-empty").hidden = cams.length > 0 || pend.length > 0;

    $("csi-pending").hidden = $("csi-setup").hidden = !pend.length;
    if (pend.length) {
      const p = pend[0];
      setText($("csi-pending-t"), p.overlay
        ? `${p.name} ${p.connector} konnektörüne takılı ama sürücüsü kapalı.`
        : `${p.name} ${p.connector} konnektörüne takılı, ama bu konnektör için kartta hazır ayar yok. Kamerayı CSI0'a (Ethernet soketine uzak olan konnektör) tak.`);
      $("csi-setup").hidden = !p.overlay;
      if (p.overlay) {
        const cmd = `sudo cp /boot/uEnv.txt /boot/uEnv.txt.yedek\nsudo sed -i '/^overlays=/ s/$/ ${p.overlay}/' /boot/uEnv.txt\nsudo reboot`;
        const host = $("csi-cmd");
        if (host.dataset.cmd !== cmd) {
          host.dataset.cmd = cmd;
          host.replaceChildren(codeBlock(cmd));
        }
      }
    }

    const pv = d.preview || {};
    $("preview").hidden = !pv.available;

    $("usb-list").replaceChildren(...usb.map((u) => devItem(u.name || u.product || u.kind, [
      ["dev-hint", u.hint],
      ["dev-meta", [u.maker, u.id, ...(u.nodes || [])].filter(Boolean).join(" · ")],
    ])));
    $("usb-empty").hidden = usb.length > 0;
    renderI2c(d.i2c);

    const ol = $("dev-events");
    ol.replaceChildren(...ev.slice().reverse().map((e) => {
      const li = document.createElement("li");
      const ago = document.createElement("span");
      ago.className = "ago";
      ago.textContent = fmtAgo(e.ago);
      const text = document.createElement("span");
      const it = e.item || {};
      const name = it.name || it.product || it.kind || "Cihaz";
      const node = (it.nodes || [])[0] || (e.what === "camera" ? it.dev : "");
      text.textContent = `${name} ${e.change === "added" ? "takıldı" : "çıkarıldı"}${node && e.change === "added" ? ` (${node})` : ""}`;
      li.append(ago, text);
      return li;
    }));
    $("dev-events-empty").hidden = ev.length > 0;

    setText($("c-cam"), cams.length ? `${cams.length} kamera takılı` : pend.length ? "Kamera var, sürücüsü kapalı" : "Kamera takılı değil");
    setText($("c-cam-n"), cams.length
      ? cams.map((c) => c.name).join(", ")
      : usb.length ? `${usb.length} USB cihazı takılı: ${usb.map((u) => u.name || u.product || u.kind).join(", ")}` : "Kamera ya da USB cihazı takınca burada görünür.");
  }

  function renderI2c(r) {
    const ul = $("i2c-list");
    if (!r) { ul.replaceChildren(); setText($("i2c-when"), ""); return; }
    if (r.error) { ul.replaceChildren(devItem("Taranamadı", [["dev-hint", r.error]])); return; }
    const items = r.devices.map((x) => devItem(`${x.addr}: ${x.guess}`, [["dev-meta", x.in_use ? "Kartta bir sürücü bu adresi kullanıyor" : `/dev/i2c-${r.bus}`]]));
    ul.replaceChildren(...(items.length ? items : [devItem("Cihaz bulunamadı", [["dev-hint", `/dev/i2c-${r.bus} hattında yanıt veren bir modül yok. Bağlantıyı ve beslemeyi (3,3 V) kontrol et.`]])]));
  }
  $("i2c-scan").addEventListener("click", async () => {
    setText($("i2c-when"), "Taranıyor…");
    try {
      const r = await fetch("/api/devices", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "scan" }) });
      const d = await r.json();
      if (d.devices) renderDevices(d.devices);
      setText($("i2c-when"), "Tarandı.");
    } catch (e) {
      setText($("i2c-when"), "Karta ulaşılamadı.");
    }
  });

  // live camera preview: asks the board for one PNG at a time while the page is open
  const cam = { on: false, url: null, n: 0, t0: 0 };
  async function camLoop() {
    while (cam.on) {
      if (location.hash !== "#/kamera" || document.hidden) { await new Promise((r) => setTimeout(r, 500)); continue; }
      try {
        const r = await fetch(`/api/camera/frame?t=${Date.now()}`, { cache: "no-store" });
        if (r.status === 200) {
          const blob = await r.blob();
          const url = URL.createObjectURL(blob);
          $("cam-img").src = url;
          if (cam.url) URL.revokeObjectURL(cam.url);
          cam.url = url;
          $("cam-msg").hidden = true;
          cam.n++;
          const now = performance.now();
          if (now - cam.t0 > 2000) { setText($("cam-fps"), `saniyede ${(cam.n * 1000 / (now - cam.t0)).toFixed(1)} kare`); cam.n = 0; cam.t0 = now; }
        } else if (r.status === 202) {
          setText($("cam-msg"), "Kamera açılıyor…");
          await new Promise((res) => setTimeout(res, 300));
        } else {
          const d = await r.json().catch(() => ({}));
          $("cam-msg").hidden = false;
          setText($("cam-msg"), `Görüntü alınamadı: ${d.error || r.status}`);
          await new Promise((res) => setTimeout(res, 1500));
        }
      } catch (e) {
        await new Promise((res) => setTimeout(res, 1000));
      }
      await new Promise((res) => setTimeout(res, 60));
    }
  }
  $("cam-start").addEventListener("click", () => {
    if (cam.on) return;
    cam.on = true; cam.n = 0; cam.t0 = performance.now();
    $("cam-start").hidden = true; $("cam-stop").hidden = false;
    $("cam-msg").hidden = false; setText($("cam-msg"), "Kamera açılıyor…");
    camLoop();
  });
  $("cam-stop").addEventListener("click", () => {
    cam.on = false;
    $("cam-start").hidden = false; $("cam-stop").hidden = true;
    $("cam-msg").hidden = false; setText($("cam-msg"), "Görüntü kapalı."); setText($("cam-fps"), "");
  });

  // ================================================================ "Kodu göster"
  function copyText(text, btn) {
    // navigator.clipboard needs https; the board serves plain http, so use a hidden textarea
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    ta.remove();
    const old = btn.textContent;
    btn.textContent = ok ? "Kopyalandı" : "Kopyalanamadı";
    setTimeout(() => { btn.textContent = old; }, 1500);
  }

  function codeBlock(text, lang) {
    const wrap = document.createElement("div");
    wrap.className = "codeblock";
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = text;
    pre.append(code);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "copy";
    btn.textContent = "Kopyala";
    btn.addEventListener("click", () => copyText(text, btn));
    if (lang) {
      const l = document.createElement("span");
      l.className = "lang";
      l.textContent = lang;
      wrap.append(l);
    }
    wrap.append(pre, btn);
    return wrap;
  }

  // plain <pre class="cmd"> blocks in the guides get the same copy button as "Kodu göster"
  for (const pre of document.querySelectorAll("pre.cmd")) pre.replaceWith(codeBlock(pre.textContent.trim()));

  function buildCodeViews() {
    const data = window.PANEL_CODE || {};
    for (const host of document.querySelectorAll(".code-view")) {
      const d = data[host.dataset.topic];
      if (!d) continue;
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "btn code-toggle";
      toggle.setAttribute("aria-expanded", "false");
      toggle.innerHTML = '<svg class="ico-s"><use href="#i-code"/></svg> <span>Kodu göster</span>';
      const panel = document.createElement("div");
      panel.className = "code-panel";
      panel.hidden = true;

      const intro = document.createElement("p");
      intro.textContent = d.intro;
      const tabs = document.createElement("div");
      tabs.className = "seg";
      tabs.setAttribute("role", "tablist");
      const term = document.createElement("div");
      const src = document.createElement("div");
      src.hidden = true;
      [["Terminal", term], ["Kaynak kod", src]].forEach(([label, pane], i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.setAttribute("role", "tab");
        b.setAttribute("aria-selected", String(i === 0));
        b.textContent = label;
        b.addEventListener("click", () => {
          for (const x of tabs.children) x.setAttribute("aria-selected", String(x === b));
          term.hidden = pane !== term;
          src.hidden = pane !== src;
        });
        tabs.append(b);
      });
      for (const t of d.terminal) {
        const note = document.createElement("p");
        note.className = "code-note";
        note.textContent = t.note;
        term.append(note, codeBlock(t.cmd, "Terminal"));
      }
      const file = document.createElement("p");
      file.className = "code-note";
      file.textContent = d.source.file;
      src.append(file, codeBlock(d.source.code, d.source.lang));
      if (d.source.link) {
        const a = document.createElement("a");
        a.href = d.source.link;
        a.target = "_blank";
        a.rel = "noopener";
        a.className = "code-link";
        a.textContent = `${d.source.linkText || "GitHub'da aç"} ↗`;
        src.append(a);
      }
      panel.append(intro, tabs, term, src);
      toggle.addEventListener("click", () => {
        panel.hidden = !panel.hidden;
        toggle.setAttribute("aria-expanded", String(!panel.hidden));
        toggle.querySelector("span").textContent = panel.hidden ? "Kodu göster" : "Kodu gizle";
      });
      host.append(toggle, panel);
    }
  }
  buildCodeViews();

  // ================================================================ board photos
  for (const b of document.querySelectorAll("[data-photo]")) {
    b.addEventListener("click", () => {
      for (const x of document.querySelectorAll("[data-photo]")) x.setAttribute("aria-selected", String(x === b));
      const img = $("board-photo");
      const back = b.dataset.photo === "arka";
      img.src = back ? "/static/img/kart-arka-etiketli.webp" : "/static/img/kart-on-etiketli.webp";
      img.alt = back ? "T3 Gemstone O1 kartının arka yüzü, parçalar etiketli" : "T3 Gemstone O1 kartının ön yüzü; işlemci, bellek, portlar ve konnektörler etiketli";
    });
  }

  // ================================================================ routing


  // ================================================================ compass calibration
  const FACE_NAMES = ["Yön 1", "Yön 2", "Yön 3", "Yön 4", "Yön 5", "Yön 6"];
  (function () {
    const box = $("mc-faces");
    FACE_NAMES.forEach((n) => {
      const s = document.createElement("span");
      s.textContent = n;
      box.append(s);
    });
  })();
  async function magcalCommand(action) {
    try {
      const r = await fetch("/api/magcal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const d = await r.json();
      if (d.magcal) renderMagcal(d.magcal);
    } catch (e) {
      setText($("mc-text"), "Karta ulaşılamadı.");
    }
  }
  $("mc-start").addEventListener("click", () => magcalCommand("start"));
  $("mc-cancel").addEventListener("click", () => magcalCommand("cancel"));
  $("mc-clear").addEventListener("click", () => magcalCommand("clear"));

  function renderMagcal(c) {
    if (!c) return;
    const imu = state.motion && state.motion.imu;
    const run = c.state === "collecting";
    $("mc-run").hidden = !run;
    $("mc-cancel").hidden = !run;
    $("mc-start").hidden = run;
    $("mc-start").disabled = !!(imu && !imu.mag);
    $("mc-start").textContent = c.saved ? "Yeniden ayarla" : "Pusulayı ayarla";
    $("mc-clear").hidden = run || !c.saved;
    const box = $("magcal");
    let text;
    if (run) {
      text = `Ölçüm toplanıyor… ${c.samples} ölçüm, ${Math.round(c.elapsed || 0)} / ${c.max_s} saniye. Altı yönün hepsi yeşil olunca ayar kendiliğinden biter.`;
      const faces = c.faces || [];
      // sensor axes +x -x +y -y +z -z -> names relative to the sensor; shown as a checklist
      [...$("mc-faces").children].forEach((el, i) => el.classList.toggle("ok", (faces[i] || 0) >= 8));
      $("mc-bar").style.width = `${Math.min(100, (100 * (c.elapsed || 0)) / c.max_s).toFixed(0)}%`;
      box.dataset.s = "wait";
    } else if (c.state === "failed") {
      text = c.message;
      box.dataset.s = "warn";
    } else if (c.state === "done") {
      text = `Pusula ayarlandı (${c.result ? c.result.samples : "?"} ölçüm). Yönü telefonundaki pusulayla karşılaştırabilirsin; birkaç derece fark normaldir.`;
      box.dataset.s = "ok";
    } else if (imu && !imu.mag) {
      text = "Pusula çipi şu an çalışmıyor. Kartı kapatıp açmak (sudo poweroff, sonra kabloyu çıkarıp takmak) genellikle düzeltir.";
      box.dataset.s = "warn";
    } else if (c.saved || (imu && imu.mag_cal)) {
      text = "Pusula ayarlı. Kartı başka bir yere taşıdıysan ya da yön tutmuyorsa yeniden ayarla.";
      box.dataset.s = "ok";
    } else {
      text = "Pusula henüz ayarlanmadı; gösterdiği yön yanlış olabilir. Ayarlamak yaklaşık bir dakika sürer.";
      box.dataset.s = "warn";
    }
    setText($("mc-text"), text);
  }

  // ================================================================ LEDs
  const LED_NAMES = { red: "Kırmızı", green: "Yeşil" };
  state.leds = null;
  function renderLeds(l) {
    if (!l) return;
    state.leds = l;
    for (const k of Object.keys(LED_NAMES)) {
      const v = l[k] || {};
      const cls = v.blinking ? "blink" : v.on ? "on" : "";
      for (const id of [`c-led-${k}`, `l-${k}`]) {
        const el = $(id);
        el.classList.toggle("on", cls === "on");
        el.classList.toggle("blink", cls === "blink");
      }
      setText($(`l-${k}-s`), !l.available ? "—" : v.blinking ? "Yanıp sönüyor" : v.on ? "Yanıyor" : "Sönük");
    }
    const can = l.available && l.writable;
    $("led-fail").hidden = can;
    $("led-setup").hidden = !l.available || l.writable;
    setText($("led-fail-t"), !l.available
      ? "Bu kartta kırmızı ve yeşil ışık bulunamadı."
      : "Işıkları yakmak için bir kerelik kurulum gerekiyor. Aşağıdaki komutu kartta bir kez çalıştırman yeterli.");
    for (const b of document.querySelectorAll("button[data-led]")) b.disabled = !can;
    setText($("c-led-n"), !l.available ? "Işık bulunamadı" : !l.writable ? "Bir kerelik kurulum gerekiyor"
      : ["red", "green"].map((k) => `${LED_NAMES[k]} ${l[k] && (l[k].blinking ? "yanıp sönüyor" : l[k].on ? "yanıyor" : "sönük")}`).join(", "));
    testUpdate();
  }

  async function ledCommand(led, mode) {
    const msg = $("led-msg");
    try {
      const r = await fetch("/api/led", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ led, mode }),
      });
      const d = await r.json();
      if (d.leds) renderLeds(d.leds);
      setText(msg, d.ok ? "" : "Işık değiştirilemedi. Kurulum adımını yaptın mı?");
      msg.dataset.s = d.ok ? "ok" : "warn";
      return !!d.ok;
    } catch (e) {
      msg.dataset.s = "warn";
      setText(msg, "Karta ulaşılamadı.");
      return false;
    }
  }
  for (const b of document.querySelectorAll("button[data-led]")) {
    b.addEventListener("click", () => ledCommand(b.dataset.led, b.dataset.mode));
  }

  // ================================================================ self test
  const TESTS = [
    { id: "imu", title: "Hareket sensörü" },
    { id: "mag", title: "Pusula" },
    { id: "baro", title: "Basınç sensörü" },
    { id: "env", title: "Sıcaklık ve nem sensörü" },
    { id: "heat", title: "İşlemcinin sıcaklığı" },
    { id: "space", title: "Bellek ve depolama" },
    { id: "net", title: "Bağlantı" },
    { id: "dev", title: "Takılan cihazlar" },
    { id: "shake", title: "Kartı salla", you: true },
    { id: "blow", title: "Kartın üstüne üfle", you: true },
    { id: "led", title: "Işıklara bak", you: true },
  ];
  const test = {};
  function testReset() {
    test.shake = false;
    test.peak = 0;
    test.blow = false;
    test.hum = [];
    test.led = "idle"; // idle | asked | ok | fail
    testUpdate();
  }
  const checkEls = {};
  for (const t of TESTS) {
    const li = document.createElement("li");
    li.className = "check" + (t.you ? " you" : "");
    li.innerHTML = '<svg class="ico"><use href="#i-wait"/></svg><div><b></b><span></span><div class="check-act"></div></div>';
    li.querySelector("b").textContent = t.title;
    $("checks").append(li);
    checkEls[t.id] = li;
  }
  // the LED step needs buttons
  (function () {
    const act = checkEls.led.querySelector(".check-act");
    const go = Object.assign(document.createElement("button"), { type: "button", className: "btn", textContent: "Işıkları yak" });
    const yes = Object.assign(document.createElement("button"), { type: "button", className: "btn btn-primary", textContent: "Gördüm" });
    const no = Object.assign(document.createElement("button"), { type: "button", className: "btn btn-quiet", textContent: "Görmedim" });
    go.addEventListener("click", async () => { if (await ledCommand("both", "blink")) { test.led = "asked"; testUpdate(); } });
    yes.addEventListener("click", () => { test.led = "ok"; testUpdate(); });
    no.addEventListener("click", () => { test.led = "fail"; testUpdate(); });
    act.append(go, yes, no);
    test.ledBtns = { go, yes, no };
  })();
  $("t-restart").addEventListener("click", testReset);

  function setCheck(id, s, text) {
    const li = checkEls[id];
    li.dataset.s = s;
    const use = li.querySelector("use");
    if (use.getAttribute("href") !== ICON[s]) use.setAttribute("href", ICON[s]);
    setText(li.querySelector("span"), text);
    return s;
  }

  function testMotion(m) {
    const imu = m && m.imu;
    if (!imu || test.shake || !(m.age < 0.6)) return;
    const dev = Math.abs(Math.hypot(imu.ax, imu.ay, imu.az) - 1);
    test.peak = Math.max(test.peak, dev);
    if (dev > 0.6) test.shake = true;
  }
  function testSystem(s) {
    const env = s && s.env;
    if (!env || test.blow) return;
    test.hum.push(env.humidity);
    if (test.hum.length > 30) test.hum.shift();
    if (env.humidity - Math.min(...test.hum) >= 3) test.blow = true;
  }

  function testUpdate() {
    if (!test.hum) return;
    const m = state.motion, s = state.system, h = state.health || {};
    const res = [];
    const imu = m && m.imu;
    res.push(!m ? setCheck("imu", "wait", "Bekleniyor…")
      : m.imu_state === "calibrating" ? setCheck("imu", "wait", "Ayarlanıyor; kartı birkaç saniye kıpırdatma.")
      : imu && m.age < 1 ? setCheck("imu", "ok", `Çalışıyor. ${poseText(rel(imu).roll, rel(imu).pitch, true)}`)
      : setCheck("imu", "crit", "Ölçüm gelmiyor."));
    res.push(!m ? setCheck("mag", "wait", "Bekleniyor…")
      : imu && imu.mag ? (imu.mag_cal ? setCheck("mag", "ok", "Çalışıyor ve ayarlı.")
        : setCheck("mag", "warn", "Sensör çalışıyor ama ayarlanmadı; gösterdiği yön yanlış olabilir. Hareket ve eğim sayfasında \"Pusulayı ayarla\"ya bas."))
      : setCheck("mag", "warn", "Kapalı ya da ölçüm gelmiyor."));
    const b = m && m.baro;
    res.push(!m ? setCheck("baro", "wait", "Bekleniyor…")
      : b && b.pressure > 260 && b.pressure < 1260 ? setCheck("baro", "ok", `Çalışıyor: ${fixed(b.pressure, 1)} hPa.`)
      : setCheck("baro", "crit", "Ölçüm gelmiyor."));
    const env = s && s.env;
    res.push(!s ? setCheck("env", "wait", "Bekleniyor…")
      : env ? setCheck("env", "ok", `Çalışıyor: ${fixed(env.temp, 1)} °C, nem ${pct(env.humidity)}.`)
      : setCheck("env", "crit", "Ölçüm gelmiyor."));
    res.push(h.tmax == null ? setCheck("heat", "wait", "Bekleniyor…")
      : setCheck("heat", h.tS, h.tS === "ok" ? `Normal: ${fixed(h.tmax, 0)} °C.` : `Çok sıcak: ${fixed(h.tmax, 0)} °C. Kartın havalandığından emin ol.`));
    const sp = [h.memS, h.diskS];
    res.push(h.memPct == null ? setCheck("space", "wait", "Bekleniyor…")
      : setCheck("space", sp.includes("crit") ? "crit" : sp.includes("warn") ? "warn" : "ok",
        `Bellek ${pct(h.memPct)} dolu, depolama ${pct(h.diskPct)} dolu.`));
    const net = $("c-net").textContent.trim();
    res.push(!s ? setCheck("net", "wait", "Bekleniyor…")
      : setCheck("net", net === "Ağ bağlantısı yok" ? "warn" : "ok", net ? `${net}. Adres: ${location.host}` : location.host));
    const d = (s && s.devices) || state.devices;
    if (d) {
      const cams = (d.cameras || []).length, usb = (d.usb || []).length;
      res.push(setCheck("dev", "ok", cams + usb === 0 ? "Şu an takılı kamera ya da USB cihazı yok. Takarsan burada ve Takılan cihazlar sayfasında görünür."
        : [cams && `${cams} kamera`, usb && `${usb} USB cihazı`].filter(Boolean).join(", ") + " takılı."));
    } else res.push(setCheck("dev", "wait", "Bekleniyor…"));

    res.push(test.shake ? setCheck("shake", "ok", "Hareket sensörü sarsıntıyı hissetti.")
      : setCheck("shake", "you", `Kartı elinde tut ve hafifçe salla.${test.peak > 0.15 ? " Biraz daha güçlü." : ""}`));
    const hum = test.hum, hNow = hum[hum.length - 1];
    res.push(test.blow ? setCheck("blow", "ok", "Nefesindeki nemi algıladı.")
      : setCheck("blow", "you", hNow == null ? "Nem sensörü bekleniyor…"
        : `Kartın üstüne yakından birkaç saniye üfle. Nefes nemli olduğu için nem artmalı (şu an ${pct(hNow)}).`));
    const L = state.leds;
    const ledOk = L && L.available && L.writable;
    const bt = test.ledBtns;
    bt.go.hidden = !ledOk || test.led === "ok";
    bt.yes.hidden = bt.no.hidden = test.led !== "asked";
    res.push(!L ? setCheck("led", "wait", "Bekleniyor…")
      : !ledOk ? setCheck("led", "warn", "Işıkları yakmak için bir kerelik kurulum gerekiyor (Işıklar sayfasına bak).")
      : test.led === "ok" ? setCheck("led", "ok", "Işıklar çalışıyor.")
      : test.led === "fail" ? setCheck("led", "crit", "Işıklar yanmadı. Bir daha dene; yine yanmazsa forumda sor.")
      : test.led === "asked" ? setCheck("led", "you", "Kırmızı ve yeşil ışık yanıp sönüyor mu?")
      : setCheck("led", "you", "Düğmeye bas, kartın üstündeki kırmızı ve yeşil ışığa bak."));

    const bad = res.filter((r) => r === "crit").length, warn = res.filter((r) => r === "warn").length;
    const you = res.filter((r) => r === "you").length, wait = res.filter((r) => r === "wait").length;
    let sum, st;
    if (bad) { st = "crit"; sum = `${bad} şeyde sorun var; kırmızı satırlara bak.`; }
    else if (wait) { st = "wait"; sum = "Test ediliyor…"; }
    else if (you) { st = warn ? "warn" : "wait"; sum = `Kart kendi testlerini geçti${warn ? " (sarı satırlara bak)" : ""}. Senin yapacağın ${you} adım kaldı.`; }
    else if (warn) { st = "warn"; sum = "Önemli bir sorun yok; sarı satırlara bak."; }
    else { st = "ok"; sum = "Hepsi tamam: kartın her şeyi çalışıyor."; }
    setStatus($("t-sum"), st === "you" ? "wait" : st, sum);
    setText($("c-test-n"), bad ? `${bad} şeyde sorun var` : wait ? "Bir dakika sürer; iki adımda senin yardımın gerekir." : you ? "Kart kendi testlerini geçti. Kalan adımlar için dokun." : "Hepsi tamam");
  }

  const TITLES = { home: "T3 Gemstone O1", test: "Kartı test et", isiklar: "Işıklar", baslarken: "Başlarken", baglan: "Karta bağlan", hareket: "Hareket ve eğim", sicaklik: "Sıcaklık ve nem", basinc: "Hava basıncı", saglik: "Kartın sağlığı", baglanti: "Bağlantı", kamera: "Kameralar ve cihazlar" };
  const HOME_SECTIONS = { olcumler: "olcumler", kart: "kart", gelistirici: "gelistirici" };
  let firstRoute = true;
  function route() {
    const name = (location.hash.replace(/^#\/?/, "") || "home").split("/")[0];
    if (name === "iletisim") {
      // the contact bar is the footer of every page: stay on the current page and scroll down
      if (firstRoute) for (const sec of document.querySelectorAll(".view")) sec.hidden = sec.dataset.view !== "home";
      firstRoute = false;
      $("iletisim").scrollIntoView({ block: "start" });
      return;
    }
    const section = HOME_SECTIONS[name];
    const view = section ? "home" : TITLES[name] ? name : "home";
    for (const sec of document.querySelectorAll(".view")) sec.hidden = sec.dataset.view !== view;
    document.title = view === "home" ? "T3 Gemstone O1" : `${TITLES[view]} · T3 Gemstone O1`;
    for (const a of document.querySelectorAll(".nav a")) {
      a.toggleAttribute("aria-current", a.getAttribute("href") === `#/${name}`);
    }
    if (section) {
      const el = document.getElementById(section);
      if (el) el.scrollIntoView({ block: "start" });
    } else {
      window.scrollTo(0, 0);
    }
    if (!firstRoute) {
      const h1 = section ? document.querySelector(`#${section} h2`) : document.querySelector(`.view[data-view="${view}"] h1`);
      if (h1) { h1.setAttribute("tabindex", "-1"); h1.focus({ preventScroll: !!section }); }
    }
    firstRoute = false;
  }
  window.addEventListener("hashchange", route);

  // ================================================================ freeze (view only)
  const freezeBtn = $("freeze");
  freezeBtn.addEventListener("click", () => {
    state.frozen = !state.frozen;
    freezeBtn.setAttribute("aria-pressed", String(state.frozen));
    freezeBtn.textContent = state.frozen ? "Devam" : "Dondur";
    watchdog();
  });

  // ================================================================ connection
  let es = null, backoff = 2000, reconnectAt = 0;
  function connect() {
    if (es) es.close();
    es = new EventSource("/api/stream");
    es.addEventListener("open", () => { state.connected = true; backoff = 2000; });
    es.addEventListener("motion", (e) => {
      state.eventAt = performance.now();
      if (state.frozen) return;
      try { onMotion(JSON.parse(e.data)); } catch (err) { console.error(err); }
    });
    es.addEventListener("system", (e) => {
      state.eventAt = performance.now();
      if (state.frozen) return;
      try { onSystem(JSON.parse(e.data)); } catch (err) { console.error(err); }
    });
    es.addEventListener("error", () => { state.connected = false; });
  }

  function watchdog() {
    const now = performance.now();
    // EventSource stops for good after some failures (e.g. a non-200 reply); rebuild it.
    const dead = !es || es.readyState === 2 || (state.eventAt && now - state.eventAt > 5000);
    if (dead && now >= reconnectAt) {
      reconnectAt = now + backoff;
      backoff = Math.min(backoff * 2, 15000);
      connect();
    }

    const age = state.eventAt ? (now - state.eventAt) / 1000 : null;
    let st, text;
    if (state.frozen) { st = "frozen"; text = "Donduruldu"; }
    else if (!state.eventAt) { st = "connecting"; text = "Bağlanıyor"; }
    else if (age < 3) { st = "live"; text = "Canlı"; }
    else { st = "down"; text = `Bağlantı koptu · son ölçüm ${fmtAgo(age)}`; }
    $("live").dataset.state = st;
    setText($("live-text"), text);

    const alert = $("alert");
    alert.hidden = st !== "down";
    if (st === "down") setText(alert, "Kartla bağlantı koptu. Ekrandaki değerler son alınan ölçümler; bağlantı kendiliğinden yeniden kurulmaya çalışılıyor.");
    document.body.classList.toggle("is-stale", st === "down");

    if (state.uptime != null) setText($("h-uptime"), fmtDur(state.uptime + (now - state.uptimeAt) / 1000));
  }

  // ================================================================ render loop
  let lastFrame = 0;
  function frame(ts) {
    if (ts - lastFrame > 66 && !state.frozen) {
      lastFrame = ts;
      for (const c of charts) if (c.visible()) c.draw(ts);
    }
    requestAnimationFrame(frame);
  }

  // ================================================================ start
  async function loadSnapshot() {
    try {
      const r = await fetch("/api/snapshot", { cache: "no-store" });
      const d = await r.json();
      const now = performance.now();
      const h = d.motion.history;
      if (h && h.t) {
        h.t.forEach((t, i) => {
          const tm = now + t * 1000;
          const an = Math.hypot(h.ax[i], h.ay[i], h.az[i]);
          C.shake.push(tm, [isFinite(an) ? Math.abs(an - 1) : null]);
          C.accel.push(tm, [h.ax[i], h.ay[i], h.az[i]]);
          C.gyro.push(tm, [h.gx[i], h.gy[i], h.gz[i]]);
        });
      }
      const sh = d.system.history || {};
      const seed = (arr, chart) => (arr || []).forEach((v, i, a) => chart.push(now - (a.length - 1 - i) * 1000, [v]));
      seed(sh.env_temp, C.temp);
      seed(sh.humidity, C.hum);
      seed(sh.pressure, C.press);
      seed(sh.cpu_temp, C.cputemp);
      seed(sh.cpu, C.cpu);
      (sh.pressure || []).slice(-600).forEach((v) => pressHist.push(v));
      state.eventAt = now;
      onMotion(d.motion);
      onSystem({ ...d.system, messages: d.motion.messages, devices: d.devices, leds: d.leds, magcal: d.magcal });
    } catch (e) {
      console.warn("snapshot failed", e);
    }
  }

  testReset();
  route();
  loadSnapshot().then(connect);
  setInterval(watchdog, 1000);
  requestAnimationFrame(frame);
})();
