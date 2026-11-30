// Video Analyser front-end. Talks to the Rust backend through Tauri commands.
const { invoke } = window.__TAURI__.core;

const BLACK = 64;   // 10-bit code for 0 %
const WHITE = 940;  // 10-bit code for 100 %
const pctToCode = (p) => BLACK + (p / 100) * (WHITE - BLACK);

const el = (id) => document.getElementById(id);
const canvas = el("waveform");
const ctx = canvas.getContext("2d");
const sourceSel = el("source");
const connSel = el("connection");
const toggleBtn = el("toggle");
const message = el("message");

let running = false;
let lastSeq = -1;
let offscreen = null; // canvas holding the WF_COLS x WF_ROWS waveform image
let offCtx = null;
let imageData = null;

// ---------- sources ----------

async function loadSources() {
  const keep = sourceSel.value;
  try {
    const sources = await invoke("list_sources");
    sourceSel.innerHTML = "";
    for (const s of sources) {
      const opt = document.createElement("option");
      opt.value = s.id;
      opt.textContent = s.name;
      sourceSel.append(opt);
    }
    // Prefer a real device over the test signal.
    const device = sources.find((s) => s.kind === "decklink");
    sourceSel.value = sources.some((s) => s.id === keep) ? keep : device ? device.id : "test";
  } catch (e) {
    showMessage(String(e));
  }
  updateConnectionEnabled();
}

function updateConnectionEnabled() {
  connSel.disabled = sourceSel.value === "test";
}

function showMessage(text) {
  message.textContent = text || "";
}

async function toggle() {
  showMessage("");
  toggleBtn.disabled = true;
  try {
    if (running) {
      await invoke("stop");
      running = false;
    } else {
      await invoke("start", { source: sourceSel.value, connection: connSel.value });
      running = true;
      lastSeq = -1;
    }
  } catch (e) {
    showMessage(String(e));
    running = false;
  }
  toggleBtn.disabled = false;
  toggleBtn.textContent = running ? "Stop" : "Start";
  toggleBtn.classList.toggle("running", running);
  sourceSel.disabled = running;
  if (!running) drawScope(null);
}

// ---------- drawing ----------

function layout() {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const m = { left: 54 * dpr, right: 12 * dpr, top: 10 * dpr, bottom: 10 * dpr };
  return { dpr, x: m.left, y: m.top, w: w - m.left - m.right, h: h - m.top - m.bottom };
}

// y position of a 10-bit code value inside the plot area.
const yOf = (area, code) => area.y + ((1024 - code - 0.5) / 1024) * area.h;

