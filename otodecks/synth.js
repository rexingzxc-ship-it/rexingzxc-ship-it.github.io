/*
 * Demo loops synthesised in the browser with an OfflineAudioContext, so the page ships no audio files
 * (and no copyrighted material). Every pattern ends before the loop point, so each track loops cleanly.
 */
const SR = 44100;
const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);

function noise(oc) {
  const b = oc.createBuffer(1, SR, SR), d = b.getChannelData(0);
  let seed = 12345;                                         // deterministic noise: same loop every time
  for (let i = 0; i < d.length; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; d[i] = (seed / 4294967296) * 2 - 1; }
  return b;
}

function adsr(g, t, peak, a, len, floor = 0.0001) {
  g.gain.setValueAtTime(floor, t);
  g.gain.linearRampToValueAtTime(peak, t + a);
  g.gain.exponentialRampToValueAtTime(floor, t + len);
}

const voices = {
  kick(oc, out, t, v = 0.9) {
    const o = oc.createOscillator(), g = oc.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(165, t);
    o.frequency.exponentialRampToValueAtTime(44, t + 0.13);
    adsr(g, t, v, 0.004, 0.34);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.36);
  },
  hat(oc, out, t, nz, v = 0.18, len = 0.05) {
    const s = oc.createBufferSource(), hp = oc.createBiquadFilter(), g = oc.createGain();
    s.buffer = nz; hp.type = 'highpass'; hp.frequency.value = 7500;
    adsr(g, t, v, 0.001, len);
    s.connect(hp).connect(g).connect(out); s.start(t, 0.1); s.stop(t + len + 0.02);
  },
  snare(oc, out, t, nz, v = 0.5) {
    const s = oc.createBufferSource(), bp = oc.createBiquadFilter(), g = oc.createGain();
    s.buffer = nz; bp.type = 'bandpass'; bp.frequency.value = 1900; bp.Q.value = 0.8;
    adsr(g, t, v, 0.002, 0.17);
    s.connect(bp).connect(g).connect(out); s.start(t, 0.3); s.stop(t + 0.2);
  },
  bass(oc, out, t, f, len, v = 0.5) {
    const o = oc.createOscillator(), lp = oc.createBiquadFilter(), g = oc.createGain();
    o.type = 'sawtooth'; o.frequency.value = f; lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 3;
    adsr(g, t, v, 0.006, len);
    o.connect(lp).connect(g).connect(out); o.start(t); o.stop(t + len + 0.02);
  },
  pluck(oc, out, t, f, len, v = 0.16) {
    const o = oc.createOscillator(), lp = oc.createBiquadFilter(), g = oc.createGain();
    o.type = 'square'; o.frequency.value = f; lp.type = 'lowpass';
    lp.frequency.setValueAtTime(3600, t); lp.frequency.exponentialRampToValueAtTime(500, t + len);
    adsr(g, t, v, 0.003, len);
    o.connect(lp).connect(g).connect(out); o.start(t); o.stop(t + len + 0.02);
  },
  pad(oc, out, t, freqs, len, v = 0.07) {
    const g = oc.createGain(), lp = oc.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 1500;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(v, t + len * 0.35);
    g.gain.linearRampToValueAtTime(0.0001, t + len);
    g.connect(lp).connect(out);
    for (const f of freqs) for (const det of [-6, 6]) {
      const o = oc.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det;
      o.connect(g); o.start(t); o.stop(t + len + 0.02);
    }
  },
};

const A1 = 33, C = (n) => midi(n);

