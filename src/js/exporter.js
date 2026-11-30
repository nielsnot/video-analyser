// Saving scopes as PNG and copying them to the clipboard.

const pad = (n) => String(n).padStart(2, "0");
const stamp = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;

export class Exporter {
  constructor(app) {
    this.app = app;
  }

  async save(canvas, name) {
    try {
      const path = await this.app.invoke("save_binary_file", {
        name: `Video Analyser ${name} ${stamp()}.png`,
        base64: canvas.toDataURL("image/png"),
        folder: "pictures",
      });
      this.app.notify(`Saved ${path}`);
    } catch (e) {
      this.app.notify(`Could not save the image: ${e}`, { error: true });
    }
  }

  async copy(canvas) {
    try {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      this.app.notify("Image copied to the clipboard.");
    } catch (e) {
      this.app.notify(`Copying images isn't available here (${e.message || e}). Use Save as PNG instead.`, { error: true });
    }
  }

  savePanel(p) {
    return this.save(this.withTitle(p), p.scope.name);
  }

  copyPanel(p) {
    return this.copy(this.withTitle(p));
  }

  /** The panel's canvas with its title bar, as it looks on screen. */
  withTitle(p) {
    const dpr = window.devicePixelRatio || 1;
    const head = Math.round(26 * dpr);
    const out = document.createElement("canvas");
    out.width = p.canvas.width;
    out.height = p.canvas.height + head;
    const ctx = out.getContext("2d");
    ctx.fillStyle = "#303030";
    ctx.fillRect(0, 0, out.width, head);
    ctx.fillStyle = "#dedede";
    ctx.font = `500 ${12 * dpr}px ${getComputedStyle(document.body).fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.fillText(p.scope.name, 10 * dpr, head / 2);
    ctx.drawImage(p.canvas, 0, head);
    return out;
  }

  /** The whole workspace, every panel where it is on screen. */
  layoutCanvas(layout) {
    const dpr = window.devicePixelRatio || 1;
    const root = layout.root.getBoundingClientRect();
    const out = document.createElement("canvas");
    out.width = Math.round(root.width * dpr);
    out.height = Math.round(root.height * dpr);
    const ctx = out.getContext("2d");
    ctx.fillStyle = getComputedStyle(document.body).getPropertyValue("--surround") || "#262626";
    ctx.fillRect(0, 0, out.width, out.height);
    for (const p of layout.panels) {
      const r = p.el.getBoundingClientRect();
      const img = this.withTitle(p);
      const x = (r.left - root.left + 3) * dpr, y = (r.top - root.top + 3) * dpr;
      ctx.drawImage(img, x, y, (r.width - 6) * dpr, (r.height - 6) * dpr);
    }
    return out;
  }

  saveLayout(layout) {
    return this.save(this.layoutCanvas(layout), "layout");
  }
}