function drawGraticule(area) {
  const { dpr } = area;
  ctx.font = `${11 * dpr}px ui-monospace, Consolas, monospace`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";

  // Out-of-range zones.
  ctx.fillStyle = "rgba(255, 90, 80, 0.08)";
  ctx.fillRect(area.x, area.y, area.w, yOf(area, WHITE) - area.y);
  ctx.fillRect(area.x, yOf(area, BLACK), area.w, area.y + area.h - yOf(area, BLACK));

  for (const p of [0, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 100]) {
    const y = Math.round(yOf(area, pctToCode(p))) + 0.5;
    const major = p % 25 === 0;
    ctx.strokeStyle = p === 0 || p === 100 ? "rgba(255,255,255,0.45)" : major ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.07)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(area.x, y);
    ctx.lineTo(area.x + area.w, y);
    ctx.stroke();
    if (major) {
      ctx.fillStyle = "#8a949d";
      ctx.fillText(`${p}%`, area.x - 8 * dpr, y);
    }
  }

  // Limits of what the 10-bit signal can carry (codes 4 and 1019).
  ctx.setLineDash([4 * dpr, 4 * dpr]);
  ctx.strokeStyle = "rgba(255, 107, 94, 0.55)";
  ctx.fillStyle = "#c46a62";
  for (const code of [1019, 4]) {
    const y = Math.round(yOf(area, code)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(area.x, y);
    ctx.lineTo(area.x + area.w, y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.fillText("109%", area.x - 8 * dpr, yOf(area, 1019));
  ctx.fillText("−7%", area.x - 8 * dpr, yOf(area, 4));
}

function toBytes(result) {
  if (result instanceof ArrayBuffer) return new Uint8Array(result);
  if (ArrayBuffer.isView(result)) return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
  if (Array.isArray(result)) return Uint8Array.from(result);
  return null;
}

function updateImage(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const cols = dv.getUint32(0, true);
  const rows = dv.getUint32(4, true);
  const seq = dv.getUint32(8, true);
  if (!cols || !rows || bytes.byteLength < 16 + cols * rows) return false;
  if (seq === lastSeq) return false;
  lastSeq = seq;

  if (!offscreen || offscreen.width !== cols || offscreen.height !== rows) {
    offscreen = document.createElement("canvas");
    offscreen.width = cols;
    offscreen.height = rows;
    offCtx = offscreen.getContext("2d");
    imageData = offCtx.createImageData(cols, rows);
  }
  const px = imageData.data;
  const whiteRow = (1023 - WHITE) >> 1; // rows above this are > 100 %
  const blackRow = (1023 - BLACK) >> 1; // rows below this are < 0 %
  for (let r = 0; r < rows; r++) {
    const out = r < whiteRow || r > blackRow;
    const [cr, cg, cb] = out ? [255, 110, 90] : [110, 255, 160];
    let i = 16 + r * cols;
    let o = r * cols * 4;
    for (let c = 0; c < cols; c++, i++, o += 4) {
      const v = bytes[i];
      px[o] = cr;
      px[o + 1] = cg;
      px[o + 2] = cb;
      px[o + 3] = v;
    }
  }
  offCtx.putImageData(imageData, 0, 0);
  return true;
}

function drawScope(bytes) {
  const area = layout();
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  drawGraticule(area);
  if (bytes && offscreen) {
    ctx.imageSmoothingEnabled = true;
    ctx.globalCompositeOperation = "lighter";
    ctx.drawImage(offscreen, area.x, area.y, area.w, area.h);
    ctx.globalCompositeOperation = "source-over";
  }
}

async function frameLoop() {
  if (running) {
    try {
      const bytes = toBytes(await invoke("get_waveform"));
      if (bytes && bytes.byteLength >= 16 && updateImage(bytes)) drawScope(bytes);
    } catch (e) {
      // keep going; status poll shows errors
    }
  }
  requestAnimationFrame(frameLoop);
}

// ---------- status ----------

const fmtPct = (p, code) => (p == null ? "–" : `${p.toFixed(1)}% (${code})`);
const fmtShare = (p) => (p == null ? "–" : p === 0 ? "0" : p < 0.01 ? "< 0.01%" : `${p.toFixed(2)}%`);

async function pollStatus() {
  try {
    const s = await invoke("get_status");
    el("st-source").textContent = s.source || "–";
    el("st-mode").textContent = s.noSignal ? "geen signaal" : s.mode ? `${s.mode}${s.fps ? ` · ${s.fps.toFixed(2)} fps` : ""}` : "–";
    el("st-res").textContent = s.width ? `${s.width}×${s.height}` : "–";
    el("st-depth").textContent = s.sourceBitDepth ? `${s.sourceBitDepth}-bit${s.sourceIsRgb ? " RGB" : " YUV"}` : "–";
    el("st-frames").textContent = s.framesReceived ? `${s.framesAnalyzed} / ${s.framesReceived}` : "–";
    el("st-min").textContent = fmtPct(s.minPct, s.minCode);
    el("st-max").textContent = fmtPct(s.maxPct, s.maxCode);
    el("st-above").textContent = fmtShare(s.aboveWhitePct);
    el("st-below").textContent = fmtShare(s.belowBlackPct);
    el("st-min").classList.toggle("warn", s.minPct != null && s.minPct < 0);
    el("st-max").classList.toggle("warn", s.maxPct != null && s.maxPct > 100);
    el("st-above").classList.toggle("warn", s.aboveWhitePct > 0);
    el("st-below").classList.toggle("warn", s.belowBlackPct > 0);
    if (s.error) showMessage(s.error);
  } catch (e) {
    // ignore
  }
  setTimeout(pollStatus, 250);
}

// ---------- init ----------

sourceSel.addEventListener("change", updateConnectionEnabled);
toggleBtn.addEventListener("click", toggle);
el("refresh").addEventListener("click", loadSources);
window.addEventListener("resize", () => drawScope(running ? true : null));

(async () => {
  try {
    const info = await invoke("build_info");
    el("build").textContent = `v${info.version} · DeckLink-ondersteuning: ${info.decklink ? "ja" : "nee (alleen testsignaal)"}`;
  } catch (e) {}
  await loadSources();
  drawScope(null);
  pollStatus();
  frameLoop();
})();
