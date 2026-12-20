// Snapshots and reference, the snapshot library, 3D LUT and recording.

import { MASK } from "./frame.js";

/** Everything a snapshot keeps, so every scope can draw it as a reference. */
export const SNAPSHOT_MASK =
  MASK.PREVIEW | MASK.WF_Y | MASK.WF_CB | MASK.WF_CR | MASK.WF_R | MASK.WF_G | MASK.WF_B | MASK.VECTOR | MASK.HISTOGRAM | MASK.STATS;

const MAX_SNAPSHOTS = 24;
const REC_KEY = "videoAnalyser.recording.v1";

const pad = (n) => String(n).padStart(2, "0");
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

/** Draw the preview RGB of a frame onto a new canvas (optionally scaled down). */
function previewCanvas(frame, maxWidth = Infinity) {
  const p = frame.preview;
  const src = document.createElement("canvas");
  src.width = p.width;
  src.height = p.height;
  const ctx = src.getContext("2d");
  const img = ctx.createImageData(p.width, p.height);
  for (let i = 0, o = 0; i < p.width * p.height * 3; i += 3, o += 4) {
    img.data[o] = p.rgb[i];
    img.data[o + 1] = p.rgb[i + 1];
    img.data[o + 2] = p.rgb[i + 2];
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  // Restore the real aspect ratio (the preview may be anamorphic for SD).
  const aspect = frame.width / frame.height || p.width / p.height;
  const w = Math.min(maxWidth, p.width);
  const h = Math.round(w / aspect);
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const o = out.getContext("2d");
  o.imageSmoothingQuality = "high";
  o.drawImage(src, 0, 0, w, h);
  return out;
}

export class Tools {
  constructor(app, el) {
    this.app = app;
    this.el = el;
    this.snapshots = [];
    this.pending = null; // snapshot waiting for a complete frame
    this.lutState = null;
    app.reference = null;
    this.bindSheets();
    this.bindSnapshots();
    this.bindLut();
    this.bindRecording();
  }

  /** Extra data the frame loop should request (for a pending snapshot). */
  extraMask() {
    return this.pending ? SNAPSHOT_MASK : 0;
  }

  // ---------- sheets ----------

  bindSheets() {
    const pairs = [
      ["library-toggle", "library-sheet", "library-close"],
      ["lut-toggle", "lut-sheet", "lut-close"],
      ["record-settings-toggle", "record-sheet", "record-close"],
      ["qualifier-toggle", "qualifier-sheet", "qualifier-close"],
      ["settings-toggle", "settings-sheet", "settings-close"],
      ["help-toggle", "help-sheet", "help-close"],
    ];
    const sheets = pairs.map(([, s]) => this.el(s));
    for (const [btn, sheet, close] of pairs) {
      this.el(btn).addEventListener("click", () => {
        const open = this.el(sheet).hidden;
        for (const s of sheets) s.hidden = true; // one sheet at a time
        this.el(sheet).hidden = !open;
      });
      this.el(close).addEventListener("click", () => (this.el(sheet).hidden = true));
    }
  }

  // ---------- snapshots ----------

  bindSnapshots() {
    this.el("snapshot").addEventListener("click", () => {
      if (!this.app.running) {
        this.app.notify("Start a source first, then take a snapshot.");
        return;
      }
      this.pending = { after: this.app.lastSeq, at: new Date() };
    });
    this.el("reference-clear").addEventListener("click", () => this.setReference(null));
    this.el("reference-chip").addEventListener("click", () => this.setReference(null));
  }

  /** Called by the frame loop with every new frame. */
  onFrame(frame) {
    if (!this.pending || frame.seq <= this.pending.after) return;
    if (!frame.preview || !frame.wf[0] || !frame.vector || !frame.histogram) return; // wait for a complete frame
    const at = this.pending.at;
    this.pending = null;
    const snap = {
      id: `${at.getTime()}`,
      name: `Snapshot ${clock(at)}`,
      fileName: `Video Analyser ${stamp(at)}`,
      frame,
      thumb: previewCanvas(frame, 320).toDataURL("image/jpeg", 0.8),
    };
    this.snapshots.unshift(snap);
    if (this.snapshots.length > MAX_SNAPSHOTS) this.snapshots.pop();
    this.setReference(snap);
    this.app.notify(`${snap.name} taken and shown in pink as the reference. Ref ✕ (or C) removes it.`);
  }

  setReference(snap) {
    this.app.reference = snap ? snap.frame : null;
    this.referenceSnap = snap;
    this.el("reference-name").textContent = snap ? `Reference: ${snap.name}` : "No reference";
    this.el("reference-clear").disabled = !snap;
    this.app.referenceName = snap ? snap.name : null;
    const chip = this.el("reference-chip");
    chip.hidden = !snap;
    if (snap) chip.title = `Stop comparing with ${snap.name} (removes the pink trace). It stays in the Library.`;
    this.renderLibrary();
    this.app.dirty = true;
  }

  renderLibrary() {
    const grid = this.el("library-grid");
    grid.innerHTML = "";
    for (const snap of this.snapshots) {
      const card = document.createElement("div");
      card.className = "snap" + (snap === this.referenceSnap ? " is-reference" : "");
      const img = new Image();
      img.src = snap.thumb;
      img.alt = snap.name;
      const name = document.createElement("div");
      name.className = "snap-name";
      name.textContent = snap === this.referenceSnap ? `${snap.name} (reference)` : snap.name;
      const actions = document.createElement("div");
      actions.className = "snap-actions";
      const button = (label, fn) => {
        const b = document.createElement("button");
        b.textContent = label;
        b.addEventListener("click", fn);
        actions.append(b);
      };
      if (snap !== this.referenceSnap) button("Use as reference", () => this.setReference(snap));
      button("Save PNG", () => this.savePng(snap));
      button("Delete", () => {
        this.snapshots = this.snapshots.filter((s) => s !== snap);
        if (snap === this.referenceSnap) this.setReference(null);
        else this.renderLibrary();
      });
      card.append(img, name, actions);
      grid.append(card);
    }
  }

  async savePng(snap) {
    const data = previewCanvas(snap.frame).toDataURL("image/png");
    try {
      const path = await this.app.invoke("save_binary_file", { name: `${snap.fileName}.png`, base64: data, folder: "pictures" });
      this.app.notify(`Saved ${path}`);
    } catch (e) {
      this.app.notify(`Could not save the picture: ${e}`);
    }
  }

  // ---------- LUT ----------

  bindLut() {
    const file = this.el("lut-file");
    const view = this.el("lut-view");
    const measure = this.el("lut-measure");
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0];
      file.value = "";
      if (!f) return;
      try {
        const text = await f.text();
        const title = await this.app.invoke("set_lut", { name: f.name, text, view: view.checked, measure: measure.checked });
        this.el("lut-name").textContent = title;
        this.el("lut-remove").disabled = false;
        this.el("lut-toggle").setAttribute("aria-pressed", "true");
        this.el("lut-bypass").disabled = false;
        this.el("lut-bypass").hidden = false;
        this.lutBypassed = false;
        this.el("lut-bypass").setAttribute("aria-pressed", "false");
        this.el("lut-bypass").textContent = "Bypass";
        this.app.notify(`LUT loaded: ${title}`);
      } catch (e) {
        this.app.notify(`Could not load the LUT: ${e}`);
      }
    });
    const bypass = this.el("lut-bypass");
    // Bypass switches the LUT off for the picture and the scopes, but keeps it
    // loaded and remembers where it was applied.
    this.lutBypassed = false;
    const options = () =>
      this.app
        .invoke("set_lut_options", this.lutBypassed ? { view: false, measure: false } : { view: view.checked, measure: measure.checked })
        .catch(() => {});
    this.setLutBypass = (on) => {
      if (bypass.disabled) return;
      this.lutBypassed = on;
      bypass.setAttribute("aria-pressed", String(on));
      bypass.textContent = on ? "Bypassed" : "Bypass";
      options();
      this.app.notify(on ? "LUT bypassed" : "LUT on again");
    };
    bypass.addEventListener("click", () => this.setLutBypass(!this.lutBypassed));
    view.addEventListener("change", options);
    measure.addEventListener("change", options);
    this.el("lut-remove").addEventListener("click", async () => {
      await this.app.invoke("clear_lut").catch(() => {});
      this.el("lut-name").textContent = "No LUT loaded";
      this.el("lut-remove").disabled = true;
      this.el("lut-toggle").setAttribute("aria-pressed", "false");
      this.lutBypassed = false;
      bypass.disabled = true;
      bypass.hidden = true;
      bypass.setAttribute("aria-pressed", "false");
      bypass.textContent = "Bypass";
    });
  }

  // ---------- recording ----------

  loadRecordSettings() {
    try {
      return { codec: "h264", crf: 18, folder: "", ffmpeg: "", ...JSON.parse(localStorage.getItem(REC_KEY) || "{}") };
    } catch {
      return { codec: "h264", crf: 18, folder: "", ffmpeg: "", audio: "first" };
    }
  }

  bindRecording() {
    const s = this.loadRecordSettings();
    const codec = this.el("rec-codec"), crf = this.el("rec-crf"), crfOut = this.el("rec-crf-value");
    const folder = this.el("rec-folder"), ffmpeg = this.el("rec-ffmpeg"), audio = this.el("rec-audio");
    codec.value = s.codec;
    audio.value = s.audio || "first";
    crf.value = s.crf;
    crfOut.textContent = s.crf;
    folder.value = s.folder;
    ffmpeg.value = s.ffmpeg;
    const save = () => {
      crfOut.textContent = crf.value;
      try {
        localStorage.setItem(REC_KEY, JSON.stringify({ codec: codec.value, crf: Number(crf.value), folder: folder.value, ffmpeg: ffmpeg.value, audio: audio.value }));
      } catch {
        // not remembered
      }
    };
    for (const input of [codec, crf, folder, ffmpeg]) input.addEventListener("input", save);
    codec.addEventListener("change", save);
    audio.addEventListener("change", save);

    this.el("ffmpeg-check").addEventListener("click", async () => {
      const info = this.el("ffmpeg-info");
      info.textContent = "Checking…";
      try {
        const r = await this.app.invoke("check_ffmpeg", { path: ffmpeg.value });
        info.textContent = `${r.version} (${r.path})`;
      } catch (e) {
        info.textContent = String(e);
      }
    });

    this.el("record").addEventListener("click", async () => {
      const btn = this.el("record");
      btn.disabled = true;
      try {
        if (this.recording) {
          const r = await this.app.invoke("stop_recording");
          this.showResult(r);
        } else {
          const path = await this.app.invoke("start_recording", {
            options: { codec: codec.value, crf: Number(crf.value), folder: folder.value, fileName: `Video Analyser ${stamp(new Date())}.mp4`, ffmpeg: ffmpeg.value, audio: audio.value },
          });
          this.app.notify(`Recording to ${path}`);
        }
      } catch (e) {
        this.app.notify(String(e), { error: true });
      }
      btn.disabled = false;
    });
  }

  showResult(r) {
    if (!r) return;
    this.shownResultKey = JSON.stringify(r);
    if (r.ok) {
      const dropped = r.dropped ? `, ${r.dropped} frames dropped and repeated` : "";
      const tracks = r.audioTracks ? `, ${r.audioTracks} audio track${r.audioTracks > 1 ? "s" : ""}` : ", no audio";
      this.app.notify(`Saved ${r.path} (${r.frames} frames${tracks}${dropped})`, { error: r.dropped > 0 });
    } else {
      this.app.notify(r.error, { error: true });
    }
  }

  /** Update recording and LUT state from the status poll. */
  onStatus(s) {
    const rec = s.recording;
    const was = this.recording;
    this.recording = !!rec;
    const btn = this.el("record");
    btn.classList.toggle("active", this.recording);
    const fmt = (sec) => `${Math.floor(sec / 60)}:${pad(Math.floor(sec % 60))}`;
    this.el("record-label").textContent = rec ? `Stop ${fmt(rec.seconds)}` : "Record";
    this.el("rec-section").hidden = !rec;
    if (rec) {
      this.el("st-rec-time").textContent = fmt(rec.seconds);
      this.el("st-rec-frames").textContent = String(rec.frames);
      this.el("st-rec-dropped").textContent = String(rec.dropped);
      this.el("st-rec-dropped").classList.toggle("warn", rec.dropped > 0);
      this.el("st-rec-path").textContent = rec.path;
      const at = rec.audioTracks || 0;
      this.el("st-rec-audio").textContent = at ? `${at} track${at > 1 ? "s" : ""}${rec.audioDropped ? `, ${rec.audioDropped} packets lost` : ""}` : "None";
      this.el("st-rec-audio").classList.toggle("warn", rec.audioDropped > 0);
    }
    // Report a finished recording once, also when it ended without the button
    // (for example because the source was stopped).
    if (!rec && s.lastRecording) {
      const key = JSON.stringify(s.lastRecording);
      if (key !== this.shownResultKey) {
        this.shownResultKey = key;
        if (was) this.showResult(s.lastRecording);
      }
    }
    const lut = s.lut;
    this.el("lut-section").hidden = !lut;
    if (lut) {
      this.el("st-lut-name").textContent = lut.name;
      const where = [lut.view && "picture", lut.measure && "scopes"].filter(Boolean).join(" and ");
      this.el("st-lut-where").textContent = this.lutBypassed ? "bypassed" : where || "nothing";
      this.el("st-lut-where").classList.toggle("warn", !!this.lutBypassed);
    }
  }
}
