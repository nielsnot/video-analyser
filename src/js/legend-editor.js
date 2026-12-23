// Editor for your own false colour legends: bands of luma levels with a
// colour and a name, kept under a name and chosen like any preset (e.g. a
// football legend that marks the pitch around 50 %).

import { PRESETS, bandsFor, loadLegends, saveLegends, colorFor } from "./falsecolor.js";

const LO = -7, HI = 109;

/** Draw the levels from -7 to 109 % as a bar: band colours, grey between. */
export function drawGradient(ctx, x, y, w, h, bands) {
  for (let i = 0; i < w; i++) {
    const pct = LO + ((i + 0.5) / w) * (HI - LO);
    const c = colorFor(pct, bands);
    const g = Math.round(Math.max(0, Math.min(1, pct / 100)) * 255);
    ctx.fillStyle = c ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgb(${g},${g},${g})`;
    ctx.fillRect(x + i, y, 1, h);
  }
}

const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
};

/**
 * Open the editor for a picture panel. Starts with the panel's own legend,
 * or a copy of the preset it uses.
 */
export function openLegendEditor(panel, app) {
  document.querySelector(".legend-editor")?.remove();
  let legends = loadLegends();
  const current = String(panel.settings.falsePreset || "");
  let editing = current.startsWith("user:") ? legends.find((l) => `user:${l.id}` === current) : null;
  if (!editing) {
    const from = PRESETS[current] ? PRESETS[current].name : "False colour";
    const bands = (bandsFor(panel.settings) || []).map((b) => [...b]);
    editing = { id: "", name: `${from} (mine)`, bands: bands.length ? bands : [[45, 55, "#33d17a", "Pitch"]] };
  } else {
    editing = { ...editing, bands: editing.bands.map((b) => [...b]) };
  }

  const box = el("div", { className: "legend-editor", role: "dialog", ariaLabel: "False colour legends" });
  const head = el("div", { className: "legend-head" }, el("strong", { textContent: "False colour legend" }));
  const close = el("button", { className: "icon-button", textContent: "✕", title: "Close without saving", ariaLabel: "Close" });
  head.append(close);
  const pick = el("select", { title: "Your legends" });
  const name = el("input", { type: "text", maxLength: 60, placeholder: "Name, e.g. Football pitch", value: editing.name });
  const top = el("div", { className: "legend-top" }, el("label", {}, el("span", { textContent: "Open" }), pick), el("label", {}, el("span", { textContent: "Name" }), name));
  const canvas = el("canvas", { className: "legend-bar", width: 560, height: 26 });
  const rows = el("div", { className: "legend-rows" });
  const help = el("p", { className: "legend-help", textContent: "Each band colours the levels from its lower to its upper value (in % of the luma range, −7 to 109). Levels outside every band stay grey." });
  const add = el("button", { textContent: "Add band" });
  const del = el("button", { textContent: "Delete legend", className: "legend-delete" });
  const save = el("button", { textContent: "Save and use", className: "primary" });
  const foot = el("div", { className: "legend-foot" }, add, el("span", { className: "spacer" }), del, save);
  box.append(head, top, canvas, help, rows, foot);
  document.body.append(box);

  const fillPick = () => {
    pick.innerHTML = "";
    pick.append(new Option("New legend", ""));
    for (const l of legends) pick.append(new Option(l.name, l.id));
    pick.value = editing.id || "";
    del.disabled = !editing.id;
  };

  const drawBar = () => {
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    drawGradient(ctx, 0, 0, w, 16, editing.bands);
    ctx.fillStyle = "#9a9a9a";
    ctx.font = "10px system-ui, sans-serif";
    ctx.textBaseline = "top";
    for (const p of [0, 25, 50, 75, 100]) {
      const x = ((p - LO) / (HI - LO)) * w;
      ctx.fillRect(Math.round(x), 16, 1, 3);
      ctx.textAlign = p === 0 ? "left" : p === 100 ? "right" : "center";
      ctx.fillText(`${p}`, x, 17);
    }
  };

  const renderRows = () => {
    rows.innerHTML = "";
    rows.append(el("div", { className: "legend-row legend-row-head" }, ...["From %", "To %", "Colour", "Name", ""].map((t) => el("span", { textContent: t }))));
    editing.bands.forEach((b, i) => {
      const from = el("input", { type: "number", step: "0.5", min: LO, max: HI, value: b[0], title: "From (included)" });
      const to = el("input", { type: "number", step: "0.5", min: LO, max: HI, value: b[1], title: "To (not included, except for the last band)" });
      const color = el("input", { type: "color", value: b[2], title: "Colour" });
      const label = el("input", { type: "text", maxLength: 40, value: b[3] || "", placeholder: "e.g. Pitch" });
      const remove = el("button", { className: "icon-button", textContent: "✕", title: "Remove this band", ariaLabel: "Remove band" });
      const sync = () => {
        b[0] = Number(from.value);
        b[1] = Number(to.value);
        b[2] = color.value;
        b[3] = label.value;
        drawBar();
      };
      for (const inp of [from, to, color, label]) inp.addEventListener("input", sync);
      remove.addEventListener("click", () => {
        editing.bands.splice(i, 1);
        renderRows();
      });
      rows.append(el("div", { className: "legend-row" }, from, to, color, label, remove));
    });
    drawBar();
  };

  pick.addEventListener("change", () => {
    const l = legends.find((x) => x.id === pick.value);
    editing = l ? { ...l, bands: l.bands.map((b) => [...b]) } : { id: "", name: "My legend", bands: [[45, 55, "#33d17a", "Pitch"]] };
    name.value = editing.name;
    fillPick();
    renderRows();
  });
  add.addEventListener("click", () => {
    const last = editing.bands[editing.bands.length - 1];
    const start = last ? Math.min(HI - 5, last[1]) : 40;
    editing.bands.push([start, Math.min(HI, start + 10), "#ff8fab", ""]);
    renderRows();
  });
  del.addEventListener("click", () => {
    if (!editing.id) return;
    legends = legends.filter((l) => l.id !== editing.id);
    saveLegends(legends);
    if (panel.settings.falsePreset === `user:${editing.id}`) app.layout.updateSetting(panel, "falsePreset", "exposure");
    app.notify(`Deleted the legend "${editing.name}".`);
    box.remove();
  });
  const finish = () => {
    box.remove();
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (ev) => {
    if (ev.key === "Escape") {
      ev.stopPropagation();
      finish();
    }
  };
  document.addEventListener("keydown", onKey, true);
  close.addEventListener("click", finish);
  save.addEventListener("click", () => {
    const bands = editing.bands
      .map((b) => [Math.max(LO, Math.min(HI, Number(b[0]))), Math.max(LO, Math.min(HI, Number(b[1]))), b[2], String(b[3] || "").trim()])
      .filter((b) => Number.isFinite(b[0]) && Number.isFinite(b[1]) && b[1] > b[0])
      .sort((a, b) => a[0] - b[0]);
    const legend = { id: editing.id || `l${Date.now().toString(36)}`, name: name.value.trim() || "My legend", bands };
    const i = legends.findIndex((l) => l.id === legend.id);
    if (i >= 0) legends[i] = legend;
    else legends.push(legend);
    saveLegends(legends);
    app.layout.updateSetting(panel, "falsePreset", `user:${legend.id}`);
    if (panel.settings.view !== "false") app.layout.updateSetting(panel, "view", "false");
    app.notify(`Saved the legend "${legend.name}" and using it.`);
    finish();
  });

  fillPick();
  renderRows();
  name.focus();
}
