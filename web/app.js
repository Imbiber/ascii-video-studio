const DEFAULT_RAMP = " .:-=+*#%@";
const DENSE_RAMP =
  " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";

const THEME_COLORS = {
  color: null,
  green: "#55ff7d",
  amber: "#ffb848",
  white: "#ebf0f5",
  nether: null,
  lava: null,
  diamond: null,
  cyberpunk: null,
  rainbow: null,
};

const GRADIENT_STOPS = {
  nether: [
    [46, 16, 101],
    [147, 51, 234],
    [232, 121, 249],
    [253, 224, 255],
  ],
  lava: [
    [69, 10, 10],
    [220, 38, 38],
    [249, 115, 22],
    [254, 240, 138],
  ],
  diamond: [
    [8, 47, 73],
    [2, 132, 199],
    [34, 211, 238],
    [224, 242, 254],
  ],
  cyberpunk: [
    [112, 26, 117],
    [236, 72, 153],
    [56, 189, 248],
    [224, 247, 255],
  ],
};

function buildPaletteLUT(stops) {
  const lut = new Array(256);
  const segCount = stops.length - 1;
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * segCount;
    const idx = Math.min(segCount - 1, Math.floor(t));
    const frac = t - idx;
    const a = stops[idx];
    const b = stops[idx + 1];
    const r = Math.round(a[0] + (b[0] - a[0]) * frac);
    const g = Math.round(a[1] + (b[1] - a[1]) * frac);
    const bl = Math.round(a[2] + (b[2] - a[2]) * frac);
    lut[i] = `rgb(${r},${g},${bl})`;
  }
  return lut;
}

const GRADIENT_LUTS = Object.fromEntries(
  Object.entries(GRADIENT_STOPS).map(([name, stops]) => [name, buildPaletteLUT(stops)])
);

const els = {
  visitCounter: document.getElementById("visitCounter"),
  visitCount: document.getElementById("visitCount"),
  webcamBtn: document.getElementById("webcamBtn"),
  demoBtn: document.getElementById("demoBtn"),
  dropzone: document.getElementById("dropzone"),
  fileInput: document.getElementById("fileInput"),
  fileInfo: document.getElementById("fileInfo"),
  colsInput: document.getElementById("colsInput"),
  colsVal: document.getElementById("colsVal"),
  fpsPills: Array.from(document.querySelectorAll("#fpsPills .fps-pill")),
  fpsVal: document.getElementById("fpsVal"),
  rotatePills: Array.from(document.querySelectorAll("#rotatePills .rotate-pill")),
  rotateVal: document.getElementById("rotateVal"),
  introInput: document.getElementById("introInput"),
  introVal: document.getElementById("introVal"),
  speedInput: document.getElementById("speedInput"),
  speedVal: document.getElementById("speedVal"),
  contrastInput: document.getElementById("contrastInput"),
  contrastVal: document.getElementById("contrastVal"),
  themePills: Array.from(document.querySelectorAll("#themePills .theme-pill")),
  sharpenInput: document.getElementById("sharpenInput"),
  denseInput: document.getElementById("denseInput"),
  invertInput: document.getElementById("invertInput"),
  muteInput: document.getElementById("muteInput"),
  canvas: document.getElementById("asciiCanvas"),
  emptyOverlay: document.getElementById("emptyOverlay"),
  playPauseBtn: document.getElementById("playPauseBtn"),
  replayBtn: document.getElementById("replayBtn"),
  seekBar: document.getElementById("seekBar"),
  timeCounter: document.getElementById("timeCounter"),
  speedPills: Array.from(document.querySelectorAll("#speedPills .speed-pill")),
  video: document.getElementById("hiddenVideo"),
};

const ctx = els.canvas.getContext("2d");
const sampleCanvas = document.createElement("canvas");
const sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
const demoCanvas = document.createElement("canvas");
demoCanvas.width = 640;
demoCanvas.height = 360;
const demoCtx = demoCanvas.getContext("2d");

