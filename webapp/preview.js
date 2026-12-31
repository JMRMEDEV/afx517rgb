// Recreates the firmware's lighting math so the on-screen keyboard
// matches what the LEDs do. Keep in sync with renderFrame() in tuf-rgb.ino.

export const MODES = ["SOLID", "BREATHE", "BLINK", "RAINBOW"];

// Animation period in ms for SPEED 1 ... 10 (SPEED_PERIOD_MS in firmware).
export const SPEED_PERIOD_MS = [8000, 6000, 5000, 4000, 3000, 2500, 2000, 1500, 1000, 600];

const TEST_COLORS = [
  [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0],
  [0, 255, 255], [255, 0, 255], [255, 255, 255],
];
const TEST_STEP_MS = 2000;

// Same six 256-step sectors as hueToRgb() in the firmware. hue: 0-1535.
export function hueToRgb(hue) {
  const f = hue & 0xff;
  switch (hue >> 8) {
    case 0: return [255, f, 0];
    case 1: return [255 - f, 255, 0];
    case 2: return [0, 255, f];
    case 3: return [0, 255 - f, 255];
    case 4: return [f, 0, 255];
    default: return [255, 0, 255 - f];
  }
}

// Returns { rgb: [r, g, b], level: 0-1 } where level is the PWM duty factor.
export function computeFrame(state, now) {
  if (state.test) {
    const step = Math.floor((now - state.testStart) / TEST_STEP_MS);
    if (step < TEST_COLORS.length) return { rgb: TEST_COLORS[step], level: 0.25 };
    return { rgb: [0, 0, 0], level: 0 };
  }

  if (!state.on) return { rgb: [state.r, state.g, state.b], level: 0 };

  const period = SPEED_PERIOD_MS[state.speed - 1];
  const elapsed = Math.max(0, now - state.animStart);
  const level = state.brightness / 100;
  const color = [state.r, state.g, state.b];

  switch (state.mode) {
    case "BREATHE": {
      const phase = (elapsed % period) / period;
      const wave = 0.5 - 0.5 * Math.cos(phase * 2 * Math.PI);
      return { rgb: color, level: level * wave * wave };
    }
    case "BLINK": {
      const blinkPeriod = period / 4;
      return { rgb: color, level: elapsed % blinkPeriod < blinkPeriod / 2 ? level : 0 };
    }
    case "RAINBOW": {
      const cycle = period * 3;
      const hue = Math.floor(((elapsed % cycle) * 1536) / cycle);
      return { rgb: hueToRgb(hue), level };
    }
    default:
      return { rgb: color, level };
  }
}

export function testDurationMs() {
  return TEST_COLORS.length * TEST_STEP_MS + TEST_STEP_MS;
}

// Human-readable cycle length for a mode at a given speed.
export function cycleLabel(mode, speed) {
  const period = SPEED_PERIOD_MS[speed - 1];
  const ms = mode === "BLINK" ? period / 4 : mode === "RAINBOW" ? period * 3 : period;
  return ms >= 1000 ? `${+(ms / 1000).toFixed(2)} s` : `${ms} ms`;
}
