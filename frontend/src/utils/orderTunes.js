// New-order tunes, made in the browser with Web Audio (no sound files to
// download). Each note has a soft attack and a natural fade, so tunes sound
// like instruments instead of bare beeps, and never click.
//
// tone(): one voice. bell(): a struck bell — a few out-of-tune overtones that
// fade at different speeds, which is what makes a bell sound like a bell.

function tone(ctx, out, { f, t = 0, d = 0.3, type = 'sine', g = 0.3, attack = 0.005, to = null }) {
  const start = ctx.currentTime + t;
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(f, start);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, start + d);
  env.gain.setValueAtTime(0.0001, start);
  env.gain.exponentialRampToValueAtTime(g, start + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, start + d);
  osc.connect(env).connect(out);
  osc.start(start);
  osc.stop(start + d + 0.05);
}

const BELL_PARTIALS = [[1, 1, 1], [2.76, 0.45, 0.6], [5.4, 0.25, 0.35], [8.93, 0.12, 0.2]];
function bell(ctx, out, { f, t = 0, d = 1.6, g = 0.3 }) {
  BELL_PARTIALS.forEach(([ratio, level, len]) =>
    tone(ctx, out, { f: f * ratio, t, d: d * len, g: g * level, attack: 0.002 }));
}

// A plucked string: bright at first, then mellow (a filter closing over a
// sawtooth), with a tiny bend like a sitar's buzzing bridge
function pluck(ctx, out, { f, t = 0, d = 0.9, g = 0.25 }) {
  const start = ctx.currentTime + t;
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const env = ctx.createGain();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(f * 1.01, start);
  osc.frequency.exponentialRampToValueAtTime(f, start + 0.08);
  filter.type = 'lowpass';
  filter.Q.value = 6;
  filter.frequency.setValueAtTime(f * 8, start);
  filter.frequency.exponentialRampToValueAtTime(f * 1.5, start + d);
  env.gain.setValueAtTime(0.0001, start);
  env.gain.exponentialRampToValueAtTime(g, start + 0.004);
  env.gain.exponentialRampToValueAtTime(0.0001, start + d);
  osc.connect(filter).connect(env).connect(out);
  osc.start(start);
  osc.stop(start + d + 0.05);
}

const notes = (list) => (ctx, out) => list.forEach(([f, t, stop, type = 'sine']) =>
  tone(ctx, out, { f, t, d: Math.max(0.05, stop - t), type, g: 0.9, attack: 0.004 }));

export const SOUND_TUNES = {
  // New ones
  kitchen_bell: {
    label: 'Kitchen Bell', fresh: true,
    play: (ctx, out) => { bell(ctx, out, { f: 1318, d: 1.4 }); bell(ctx, out, { f: 1318, t: 0.28, d: 1.4 }); },
  },
  temple_bell: {
    label: 'Temple Bell', fresh: true,
    play: (ctx, out) => bell(ctx, out, { f: 392, d: 2.6, g: 0.45 }),
  },
  marimba: {
    label: 'Marimba', fresh: true,
    play: (ctx, out) => [523, 659, 784, 1046].forEach((f, i) => {
      tone(ctx, out, { f, t: i * 0.11, d: 0.45, g: 0.4 });
      tone(ctx, out, { f: f * 4, t: i * 0.11, d: 0.08, g: 0.08 });
    }),
  },
  sitar: {
    label: 'Sitar Pluck', fresh: true,
    play: (ctx, out) => [[294, 0], [440, 0.16], [392, 0.32], [587, 0.5]].forEach(([f, t]) => pluck(ctx, out, { f, t })),
  },
  tabla: {
    label: 'Tabla', fresh: true,
    play: (ctx, out) => {
      const hits = [[0, 'dha'], [0.18, 'na'], [0.3, 'na'], [0.48, 'dha']];
      hits.forEach(([t, kind]) => (kind === 'dha'
        ? tone(ctx, out, { f: 150, to: 70, t, d: 0.35, g: 0.7, attack: 0.003 })
        : tone(ctx, out, { f: 660, to: 600, t, d: 0.18, g: 0.35, type: 'triangle', attack: 0.002 })));
    },
  },
  soft_chime: {
    label: 'Soft Chime', fresh: true,
    play: (ctx, out) => [880, 988, 1175, 1319, 1760].forEach((f, i) =>
      tone(ctx, out, { f, t: i * 0.09, d: 0.9, g: 0.18, type: 'triangle', attack: 0.01 })),
  },
  rush: {
    label: 'Rush Alarm (loud)', fresh: true,
    play: (ctx, out) => [0, 0.22, 0.44, 0.66].forEach((t, i) =>
      tone(ctx, out, { f: i % 2 ? 784 : 1046, t, d: 0.2, g: 0.35, type: 'square', attack: 0.003 })),
  },
  // The original six, unchanged in sound
  classic:     { label: 'Classic Beep',    play: notes([[800, 0, 0.15], [600, 0.2, 0.35], [400, 0.4, 0.55]]), gain: 0.3 },
  double_ping: { label: 'Double Ping',     play: notes([[1046, 0, 0.08], [1046, 0.18, 0.26]]), gain: 0.25 },
  ascending:   { label: 'Ascending Chime', play: notes([[400, 0, 0.14], [600, 0.16, 0.3], [800, 0.32, 0.5]]), gain: 0.28 },
  bell:        { label: 'Bell',            play: notes([[523, 0, 0.08, 'triangle'], [523, 0.02, 0.7, 'sine']]), gain: 0.35 },
  ding:        { label: 'Single Ding',     play: notes([[880, 0, 0.04, 'sine'], [880, 0.04, 0.5, 'triangle']]), gain: 0.3 },
  triple_up:   { label: 'Triple Up',       play: notes([[500, 0, 0.1], [700, 0.15, 0.25], [900, 0.3, 0.42]]), gain: 0.25 },
};

// Plays a tune through a master volume. Returns nothing; errors are swallowed
// (a sound must never break the screen).
export function playTune(ctx, id) {
  const tune = SOUND_TUNES[id] || SOUND_TUNES.classic;
  const out = ctx.createGain();
  out.gain.value = tune.gain ?? 1;
  out.connect(ctx.destination);
  tune.play(ctx, out);
}