const state = {
  mode: "idle", // "idle" | "video" | "webcam" | "demo"
  objectUrl: null,
  webcamStream: null,
  cols: 120,
  rows: 38,
  cellW: 8,
  cellH: 14,
  marginX: 16,
  marginY: 16,
  paused: false,
  inIntro: false,
  introElapsed: 0,
  introSeconds: 2.0,
  particles: [],
  contrastLow: 16,
  contrastHigh: 240,
  contrastInitialized: false,
  introSeekProbeDone: false,
  theme: "color",
  targetFps: 30,
  rotation: 0,
  srcWidth: 640,
  srcHeight: 360,
  logicalWidth: 960,
  logicalHeight: 540,
  dpr: 1,
  demoTime: 0,
  lastRenderTime: 0,
  lastLoopTick: 0,
  rafId: null,
};

function formatBytes(bytes) {
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function setStatus(message, isError = false) {
  if (!isError) {
    els.fileInfo.classList.remove("error");
    return;
  }
  els.fileInfo.textContent = message;
  els.fileInfo.classList.add("error");
}

function easeOutCubic(t) {
  const c = Math.max(0, Math.min(1, t));
  return 1 - (1 - c) ** 3;
}

function getActiveRamp() {
  const base = els.denseInput.checked ? DENSE_RAMP : DEFAULT_RAMP;
  return els.invertInput.checked ? base.split("").reverse().join("") : base;
}

function updateGridGeometry(srcW, srcH) {
  state.srcWidth = srcW;
  state.srcHeight = srcH;
  const swapped = state.rotation === 90 || state.rotation === 270;
  const effW = swapped ? srcH : srcW;
  const effH = swapped ? srcW : srcH;

  const cols = parseInt(els.colsInput.value, 10) || 120;
  const rows = Math.max(1, Math.round(cols * (effH / effW) * 0.55));
  state.cols = cols;
  state.rows = rows;

  sampleCanvas.width = cols;
  sampleCanvas.height = rows;

  const wrap = els.canvas.parentElement;
  const wrapW = wrap && wrap.clientWidth > 0 ? wrap.clientWidth : 960;
  const wrapH = wrap && wrap.clientHeight > 0 ? wrap.clientHeight : 600;
  const fitWidthByHeight = wrapH * (effW / effH);
  const targetWidth = Math.max(420, Math.min(1120, Math.round(Math.min(wrapW, fitWidthByHeight))));
  const fontSize = Math.max(8, Math.floor((targetWidth - 24) / (cols * 0.62)));
  const fontSpec = `600 ${fontSize}px "JetBrains Mono", Menlo, Consolas, monospace`;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.font = fontSpec;
  const metrics = ctx.measureText("M");
  state.cellW = Math.max(5, Math.ceil(metrics.width));
  state.cellH = Math.max(8, Math.ceil(fontSize * 1.12));
  state.marginX = 12;
  state.marginY = 12;

  const rawW = cols * state.cellW + state.marginX * 2;
  const rawH = rows * state.cellH + state.marginY * 2;
  const logicalW = rawW + (rawW % 2);
  const logicalH = rawH + (rawH % 2);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  state.logicalWidth = logicalW;
  state.logicalHeight = logicalH;
  state.dpr = dpr;

  els.canvas.width = Math.round(logicalW * dpr);
  els.canvas.height = Math.round(logicalH * dpr);
  els.canvas.style.aspectRatio = `${logicalW} / ${logicalH}`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = fontSpec;
  ctx.textBaseline = "top";
}

function refreshGridForCurrentSource() {
  if (state.mode === "video") {
    updateGridGeometry(els.video.videoWidth || state.srcWidth, els.video.videoHeight || state.srcHeight);
  } else if (state.mode === "demo") {
    updateGridGeometry(demoCanvas.width, demoCanvas.height);
  } else if (state.mode === "webcam") {
    updateGridGeometry(els.video.videoWidth || state.srcWidth, els.video.videoHeight || state.srcHeight);
  }
  if (state.inIntro) {
    state.particles = [];
  }
  if (!state.inIntro && state.mode !== "idle") {
    renderCurrentSourceFrame();
  }
}

function drawProceduralDemo(t) {
  const w = demoCanvas.width;
  const h = demoCanvas.height;
  const grad = demoCtx.createRadialGradient(w * 0.5, h * 0.5, 20, w * 0.5, h * 0.5, w * 0.55);
  grad.addColorStop(0, "#1d3b2b");
  grad.addColorStop(1, "#050709");
  demoCtx.fillStyle = grad;
  demoCtx.fillRect(0, 0, w, h);

  // Guitar-string waves
  for (let s = 0; s < 5; s++) {
    const baseY = h * (0.28 + s * 0.11);
    const amp = 18 * Math.sin(t * (s + 2));
    demoCtx.strokeStyle = `rgb(${80 + s * 35}, 220, ${255 - s * 30})`;
    demoCtx.lineWidth = 2.5;
    demoCtx.beginPath();
    for (let x = 0; x <= w; x += 6) {
      const y = baseY + amp * Math.sin(x * 0.025 + t * 4 + s);
      if (x === 0) demoCtx.moveTo(x, y);
      else demoCtx.lineTo(x, y);
    }
    demoCtx.stroke();
  }

  // Orbiting spheres
  const orbs = [
    { rx: 170, ry: 85, phase: 0, color: "#5affa0" },
    { rx: 140, ry: 75, phase: Math.PI, color: "#ffa046" },
  ];
  orbs.forEach((orb, idx) => {
    const ox = w * 0.5 + orb.rx * Math.cos(t * 2 + orb.phase);
    const oy = h * 0.5 + orb.ry * Math.sin(t * 2 + orb.phase);
    const radius = 42 + 10 * Math.sin(t * 3 + idx);
    demoCtx.fillStyle = orb.color;
    demoCtx.beginPath();
    demoCtx.arc(ox, oy, radius, 0, Math.PI * 2);
    demoCtx.fill();

    demoCtx.fillStyle = "#ffffff";
    demoCtx.beginPath();
    demoCtx.arc(ox - radius * 0.3, oy - radius * 0.3, Math.max(5, radius * 0.24), 0, Math.PI * 2);
    demoCtx.fill();
  });
}

function percentileFromHistogram(hist, totalPixels, pct) {
  const target = Math.floor((totalPixels - 1) * pct);
  let acc = 0;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc > target) return b;
  }
  return 255;
}

