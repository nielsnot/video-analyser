// Registry of all scope types.

import preview from "./preview.js";
import waveform from "./waveform.js";
import vectorscope from "./vectorscope.js";
import histogram from "./histogram.js";

export const SCOPES = [preview, waveform, vectorscope, histogram];
export const SCOPE_BY_ID = Object.fromEntries(SCOPES.map((s) => [s.id, s]));
