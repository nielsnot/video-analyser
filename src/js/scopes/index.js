// Registry of all scope types, in the order they appear in "Add scope".

import preview from "./preview.js";
import waveform from "./waveform.js";
import vectorscope from "./vectorscope.js";
import tonevector from "./tonevector.js";
import histogram from "./histogram.js";
import cie from "./cie.js";
import diamond from "./diamond.js";
import satlum from "./satlum.js";
import lineplot from "./lineplot.js";
import channelplot from "./channelplot.js";
import skintone from "./skintone.js";
import colorbalance from "./colorbalance.js";
import neutral from "./neutral.js";
import twinpeaks from "./twinpeaks.js";
import quadbalance from "./quadbalance.js";
import colorinspector from "./colorinspector.js";
import faces from "./faces.js";
import colorchart from "./colorchart.js";
import view3d from "./view3d.js";
import terrain from "./terrain.js";
import info from "./info.js";
import qc from "./qc.js";
import shot from "./shot.js";
import audiometer from "./audiometer.js";
import loudness from "./loudness.js";
import goniometer from "./goniometer.js";
import surround from "./surround.js";
import spectrum from "./spectrum.js";
import avsync from "./avsync.js";

export const SCOPES = [
  preview, waveform, vectorscope, tonevector, histogram,
  cie, diamond, satlum, channelplot, lineplot,
  skintone, colorbalance, neutral, twinpeaks, quadbalance, colorinspector,
  faces, colorchart, view3d, terrain, shot, qc, info,
  audiometer, loudness, goniometer, surround, spectrum, avsync,
];
export const SCOPE_BY_ID = Object.fromEntries(SCOPES.map((s) => [s.id, s]));