function sharpenLuminance(rawLum, cols, rows, amount = 0.55) {
  const out = new Float32Array(rawLum.length);
  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    const upOff = Math.max(0, r - 1) * cols;
    const dnOff = Math.min(rows - 1, r + 1) * cols;
    for (let c = 0; c < cols; c++) {
      const idx = rowOff + c;
      const center = rawLum[idx];
      const left = rawLum[rowOff + Math.max(0, c - 1)];
      const right = rawLum[rowOff + Math.min(cols - 1, c + 1)];
      const up = rawLum[upOff + c];
      const down = rawLum[dnOff + c];
      const boosted = center + amount * (4 * center - left - right - up - down);
      out[idx] = Math.max(0, Math.min(255, boosted));
    }
  }
  return out;
}

function sampleSourceToAscii(sourceElement, mirror = false) {
  const cols = state.cols;
  const rows = state.rows;

  const swapped = state.rotation === 90 || state.rotation === 270;
  const drawW = swapped ? rows : cols;
  const drawH = swapped ? cols : rows;

  sampleCtx.save();
  sampleCtx.imageSmoothingEnabled = true;
  sampleCtx.imageSmoothingQuality = "high";
  sampleCtx.translate(cols / 2, rows / 2);
  if (mirror) {
    sampleCtx.scale(-1, 1);
  }
  if (state.rotation !== 0) {
    sampleCtx.rotate((state.rotation * Math.PI) / 180);
  }
  sampleCtx.drawImage(sourceElement, -drawW / 2, -drawH / 2, drawW, drawH);
  sampleCtx.restore();

  const rgba = sampleCtx.getImageData(0, 0, cols, rows).data;
  const totalPixels = cols * rows;
  const rawLum = new Float32Array(totalPixels);

  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4;
    rawLum[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }

  const lum = els.sharpenInput.checked ? sharpenLuminance(rawLum, cols, rows, 0.55) : rawLum;
  const hist = new Uint32Array(256);
  for (let i = 0; i < totalPixels; i++) {
    hist[Math.min(255, Math.max(0, lum[i] | 0))] += 1;
  }

  const frameLow = percentileFromHistogram(hist, totalPixels, 0.03);
  const frameHigh = percentileFromHistogram(hist, totalPixels, 0.97);

  // Smooth percentile contrast bounds to prevent flicker while avoiding outlier washout
  if (!state.contrastInitialized) {
    state.contrastLow = frameLow;
    state.contrastHigh = frameHigh;
    state.contrastInitialized = true;
  } else {
    state.contrastLow = state.contrastLow * 0.8 + frameLow * 0.2;
    state.contrastHigh = state.contrastHigh * 0.8 + frameHigh * 0.2;
  }
  let low = state.contrastLow;
  let high = state.contrastHigh;
  if (high - low < 24) {
    const mid = (low + high) * 0.5;
    low = Math.max(0, mid - 12);
    high = Math.min(255, mid + 12);
  }
  const span = Math.max(high - low, 1e-3);
  const contrast = parseFloat(els.contrastInput.value) || 1.3;

  const ramp = getActiveRamp();
  const rampLast = ramp.length - 1;
  const lines = new Array(rows);
  const norms = new Float32Array(totalPixels);

  for (let r = 0; r < rows; r++) {
    let rowStr = "";
    const rowOffset = r * cols;
    for (let c = 0; c < cols; c++) {
      const linear = (lum[rowOffset + c] - low) / span;
      const norm = Math.max(0, Math.min(1, (linear - 0.5) * contrast + 0.5));
      norms[rowOffset + c] = norm;
      const idx = Math.round(norm * rampLast);
      rowStr += ramp[idx];
    }
    lines[r] = rowStr;
  }

  return { lines, rgba, norms };
}