export const SYNTH_TRACKS = [
  {
    title: 'Four on the Floor (demo loop)', bpm: 120, bars: 8,
    build(oc, out, beat) {
      const nz = noise(oc), bassLine = [33, 0, 33, 40, 33, 0, 36, 0];            // A1 / E2 / C2 pattern per bar, on eighths
      for (let bar = 0; bar < 8; bar++) for (let b = 0; b < 4; b++) {
        const t = (bar * 4 + b) * beat;
        voices.kick(oc, out, t);
        voices.hat(oc, out, t + beat / 2, nz);
        if (b % 2 === 1) voices.snare(oc, out, t, nz, 0.35);
        for (let h = 0; h < 2; h++) {
          const n = bassLine[b * 2 + h]; if (n) voices.bass(oc, out, t + h * beat / 2, C(n), beat / 2 * 0.9, 0.42);
        }
      }
    },
  },
  {
    title: 'Arp Machine (demo loop)', bpm: 128, bars: 8,
    build(oc, out, beat) {
      const nz = noise(oc), chords = [[57, 60, 64], [53, 57, 60], [60, 64, 67], [55, 59, 62]];   // Am F C G
      for (let bar = 0; bar < 8; bar++) {
        const chord = chords[Math.floor(bar / 2) % 4];
        for (let s = 0; s < 16; s++) {
          const t = (bar * 4) * beat + s * beat / 4;
          const note = chord[[0, 1, 2, 1][s % 4]] + (s % 8 >= 4 ? 12 : 0);
          voices.pluck(oc, out, t, midi(note), beat / 4 * 1.6);
          if (s % 2 === 1) voices.hat(oc, out, t, nz, 0.1, 0.035);
          if (s % 8 === 0) voices.kick(oc, out, t, 0.75);
        }
        voices.bass(oc, out, bar * 4 * beat, midi(chord[0] - 24), beat * 3.6, 0.38);
      }
    },
  },
  {
    title: 'Pad & Pulse (demo loop)', bpm: 100, bars: 4,
    build(oc, out, beat) {
      const nz = noise(oc), chords = [[57, 60, 64, 67], [53, 57, 60, 64], [55, 59, 62, 66], [52, 55, 59, 62]];
      for (let bar = 0; bar < 4; bar++) {
        voices.pad(oc, out, bar * 4 * beat, chords[bar].map(midi), 4 * beat - 0.1);
        voices.kick(oc, out, bar * 4 * beat, 0.8);
        voices.kick(oc, out, (bar * 4 + 2.5) * beat, 0.6);
        for (let h = 0; h < 8; h++) voices.hat(oc, out, (bar * 4 + h / 2) * beat + beat / 4, nz, 0.07, 0.03);
        voices.bass(oc, out, bar * 4 * beat, midi(chords[bar][0] - 24), beat * 3.5, 0.35);
      }
    },
  },
  {
    title: 'Breakbeat (demo loop)', bpm: 140, bars: 8,
    build(oc, out, beat) {
      const nz = noise(oc), step = beat / 4;
      for (let bar = 0; bar < 8; bar++) {
        const t0 = bar * 4 * beat;
        for (const s of [0, 6, 10]) voices.kick(oc, out, t0 + s * step, 0.9);
        for (const s of [4, 12]) voices.snare(oc, out, t0 + s * step, nz, 0.55);
        for (let s = 0; s < 16; s += 2) voices.hat(oc, out, t0 + s * step, nz, s % 4 === 0 ? 0.16 : 0.1, 0.04);
        voices.bass(oc, out, t0, C(A1 + (bar % 2 ? 3 : 0)), step * 5, 0.4);
        voices.bass(oc, out, t0 + 10 * step, C(A1 + (bar % 2 ? 3 : 0) + 7), step * 4, 0.34);
      }
    },
  },
];

/** Render one demo loop to a stereo AudioBuffer. */
export async function renderSynth(spec) {
  const beat = 60 / spec.bpm, dur = beat * 4 * spec.bars;
  const oc = new OfflineAudioContext(2, Math.ceil(dur * SR), SR);
  const out = oc.createGain();
  out.gain.value = 0.85;
  out.connect(oc.destination);
  spec.build(oc, out, beat);
  return oc.startRendering();
}
