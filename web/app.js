import { ArrayBufferTarget, Muxer } from "./vendor/mp4-muxer.mjs";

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
  webcamBtn: document.getElementById("webcamBtn"),
  demoBtn: document.getElementById("demoBtn"),
  dropzone: document.getElementById("dropzone"),
  fileInput: document.getElementById("fileInput"),
  fileInfo: document.getElementById("fileInfo"),
  colsInput: document.getElementById("colsInput"),
  colsVal: document.getElementById("colsVal"),
  fpsPills: Array.from(document.querySelectorAll("#fpsPills .fps-pill")),
  fpsVal: document.getElementById("fpsVal"),
  introInput: document.getElementById("introInput"),
  introVal: document.getElementById("introVal"),
  speedInput: document.getElementById("speedInput"),
  speedVal: document.getElementById("speedVal"),
  themePills: Array.from(document.querySelectorAll("#themePills .theme-pill")),
  denseInput: document.getElementById("denseInput"),
  invertInput: document.getElementById("invertInput"),
  muteInput: document.getElementById("muteInput"),
  statusNote: document.getElementById("statusNote"),
  canvas: document.getElementById("asciiCanvas"),
  emptyOverlay: document.getElementById("emptyOverlay"),
  playPauseBtn: document.getElementById("playPauseBtn"),
  replayBtn: document.getElementById("replayBtn"),
  seekBar: document.getElementById("seekBar"),
  timeCounter: document.getElementById("timeCounter"),
  speedPills: Array.from(document.querySelectorAll("#speedPills .speed-pill")),
  exportBtn: document.getElementById("exportBtn"),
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
  theme: "color",
  targetFps: 30,
  demoTime: 0,
  lastRenderTime: 0,
  lastLoopTick: 0,
  rafId: null,
  recorder: null,
  mp4Exporter: null,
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
  els.statusNote.textContent = message;
  els.statusNote.classList.toggle("error", isError);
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
  const cols = parseInt(els.colsInput.value, 10) || 120;
  const rows = Math.max(1, Math.round(cols * (srcH / srcW) * 0.55));
  state.cols = cols;
  state.rows = rows;

  sampleCanvas.width = cols;
  sampleCanvas.height = rows;

  const targetWidth = Math.min(1120, Math.max(640, cols * 8));
  const fontSize = Math.max(8, Math.floor((targetWidth - 32) / (cols * 0.62)));
  ctx.font = `${fontSize}px "JetBrains Mono", Menlo, Consolas, monospace`;
  const metrics = ctx.measureText("M");
  state.cellW = Math.max(5, Math.ceil(metrics.width));
  state.cellH = Math.max(8, Math.ceil(fontSize * 1.15));
  state.marginX = 16;
  state.marginY = 16;

  const rawW = cols * state.cellW + state.marginX * 2;
  const rawH = rows * state.cellH + state.marginY * 2;
  els.canvas.width = rawW + (rawW % 2);
  els.canvas.height = rawH + (rawH % 2);
  ctx.font = `${fontSize}px "JetBrains Mono", Menlo, Consolas, monospace`;
  ctx.textBaseline = "top";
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