function getThemedGlyphColor(theme, snapshot, row, col, offset, timeSec) {
  const fixedColor = THEME_COLORS[theme];
  if (fixedColor !== null && fixedColor !== undefined) {
    return fixedColor;
  }
  const norm = snapshot.norms[offset];
  const lut = GRADIENT_LUTS[theme];
  if (lut) {
    return lut[Math.min(255, Math.max(0, Math.round(norm * 255)))];
  }
  if (theme === "rainbow") {
    const hue = Math.round((col * 4 + row * 5 + timeSec * 110) % 360);
    const light = Math.round(35 + norm * 45);
    return `hsl(${hue},95%,${light}%)`;
  }
  const p = offset * 4;
  return `rgb(${snapshot.rgba[p]},${snapshot.rgba[p + 1]},${snapshot.rgba[p + 2]})`;
}

function renderAsciiSnapshot(snapshot) {
  const { lines } = snapshot;
  ctx.fillStyle = "#06080b";
  ctx.fillRect(0, 0, state.logicalWidth, state.logicalHeight);

  const theme = state.theme;
  const fixedColor = THEME_COLORS[theme];
  const useFixedColor = fixedColor !== null && fixedColor !== undefined;
  const timeSec = performance.now() / 1000;
  if (useFixedColor) {
    ctx.fillStyle = fixedColor;
  }

  for (let r = 0; r < lines.length; r++) {
    const line = lines[r];
    const y = state.marginY + r * state.cellH;
    const rowOffset = r * state.cols;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === " ") continue;
      if (!useFixedColor) {
        ctx.fillStyle = getThemedGlyphColor(theme, snapshot, r, c, rowOffset + c, timeSec);
      }
      ctx.fillText(ch, state.marginX + c * state.cellW, y);
    }
  }
}

