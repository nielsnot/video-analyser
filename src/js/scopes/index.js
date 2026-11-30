// Registry of all scope types, in the order they appear in "Add scope".

import preview from "./preview.js";
import waveform from "./waveform.js";
import vectorscope from "./vectorscope.js";
import histogram from "./histogram.js";
import cie from "./cie.js";
import diamond from "./diamond.js";
import satlum from "./satlum.js";
import lineplot from "./lineplot.js";
import channelplot from "./channelplot.js";
import skintone from "./skintone.js";
import colorbalance from "./colorbalance.js";
import quadbalance from "./quadbalance.js";
import colorinspector from "./colorinspector.js";

export const SCOPES = [
  preview, waveform, vectorscope, histogram,
  cie, diamond, satlum, channelplot, lineplot,
  skintone, colorbalance, quadbalance, colorinspector,
];
export const SCOPE_BY_ID = Object.fromEntries(SCOPES.map((s) => [s.id, s]));
