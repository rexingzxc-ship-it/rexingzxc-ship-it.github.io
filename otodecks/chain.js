/*
 * Per-deck signal chain, mirroring the C++/JUCE app's DJAudioPlayer:
 *
 *   transport (gain) -> resampler (speed) -> bipolar filter -> low shelf 300 Hz -> mid peak 3 kHz -> high shelf 4.5 kHz
 *
 * In the browser the "resampler" is the source node's playbackRate (it changes pitch with speed, like JUCE's
 * ResamplingAudioSource), so this module covers everything after it. Works on any BaseAudioContext, which is
 * what lets the filter behaviour be unit-tested offline.
 */

// Ranges taken from the original app's Customize.cpp / DJAudioPlayer.cpp
export const RANGES = {
  vol:   { min: 0,      max: 2,      def: 0.5 },     // linear gain
  speed: { min: 0.1,    max: 3,      def: 1.0 },     // resampling ratio
  freq:  { min: -5000,  max: 5000,   def: 0 },       // <0 low-pass at |f|, >0 high-pass at f, 0 = bypass
  low:   { min: 0.01,   max: 2,      def: 1.0 },     // linear gain factor (JUCE makeLowShelf gainFactor)
  mid:   { min: 0.01,   max: 2,      def: 1.0 },     // linear gain factor (JUCE makePeakFilter gainFactor)
  high:  { min: 0.01,   max: 2,      def: 1.0 },     // linear gain factor (JUCE makeHighShelf gainFactor)
};
export const EQ_FREQ = { low: 300, mid: 3000, high: 4500 };
const Q_BUTTERWORTH = 1 / Math.SQRT2;                // JUCE uses Q = 1/sqrt(2) for its shelves, peak and low/high-pass
const Q_BUTTERWORTH_DB = 20 * Math.log10(Q_BUTTERWORTH);   // Web Audio expresses low/high-pass Q in dB

/** Linear amplitude gain factor -> dB (JUCE's gainFactor is an amplitude factor). */
export const factorToDb = (f) => 20 * Math.log10(Math.max(f, 1e-4));

export function createChain(ctx) {
  const gain = ctx.createGain();
  gain.gain.value = RANGES.vol.def;

  const filter = ctx.createBiquadFilter();           // bipolar low-/high-pass; flat (0 dB peaking) when bypassed
  filter.type = 'peaking';
  filter.gain.value = 0;

  const low = ctx.createBiquadFilter();
  low.type = 'lowshelf';
  low.frequency.value = EQ_FREQ.low;
  low.gain.value = 0;

  const mid = ctx.createBiquadFilter();
  mid.type = 'peaking';
  mid.frequency.value = EQ_FREQ.mid;
  mid.Q.value = Q_BUTTERWORTH;
  mid.gain.value = 0;

  const high = ctx.createBiquadFilter();
  high.type = 'highshelf';
  high.frequency.value = EQ_FREQ.high;
  high.gain.value = 0;

  gain.connect(filter);
  filter.connect(low);
  low.connect(mid);
  mid.connect(high);
  return { input: gain, output: high, gain, filter, low, mid, high };
}

export function setVolume(chain, v) { chain.gain.gain.value = clamp(v, RANGES.vol); }

/** Bipolar filter: negative = low-pass at |hz|, positive = high-pass at hz, zero = bypass. */
export function setFilter(chain, hz) {
  const f = chain.filter;
  if (hz < 0) {
    f.type = 'lowpass';
    f.frequency.value = Math.min(-hz, 20000);
    f.Q.value = Q_BUTTERWORTH_DB;
  } else if (hz > 0) {
    f.type = 'highpass';
    f.frequency.value = Math.min(hz, 20000);
    f.Q.value = Q_BUTTERWORTH_DB;
  } else {
    f.type = 'peaking';                              // 0 dB peaking is an exact identity, unlike allpass (phase shift)
    f.gain.value = 0;
  }
}

export function setEq(chain, band, factor) {
  chain[band].gain.value = factorToDb(clamp(factor, RANGES[band]));
}

function clamp(v, r) { return Math.min(Math.max(v, r.min), r.max); }