function buildParticlesFromSnapshot(snapshot) {
  const { lines } = snapshot;
  const particles = [];
  const maxX = Math.max(1, state.logicalWidth - state.cellW);
  const maxY = Math.max(1, state.logicalHeight - state.cellH);
  const timeSec = performance.now() / 1000;

  for (let r = 0; r < lines.length; r++) {
    const line = lines[r];
    const ty = state.marginY + r * state.cellH;
    const rowOffset = r * state.cols;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === " ") continue;
      particles.push({
        ch,
        sx: Math.random() * maxX,
        sy: Math.random() * maxY,
        tx: state.marginX + c * state.cellW,
        ty,
        rgb: getThemedGlyphColor(state.theme, snapshot, r, c, rowOffset + c, timeSec),
      });
    }
  }
  return particles;
}

function renderScatterStep(progress) {
  ctx.fillStyle = "#06080b";
  ctx.fillRect(0, 0, state.logicalWidth, state.logicalHeight);

  const eased = easeOutCubic(progress);
  const fixedColor = THEME_COLORS[state.theme];
  const useRgb = fixedColor === null;
  if (!useRgb) {
    ctx.fillStyle = fixedColor;
  }

  for (const p of state.particles) {
    if (useRgb) ctx.fillStyle = p.rgb;
    const x = p.sx + (p.tx - p.sx) * eased;
    const y = p.sy + (p.ty - p.sy) * eased;
    ctx.fillText(p.ch, x, y);
  }
}

function stopCurrentSource() {
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  if (state.webcamStream) {
    state.webcamStream.getTracks().forEach((t) => t.stop());
    state.webcamStream = null;
  }
  els.video.pause();
  els.video.removeAttribute("src");
  els.video.load();
  if (state.objectUrl) {
    URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
  }
}

function setControlsEnabled({ playback, seekable }) {
  els.playPauseBtn.disabled = !playback;
  els.replayBtn.disabled = !playback;
  els.seekBar.disabled = !seekable;
  for (const pill of els.speedPills) {
    pill.disabled = !seekable;
  }
}

function getPlaybackSpeed() {
  return Math.max(0.25, Math.min(4.0, parseFloat(els.speedInput.value) || 1.0));
}

function applyPlaybackSpeed(rawSpeed) {
  const speed = Math.max(0.25, Math.min(4.0, parseFloat(rawSpeed) || 1.0));
  els.speedInput.value = String(speed);
  els.speedVal.textContent = speed % 1 === 0 ? `${speed.toFixed(1)}x` : `${speed}x`;
  for (const pill of els.speedPills) {
    const pillVal = parseFloat(pill.dataset.speed);
    pill.classList.toggle("active", Math.abs(pillVal - speed) < 1e-6);
  }
  els.video.playbackRate = speed;
  return speed;
}

async function playVideoSafely() {
  els.video.playbackRate = getPlaybackSpeed();
  try {
    await els.video.play();
  } catch {
    if (!els.video.muted) {
      els.video.muted = true;
      els.muteInput.checked = true;
      try {
        await els.video.play();
        setStatus("Playing muted (mobile browser blocked unmuted autoplay — toggle Mute audio for sound).");
      } catch {
        // Ignore if user interaction is still needed
      }
    }
  }
}

function startIntroOnCurrentSource() {
  state.introSeconds = parseFloat(els.introInput.value) || 0;
  state.introElapsed = 0;
  state.inIntro = state.introSeconds > 0 && state.mode !== "webcam";

  if (!state.inIntro) {
    if (state.mode === "video") {
      playVideoSafely();
    }
    return;
  }

  if (state.mode === "video") {
    els.video.pause();
    if (els.video.readyState >= 2) {
      renderCurrentSourceFrame();
    }
  } else if (state.mode === "demo") {
    drawProceduralDemo(state.demoTime);
    const snap = sampleSourceToAscii(demoCanvas, false);
    state.particles = buildParticlesFromSnapshot(snap);
  }
}

