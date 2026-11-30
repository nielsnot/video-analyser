// Picture preview of the incoming signal.

import { MASK } from "../frame.js";
import { fitCanvas, font, drawMessage, COLORS, Offscreen } from "./common.js";

export default {
  id: "preview",
  name: "Picture",
  defaults: { fit: "contain", info: true },
  options: [
    { key: "fit", label: "Fit", type: "select", choices: [["contain", "Whole picture"], ["cover", "Fill panel"]] },
    { key: "info", label: "Show format", type: "check" },
  ],

  needs() {
    return MASK.PREVIEW;
  },

  create() {
    return { off: null };
  },

  draw(canvas, frame, s, state) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const p = frame && frame.preview;
    if (!p) {
      drawMessage(ctx, w, h, dpr, frame ? "Waiting for data…" : "No signal");
      return;
    }
    if (!state.off || state.off.image.width !== p.width || state.off.image.height !== p.height) {
      state.off = new Offscreen(p.width, p.height);
    }
    const px = state.off.image.data;
    for (let i = 0, o = 0; i < p.width * p.height * 3; i += 3, o += 4) {
      px[o] = p.rgb[i];
      px[o + 1] = p.rgb[i + 1];
      px[o + 2] = p.rgb[i + 2];
      px[o + 3] = 255;
    }
    const img = state.off.commit();

    // Use the real frame aspect ratio (the preview is downscaled).
    const aspect = frame.width && frame.height ? frame.width / frame.height : p.width / p.height;
    const fit = s.fit === "cover" ? Math.max : Math.min;
    const scale = fit(w / aspect, h);
    const dw = scale * aspect;
    const dh = scale;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);

    if (s.info) {
      const text = `${frame.width}×${frame.height}`;
      ctx.font = font(dpr, 10);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      ctx.fillRect(6 * dpr, 6 * dpr, tw + 10 * dpr, 16 * dpr);
      ctx.fillStyle = COLORS.label;
      ctx.fillText(text, 11 * dpr, 9 * dpr);
    }
  },
};