function sampleSourceToAscii(sourceElement, mirror = false) {
  const cols = state.cols;
  const rows = state.rows;

  sampleCtx.save();
  if (mirror) {
    sampleCtx.translate(cols, 0);
    sampleCtx.scale(-1, 1);
  }
  sampleCtx.drawImage(sourceElement, 0, 0, cols, rows);
  sampleCtx.restore();

  const rgba = sampleCtx.getImageData(0, 0, cols, rows).data;
  const totalPixels = cols * rows;
  const lum = new Float32Array(totalPixels);

  let frameMin = 255;
  let frameMax = 0;
  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4;
    const y = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    lum[i] = y;
    if (y < frameMin) frameMin = y;
    if (y > frameMax) frameMax = y;
  }

  // Exponentially smooth contrast bounds to avoid harsh frame-to-frame flicker
  state.contrastLow = state.contrastLow * 0.85 + frameMin * 0.15;
  state.contrastHigh = state.contrastHigh * 0.85 + frameMax * 0.15;
  const low = Math.min(state.contrastLow, frameMin);
  const span = Math.max(state.contrastHigh - low, 1e-3);

  const ramp = getActiveRamp();
  const rampLast = ramp.length - 1;
  const lines = new Array(rows);
  const norms = new Float32Array(totalPixels);

  for (let r = 0; r < rows; r++) {
    let rowStr = "";
    const rowOffset = r * cols;
    for (let c = 0; c < cols; c++) {
      const norm = Math.max(0, Math.min(1, (lum[rowOffset + c] - low) / span));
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
  ctx.fillRect(0, 0, els.canvas.width, els.canvas.height);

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
  const maxX = Math.max(1, els.canvas.width - state.cellW);
  const maxY = Math.max(1, els.canvas.height - state.cellH);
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
  ctx.fillRect(0, 0, els.canvas.width, els.canvas.height);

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
  if (state.mp4Exporter && !state.mp4Exporter.stopping) {
    finishMp4Export();
  }
  if (state.recorder && state.recorder.state === "recording") {
    state.recorder.stop();
  }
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
  els.exportBtn.disabled = !playback;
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
    renderCurrentSourceFrame();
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
    if (!state.paused) {
      state.introElapsed += dt;
    }
    const progress = state.introSeconds > 0 ? state.introElapsed / state.introSeconds : 1;
    if (state.particles.length === 0) {
      renderCurrentSourceFrame();
    }
    if (state.particles.length > 0) {
      renderScatterStep(progress);
      captureFrameToMp4Exporter(now, true);
    }
    if (progress >= 1) {
      state.inIntro = false;
      state.particles = [];
      if (state.mode === "video" && !state.paused) {
        playVideoSafely();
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
    captureFrameToMp4Exporter(now, false);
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

  els.fileInfo.textContent = `${file.name} (${formatBytes(file.size)})`;
  setStatus(`Opening ${file.name} (${formatBytes(file.size)}) locally — no upload required...`);

  state.objectUrl = URL.createObjectURL(file);
  els.video.src = state.objectUrl;
  els.video.loop = true;
  els.video.muted = els.muteInput.checked;
  els.video.playbackRate = getPlaybackSpeed();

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

function downloadExportedBlob(blob, ext) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `ascii-render.${ext}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function seekVideoToStart() {
  if (state.mode !== "video") return;
  els.video.pause();
  if (els.video.currentTime === 0 && els.video.readyState >= 2) return;
  await new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      els.video.removeEventListener("seeked", done);
      resolve();
    };
    els.video.addEventListener("seeked", done, { once: true });
    els.video.currentTime = 0;
    setTimeout(done, 600);
  });
}

async function probeH264Encode(config) {
  let gotChunk = false;
  let gotDecoderConfig = false;
  let failed = false;
  let testEnc = null;
  let testFrame = null;

  try {
    testEnc = new VideoEncoder({
      output: (_chunk, meta) => {
        gotChunk = true;
        if (meta?.decoderConfig?.description) {
          gotDecoderConfig = true;
        }
      },
      error: () => {
        failed = true;
      },
    });
    testEnc.configure(config);
    testFrame = new VideoFrame(els.canvas, { timestamp: 0 });
    testEnc.encode(testFrame, { keyFrame: true });
    await testEnc.flush();
    return !failed && gotChunk && gotDecoderConfig;
  } catch {
    return false;
  } finally {
    if (testFrame) {
      try {
        testFrame.close();
      } catch {
        // ignore
      }
    }
    if (testEnc && testEnc.state !== "closed") {
      try {
        testEnc.close();
      } catch {
        // ignore
      }
    }
  }
}

async function findSupportedH264Config(width, height, fps) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    return null;
  }
  const codecs = [
    "avc1.4d0033",
    "avc1.640033",
    "avc1.4d002a",
    "avc1.64002a",
    "avc1.42E01E",
    "avc1.42001f",
  ];
  const hwModes = ["no-preference", "prefer-software"];
  for (const hardwareAcceleration of hwModes) {
    for (const codec of codecs) {
      const config = {
        codec,
        width,
        height,
        bitrate: 6_000_000,
        framerate: fps,
        hardwareAcceleration,
        avc: { format: "avc" },
      };
      try {
        const support = await VideoEncoder.isConfigSupported(config);
        if (support.supported && (await probeH264Encode(config))) {
          return config;
        }
      } catch {
        // Try next H.264 profile
      }
    }
  }
  return null;
}

async function trySetupAudioPipeline(muxer) {
  if (
    state.mode !== "video" ||
    els.muteInput.checked ||
    typeof AudioEncoder === "undefined" ||
    typeof MediaStreamTrackProcessor === "undefined"
  ) {
    return null;
  }
  const captureFn = els.video.captureStream || els.video.mozCaptureStream;
  if (typeof captureFn !== "function") return null;

  let audioTrack = null;
  try {
    const stream = captureFn.call(els.video);
    audioTrack = stream.getAudioTracks()[0] || null;
  } catch {
    return null;
  }
  if (!audioTrack) return null;

  const settings = audioTrack.getSettings ? audioTrack.getSettings() : {};
  const sampleRate = settings.sampleRate || 48000;
  const numberOfChannels = Math.min(2, Math.max(1, settings.channelCount || 2));
  const audioConfig = {
    codec: "mp4a.40.2",
    numberOfChannels,
    sampleRate,
    bitrate: 128_000,
  };

  try {
    const support = await AudioEncoder.isConfigSupported(audioConfig);
    if (!support.supported) return null;
  } catch {
    return null;
  }

  return { audioTrack, audioConfig };
}

function captureFrameToMp4Exporter(now, isIntro) {
  const exp = state.mp4Exporter;
  if (!exp || exp.stopping || exp.encoder.state !== "configured") return;
  if (isIntro && now - exp.lastCaptureMs < 1000 / exp.fps) return;

  exp.lastCaptureMs = now;
  let timestampUs = Math.max(0, Math.round((now - exp.startTimeMs) * 1000));
  if (timestampUs <= exp.lastTimestampUs) {
    timestampUs = exp.lastTimestampUs + Math.round(1_000_000 / exp.fps);
  }
  exp.lastTimestampUs = timestampUs;

  const frame = new VideoFrame(els.canvas, { timestamp: timestampUs });
  try {
    exp.encoder.encode(frame, { keyFrame: exp.frameCount % exp.fps === 0 });
    exp.frameCount += 1;
  } catch (err) {
    exp.encoderError = err.message || "Frame encode failed";
  } finally {
    frame.close();
  }
}

async function finishMp4Export() {
  const exp = state.mp4Exporter;
  if (!exp || exp.stopping) return;
  exp.stopping = true;
  if (exp.autoStopTimer !== null) {
    clearTimeout(exp.autoStopTimer);
  }
  els.video.onended = null;
  els.video.loop = true;

  try {
    if (exp.audioReader) {
      await exp.audioReader.cancel().catch(() => {});
    }
    if (exp.audioEncoder && exp.audioEncoder.state === "configured") {
      await exp.audioEncoder.flush().catch(() => {});
      exp.audioEncoder.close();
    }
    if (exp.encoder.state === "configured") {
      await exp.encoder.flush();
      exp.encoder.close();
    }
    if (exp.encoderError) {
      throw new Error(exp.encoderError);
    }
    if (exp.videoChunkCount === 0 || !exp.hasDecoderConfig) {
      throw new Error("No video frames were encoded yet — let the clip play for a moment before stopping.");
    }
    exp.muxer.finalize();
    const blob = new Blob([exp.muxer.target.buffer], { type: "video/mp4" });
    downloadExportedBlob(blob, "mp4");
    setStatus(`Saved ascii-render.mp4 (${exp.frameCount} frames) with your selected settings.`);
  } catch (err) {
    setStatus(`MP4 export error: ${err.message || "Encoding failed"}`, true);
  } finally {
    state.mp4Exporter = null;
    els.exportBtn.textContent = "Export MP4";
    els.exportBtn.disabled = false;
  }
}

function pickFallbackMediaRecorder(stream, hasAudio) {
  const candidates = hasAudio
    ? [
        "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
        "video/mp4;codecs=avc1,mp4a.40.2",
        "video/mp4;codecs=avc1,opus",
        "video/mp4",
        "video/webm;codecs=vp9,opus",
        "video/webm",
      ]
    : [
        "video/mp4;codecs=avc1.42E01E",
        "video/mp4;codecs=avc1",
        "video/mp4",
        "video/webm;codecs=vp9",
        "video/webm",
      ];

  for (const mimeType of candidates) {
    if (typeof MediaRecorder.isTypeSupported === "function" && !MediaRecorder.isTypeSupported(mimeType)) {
      continue;
    }
    try {
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
      return { recorder, ext: mimeType.includes("mp4") ? "mp4" : "webm" };
    } catch {
      // Try next codec candidate
    }
  }
  const recorder = new MediaRecorder(stream);
  const ext = recorder.mimeType && recorder.mimeType.includes("mp4") ? "mp4" : "webm";
  return { recorder, ext };
}

function startMediaRecorderFallback() {
  if (typeof MediaRecorder === "undefined" || typeof els.canvas.captureStream !== "function") {
    setStatus("MP4 export is not supported in this browser — use screen recording instead.", true);
    return;
  }

  const fps = state.targetFps || 30;
  const canvasStream = els.canvas.captureStream(fps);
  const tracks = [...canvasStream.getVideoTracks()];

  if (state.mode === "video" && !els.muteInput.checked) {
    const captureFn = els.video.captureStream || els.video.mozCaptureStream;
    if (typeof captureFn === "function") {
      try {
        tracks.push(...captureFn.call(els.video).getAudioTracks());
      } catch {
        // Proceed without audio track
      }
    }
  }

  const combinedStream = new MediaStream(tracks);
  const { recorder, ext } = pickFallbackMediaRecorder(
    combinedStream,
    combinedStream.getAudioTracks().length > 0
  );
  const chunks = [];
  let autoStopTimer = null;
  state.recorder = recorder;

  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  recorder.onstop = () => {
    if (autoStopTimer !== null) clearTimeout(autoStopTimer);
    els.video.onended = null;
    els.video.loop = true;
    const blobType = recorder.mimeType || `video/${ext}`;
    const finalExt = blobType.includes("mp4") ? "mp4" : ext;
    downloadExportedBlob(new Blob(chunks, { type: blobType }), finalExt);
    els.exportBtn.textContent = "Export MP4";
    setStatus(`Saved ascii-render.${finalExt} with your selected settings.`);
  };

  if (state.mode === "video") {
    els.video.loop = false;
    els.video.currentTime = 0;
    els.video.onended = () => {
      if (recorder.state === "recording") recorder.stop();
    };
    state.paused = false;
    state.particles = [];
    els.playPauseBtn.textContent = "Pause";
    startIntroOnCurrentSource();
  } else if (state.mode === "demo") {
    state.demoTime = 0;
    state.paused = false;
    state.particles = [];
    els.playPauseBtn.textContent = "Pause";
    startIntroOnCurrentSource();
    const clipMs = (5.0 / getPlaybackSpeed() + (parseFloat(els.introInput.value) || 0)) * 1000;
    autoStopTimer = setTimeout(() => {
      if (recorder.state === "recording") recorder.stop();
    }, clipMs);
  }

  recorder.start(250);
  els.exportBtn.textContent = "Stop & Save";
  setStatus(`Recording as ${ext.toUpperCase()}...`);
}

async function toggleExportVideo() {
  if (state.mp4Exporter) {
    await finishMp4Export();
    return;
  }
  if (state.recorder && state.recorder.state === "recording") {
    state.recorder.stop();
    return;
  }

  const fps = state.targetFps || 30;
  const videoConfig = await findSupportedH264Config(els.canvas.width, els.canvas.height, fps);
  if (!videoConfig) {
    startMediaRecorderFallback();
    return;
  }

  const audioSetup = await trySetupAudioPipeline();
  const muxerOptions = {
    target: new ArrayBufferTarget(),
    video: {
      codec: "avc",
      width: els.canvas.width,
      height: els.canvas.height,
    },
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  };
  if (audioSetup) {
    muxerOptions.audio = {
      codec: "aac",
      numberOfChannels: audioSetup.audioConfig.numberOfChannels,
      sampleRate: audioSetup.audioConfig.sampleRate,
    };
  }

  if (state.mode === "video") {
    els.video.loop = false;
    await seekVideoToStart();
  }

  const muxer = new Muxer(muxerOptions);
  const startTimeMs = performance.now();
  const exp = {
    muxer,
    encoder: null,
    audioEncoder: null,
    audioReader: null,
    fps,
    frameCount: 0,
    videoChunkCount: 0,
    hasDecoderConfig: false,
    encoderError: null,
    startTimeMs,
    lastCaptureMs: 0,
    lastTimestampUs: -1,
    autoStopTimer: null,
    stopping: false,
  };

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      exp.videoChunkCount += 1;
      if (meta?.decoderConfig) {
        exp.hasDecoderConfig = true;
      }
      muxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      exp.encoderError = err.message || "VideoEncoder failed";
      setStatus(`Video encoder error: ${exp.encoderError}`, true);
    },
  });
  encoder.configure(videoConfig);
  exp.encoder = encoder;

  let audioEncoder = null;
  let audioReader = null;
  if (audioSetup) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: () => {},
    });
    audioEncoder.configure(audioSetup.audioConfig);
    const processor = new MediaStreamTrackProcessor({ track: audioSetup.audioTrack });
    audioReader = processor.readable.getReader();
    exp.audioEncoder = audioEncoder;
    exp.audioReader = audioReader;
  }

  state.mp4Exporter = exp;

  if (audioReader && audioEncoder) {
    (async () => {
      while (!exp.stopping) {
        const { value: audioData, done } = await audioReader.read();
        if (done || exp.stopping) {
          if (audioData) audioData.close();
          break;
        }
        try {
          if (audioEncoder.state === "configured") {
            audioEncoder.encode(audioData);
          }
        } catch {
          // Ignore incompatible audio frames
        } finally {
          audioData.close();
        }
      }
    })().catch(() => {});
  }

  if (state.mode === "video") {
    els.video.onended = () => {
      finishMp4Export();
    };
    state.paused = false;
    state.particles = [];
    els.playPauseBtn.textContent = "Pause";
    startIntroOnCurrentSource();
    if (!state.inIntro) {
      renderCurrentSourceFrame();
      captureFrameToMp4Exporter(performance.now(), false);
    }
  } else if (state.mode === "demo") {
    state.demoTime = 0;
    state.paused = false;
    state.particles = [];
    els.playPauseBtn.textContent = "Pause";
    startIntroOnCurrentSource();
    if (!state.inIntro) {
      renderCurrentSourceFrame();
      captureFrameToMp4Exporter(performance.now(), false);
    }
    const clipMs = (5.0 / getPlaybackSpeed() + (parseFloat(els.introInput.value) || 0)) * 1000;
    exp.autoStopTimer = setTimeout(() => {
      finishMp4Export();
    }, clipMs);
  } else if (state.mode === "webcam") {
    renderCurrentSourceFrame();
    captureFrameToMp4Exporter(performance.now(), false);
  }

  els.exportBtn.textContent = "Stop & Save";
  setStatus(
    state.mode === "webcam"
      ? "Encoding MP4 (H.264)... tap 'Stop & Save' when done."
      : "Encoding full clip as MP4 (H.264) with your selected settings..."
  );
}

els.colsInput.addEventListener("input", () => {
  els.colsVal.textContent = els.colsInput.value;
  if (state.mode === "video") {
    updateGridGeometry(els.video.videoWidth || 640, els.video.videoHeight || 360);
  } else if (state.mode === "demo") {
    updateGridGeometry(demoCanvas.width, demoCanvas.height);
  } else if (state.mode === "webcam") {
    updateGridGeometry(els.video.videoWidth || 640, els.video.videoHeight || 480);
  }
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
  if (state.mode === "video") {
    els.video.currentTime = 0;
  } else if (state.mode === "demo") {
    state.demoTime = 0;
  }
  state.paused = false;
  state.particles = [];
  els.playPauseBtn.textContent = "Pause";
  startIntroOnCurrentSource();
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

els.exportBtn.addEventListener("click", toggleExportVideo);

if (window.innerWidth <= 640) {
  els.colsInput.value = "70";
  els.colsVal.textContent = "70";
}