function renderCurrentSourceFrame() {
  if (state.mode === "video") {
    if (els.video.readyState < 2) return;
    const snap = sampleSourceToAscii(els.video, false);
    if (state.inIntro && state.particles.length === 0) {
      state.particles = buildParticlesFromSnapshot(snap);
    } else if (!state.inIntro) {
      renderAsciiSnapshot(snap);
    }
  } else if (state.mode === "demo") {
    drawProceduralDemo(state.demoTime);
    const snap = sampleSourceToAscii(demoCanvas, false);
    if (state.inIntro && state.particles.length === 0) {
      state.particles = buildParticlesFromSnapshot(snap);
    } else if (!state.inIntro) {
      renderAsciiSnapshot(snap);
    }
  } else if (state.mode === "webcam") {
    if (els.video.readyState < 2) return;
    const snap = sampleSourceToAscii(els.video, true);
    renderAsciiSnapshot(snap);
  }
}

function mainLoop(now) {
  const dt = Math.min(0.1, (now - state.lastLoopTick) / 1000);
  state.lastLoopTick = now;

  const targetFps = state.targetFps || 30;
  const minIntervalMs = 1000 / targetFps;

  if (state.inIntro) {
    if (state.particles.length === 0) {
      renderCurrentSourceFrame();
      if (
        state.particles.length === 0 &&
        state.mode === "video" &&
        !state.introSeekProbeDone &&
        els.video.readyState >= 2 &&
        Number.isFinite(els.video.duration) &&
        els.video.duration > 0.4
      ) {
        state.introSeekProbeDone = true;
        els.video.currentTime = Math.min(0.25, els.video.duration * 0.1);
      }
    }
    if (state.particles.length > 0) {
      if (!state.paused) {
        state.introElapsed += dt;
      }
      const progress = state.introSeconds > 0 ? state.introElapsed / state.introSeconds : 1;
      renderScatterStep(progress);
      if (progress >= 1) {
        state.inIntro = false;
        state.particles = [];
        if (state.mode === "video" && !state.paused) {
          playVideoSafely();
        }
      }
    }
  } else if (!state.paused && now - state.lastRenderTime >= minIntervalMs) {
    state.lastRenderTime = now;
    if (state.mode === "demo") {
      const speed = getPlaybackSpeed();
      state.demoTime = (state.demoTime + dt * speed * 1.2) % 5.0;
      els.seekBar.value = String(state.demoTime);
      els.timeCounter.textContent = `${formatTime(state.demoTime)} / 0:05`;
    } else if (state.mode === "video" && Number.isFinite(els.video.duration)) {
      els.seekBar.max = String(els.video.duration);
      els.seekBar.value = String(els.video.currentTime);
      els.timeCounter.textContent = `${formatTime(els.video.currentTime)} / ${formatTime(els.video.duration)}`;
    }
    renderCurrentSourceFrame();
  }

  state.rafId = requestAnimationFrame(mainLoop);
}

function loadLocalVideoFile(file) {
  if (!file) return;
  stopCurrentSource();

  state.mode = "video";
  state.paused = false;
  state.particles = [];
  state.contrastLow = 16;
  state.contrastHigh = 240;
  state.contrastInitialized = false;
  state.introSeekProbeDone = false;

  els.fileInfo.textContent = `${file.name} (${formatBytes(file.size)})`;
  setStatus(`Opening ${file.name} (${formatBytes(file.size)}) locally — no upload required...`);

  state.objectUrl = URL.createObjectURL(file);
  els.video.src = state.objectUrl;
  els.video.loop = true;
  els.video.muted = els.muteInput.checked;
  els.video.playbackRate = getPlaybackSpeed();
  els.video.load();

  els.video.onloadedmetadata = () => {
    updateGridGeometry(els.video.videoWidth || 640, els.video.videoHeight || 360);
    els.video.playbackRate = getPlaybackSpeed();
    els.emptyOverlay.classList.add("hidden");
    els.seekBar.max = String(els.video.duration || 1);
    els.seekBar.value = "0";
    els.playPauseBtn.textContent = "Pause";
    setControlsEnabled({ playback: true, seekable: true });
  };

  els.video.onloadeddata = () => {
    els.video.onloadeddata = null;
    setStatus(
      `Playing ${file.name} (${state.cols}x${state.rows}) directly from disk (${formatBytes(file.size)}).`
    );
    startIntroOnCurrentSource();
    state.lastLoopTick = performance.now();
    state.lastRenderTime = 0;
    state.rafId = requestAnimationFrame(mainLoop);
  };

  els.video.onerror = () => {
    setStatus("Could not decode this video format in the current browser.", true);
  };
}

