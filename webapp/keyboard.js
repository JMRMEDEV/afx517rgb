// Keyboard map for the ASUS TUF Dash F15 (FX517), US layout.
// Single-zone backlight: every key shows the same color, as on the real laptop.
//
// The map is approximate. Sizes are in key units (1u = one letter key).
// Each row has a height and a list of keys. A key is a label string (1u)
// or [label, width, classes]. A null label leaves a gap.
// Adjust here if your unit differs (e.g. a different regional layout).

export const KEYBOARD_WIDTH_U = 15;
const ROW_GAP_U = 0.14;

const ROWS = [
  {
    h: 0.55,
    keys: [
      ["VOL −", 1.15, "hot"], ["VOL +", 1.15, "hot"], ["MIC", 1.15, "hot"],
      ["ARMOURY", 1.15, "hot"], [null, 9.25], ["⏻", 1.15, "hot key-power"],
    ],
  },
  {
    h: 0.7,
    keys: ["Esc", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12",
      ["PrtSc", 1, "small"], ["Del", 1, "small"]].map((k) => (Array.isArray(k) ? k : [k, 1, "fn"])),
  },
  {
    h: 1,
    keys: ["`", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", ["Backspace", 2, "mod right"]],
  },
  {
    h: 1,
    keys: [["Tab", 1.5, "mod"], "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", ["\\", 1.5]],
  },
  {
    h: 1,
    keys: [["Caps Lock", 1.75, "mod"], "A", "S", "D", "F", "G", "H", "J", "K", "L", ";", "'",
      ["Enter", 2.25, "mod right"]],
  },
  {
    h: 1,
    keys: [["Shift", 2.25, "mod"], "Z", "X", "C", "V", "B", "N", "M", ",", ".", "/",
      ["Shift", 1.75, "mod right"], ["↑", 1, "arrow"]],
  },
  {
    h: 1,
    keys: [["Ctrl", 1.25, "mod"], ["Fn", 1, "mod"], ["⊞", 1, "mod"], ["Alt", 1.25, "mod"],
      ["", 5.5, "space"], ["Alt", 1, "mod"], ["Ctrl", 1, "mod"],
      ["←", 1, "arrow"], ["↓", 1, "arrow"], ["→", 1, "arrow"]],
  },
];

export function buildKeyboard(container) {
  container.replaceChildren();
  let y = 0;

  for (const row of ROWS) {
    let x = 0;

    for (const entry of row.keys) {
      const [label, width = 1, classes = ""] = Array.isArray(entry) ? entry : [entry];

      if (label !== null) {
        const key = document.createElement("div");
        key.className = `key ${classes}`.trim();
        key.style.setProperty("--x", x);
        key.style.setProperty("--y", y);
        key.style.setProperty("--w", width);
        key.style.setProperty("--h", row.h);

        const legend = document.createElement("span");
        legend.textContent = label;
        key.append(legend);
        container.append(key);
      }

      x += width;
    }

    y += row.h + ROW_GAP_U;
  }

  container.style.setProperty("--rows", y - ROW_GAP_U);

  // Key unit in pixels follows the container width.
  const resize = () => container.style.setProperty("--u", `${container.clientWidth / KEYBOARD_WIDTH_U}px`);
  new ResizeObserver(resize).observe(container);
  resize();
}