function startDemoMode() {
  stopCurrentSource();
  state.mode = "demo";
  state.paused = false;
  state.demoTime = 0;
  state.particles = [];
  state.contrastLow = 10;
  state.contrastHigh = 245;
  state.contrastInitialized = false;
  state.introSeekProbeDone = false;

  updateGridGeometry(demoCanvas.width, demoCanvas.height);
  els.emptyOverlay.classList.add("hidden");
  els.seekBar.max = "5";
  els.seekBar.value = "0";
  els.playPauseBtn.textContent = "Pause";
  setControlsEnabled({ playback: true, seekable: true });
  setStatus(`Running procedural demo (${state.cols}x${state.rows}) locally in browser.`);

  startIntroOnCurrentSource();
  state.lastLoopTick = performance.now();
  state.lastRenderTime = 0;
  state.rafId = requestAnimationFrame(mainLoop);
}

async function startWebcamMode() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("Webcam access is unavailable in this browser context.", true);
    return;
  }
  stopCurrentSource();

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user" },
      audio: false,
    });
    state.webcamStream = stream;
    state.mode = "webcam";
    state.paused = false;
    state.inIntro = false;
    state.particles = [];

    els.video.srcObject = stream;
    els.video.muted = true;
    await els.video.play();

    updateGridGeometry(els.video.videoWidth || 640, els.video.videoHeight || 480);
    els.emptyOverlay.classList.add("hidden");
    els.playPauseBtn.textContent = "Pause";
    els.timeCounter.textContent = "LIVE";
    setControlsEnabled({ playback: true, seekable: false });
    setStatus(`Live ASCII webcam mirror (${state.cols}x${state.rows}).`);

    state.lastLoopTick = performance.now();
    state.lastRenderTime = 0;
    state.rafId = requestAnimationFrame(mainLoop);
  } catch (err) {
    setStatus(`Webcam error: ${err.message || "Permission denied"}`, true);
  }
}

els.colsInput.addEventListener("input", () => {
  els.colsVal.textContent = els.colsInput.value;
  refreshGridForCurrentSource();
});

for (const pill of els.fpsPills) {
  pill.addEventListener("click", () => {
    const nextFps = parseInt(pill.dataset.fps, 10) || 30;
    state.targetFps = nextFps;
    els.fpsVal.textContent = String(nextFps);
    for (const p of els.fpsPills) {
      p.classList.toggle("active", p === pill);
    }
  });
}

for (const pill of els.rotatePills) {
  pill.addEventListener("click", () => {
    const nextRot = parseInt(pill.dataset.rotate, 10) || 0;
    state.rotation = nextRot;
    els.rotateVal.textContent = `${nextRot}°`;
    for (const p of els.rotatePills) {
      p.classList.toggle("active", p === pill);
    }
    refreshGridForCurrentSource();
  });
}

els.introInput.addEventListener("input", () => {
  els.introVal.textContent = `${parseFloat(els.introInput.value).toFixed(1)}s`;
});

els.muteInput.addEventListener("change", () => {
  els.video.muted = els.muteInput.checked;
});

els.fileInput.addEventListener("change", (e) => loadLocalVideoFile(e.target.files[0]));
els.dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  els.dropzone.classList.add("dragover");
});
els.dropzone.addEventListener("dragleave", () => els.dropzone.classList.remove("dragover"));
els.dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  els.dropzone.classList.remove("dragover");
  loadLocalVideoFile(e.dataTransfer.files[0]);
});

els.demoBtn.addEventListener("click", startDemoMode);
els.webcamBtn.addEventListener("click", startWebcamMode);

els.playPauseBtn.addEventListener("click", () => {
  state.paused = !state.paused;
  els.playPauseBtn.textContent = state.paused ? "Play" : "Pause";
  if (state.mode === "video" && !state.inIntro) {
    if (state.paused) els.video.pause();
    else els.video.play().catch(() => {});
  }
});

els.replayBtn.addEventListener("click", () => {
  state.paused = false;
  state.particles = [];
  state.contrastInitialized = false;
  state.introSeekProbeDone = false;
  els.playPauseBtn.textContent = "Pause";

  if (state.mode === "video") {
    els.video.pause();
    const beginIntro = () => startIntroOnCurrentSource();
    if (els.video.currentTime === 0) {
      beginIntro();
    } else {
      els.video.addEventListener("seeked", beginIntro, { once: true });
      els.video.currentTime = 0;
    }
  } else if (state.mode === "demo") {
    state.demoTime = 0;
    startIntroOnCurrentSource();
  }
});

els.seekBar.addEventListener("input", () => {
  const val = parseFloat(els.seekBar.value) || 0;
  state.inIntro = false;
  if (state.mode === "video") {
    els.video.currentTime = val;
  } else if (state.mode === "demo") {
    state.demoTime = val;
  }
  renderCurrentSourceFrame();
});

els.speedInput.addEventListener("input", () => {
  applyPlaybackSpeed(els.speedInput.value);
});

els.contrastInput.addEventListener("input", () => {
  els.contrastVal.textContent = `${parseFloat(els.contrastInput.value).toFixed(1)}x`;
  if (!state.inIntro && state.mode !== "idle") {
    renderCurrentSourceFrame();
  }
});

for (const checkbox of [els.sharpenInput, els.denseInput, els.invertInput]) {
  checkbox.addEventListener("change", () => {
    if (!state.inIntro && state.mode !== "idle") {
      renderCurrentSourceFrame();
    }
  });
}

for (const pill of els.speedPills) {
  pill.addEventListener("click", () => {
    applyPlaybackSpeed(pill.dataset.speed);
  });
}

for (const pill of els.themePills) {
  pill.addEventListener("click", () => {
    const nextTheme = pill.dataset.theme;
    if (!(nextTheme in THEME_COLORS)) return;
    state.theme = nextTheme;
    for (const p of els.themePills) {
      p.classList.toggle("active", p === pill);
    }
    if (!state.inIntro && state.mode !== "idle") {
      renderCurrentSourceFrame();
    }
  });
}

window.addEventListener("keydown", (e) => {
  if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT")) return;
  if (e.key === "[") applyPlaybackSpeed(getPlaybackSpeed() - 0.25);
  else if (e.key === "]") applyPlaybackSpeed(getPlaybackSpeed() + 0.25);
});

if (window.innerWidth <= 640) {
  els.colsInput.value = "70";
  els.colsVal.textContent = "70";
}

let resizeTimer = null;
window.addEventListener("resize", () => {
  if (resizeTimer !== null) clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!state.inIntro && state.mode !== "idle") {
      refreshGridForCurrentSource();
    }
  }, 150);
});

(async function trackVisitorCount() {
  if (!els.visitCounter || !els.visitCount) return;
  const host = window.location.hostname;
  const isLocal = !host || host === "localhost" || host === "127.0.0.1";
  const storageKey = "ascii_studio_visited";
  let alreadyCounted = false;
  try {
    alreadyCounted = sessionStorage.getItem(storageKey) === "1";
  } catch {
    // Ignore storage errors in restricted contexts
  }

  const action = isLocal || alreadyCounted ? "get" : "hit";
  const url = `https://abacus.jasoncameron.dev/${action}/imbiber.github.io/ascii-video-studio`;
  try {
    const res = await fetch(url);
    if (res.status === 404 && action === "get") {
      els.visitCount.textContent = "0";
      els.visitCounter.hidden = false;
      return;
    }
    if (!res.ok) return;
    const data = await res.json();
    if (typeof data?.value === "number") {
      els.visitCount.textContent = data.value.toLocaleString();
      els.visitCounter.hidden = false;
      if (action === "hit") {
        try {
          sessionStorage.setItem(storageKey, "1");
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // Silently keep counter hidden if offline or blocked
  }
})();
