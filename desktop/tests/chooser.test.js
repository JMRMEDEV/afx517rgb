// Tests for desktop/chooser.js with a fake clock.
const assert = require("node:assert/strict");
const { createDeviceChooser } = require("../chooser");

function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimer(fn, ms) { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer(id) { timers.delete(id); },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      now = end;
    },
  };
}

const dev = (id, name = "TUF-RGB") => ({ deviceId: id, deviceName: name });
let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log(`PASS  ${name}`); }
  catch (error) { failures++; console.log(`FAIL  ${name}\n      ${error.message}`); }
}

(async () => {
  await test("picks a single device after the list settles", async () => {
    const clock = fakeClock(); const calls = [];
    const choose = createDeviceChooser({ ask: async () => "x", ...clock });
    choose([dev("A")], (id) => calls.push(id));
    await clock.advance(1900);
    assert.deepEqual(calls, []);
    await clock.advance(200);
    assert.deepEqual(calls, ["A"]);
  });

  await test("waits for more devices while the list keeps changing", async () => {
    const clock = fakeClock(); const calls = []; const asked = [];
    const choose = createDeviceChooser({ ask: async (d) => { asked.push(d.length); return "B"; }, ...clock });
    choose([dev("A")], (id) => calls.push(id));
    await clock.advance(1500);
    choose([dev("A"), dev("B")], (id) => calls.push(id));
    await clock.advance(1500);
    assert.deepEqual(calls, []);
    await clock.advance(600);
    assert.deepEqual(asked, [2]);
    assert.deepEqual(calls, ["B"]);
  });

  await test("cancels when nothing is found before the timeout", async () => {
    const clock = fakeClock(); const calls = [];
    const choose = createDeviceChooser({ ask: async () => "x", timeoutMs: 5000, ...clock });
    choose([], (id) => calls.push(id));
    await clock.advance(4900);
    assert.deepEqual(calls, []);
    await clock.advance(200);
    assert.deepEqual(calls, [""]);
  });

  await test("cancel in the dialog returns an empty id", async () => {
    const clock = fakeClock(); const calls = [];
    const choose = createDeviceChooser({ ask: async () => "", ...clock });
    choose([dev("A"), dev("B")], (id) => calls.push(id));
    await clock.advance(2100);
    assert.deepEqual(calls, [""]);
  });

  await test("a failing dialog cancels instead of hanging", async () => {
    const clock = fakeClock(); const calls = [];
    const choose = createDeviceChooser({ ask: async () => { throw new Error("boom"); }, ...clock });
    choose([dev("A"), dev("B")], (id) => calls.push(id));
    await clock.advance(2100);
    assert.deepEqual(calls, [""]);
  });

  await test("answers only once and starts fresh for the next request", async () => {
    const clock = fakeClock(); const calls = [];
    const choose = createDeviceChooser({ ask: async () => "x", ...clock });
    choose([dev("A")], (id) => calls.push(["first", id]));
    await clock.advance(2100);
    await clock.advance(30000);
    assert.deepEqual(calls, [["first", "A"]]);
    choose([dev("C")], (id) => calls.push(["second", id]));
    await clock.advance(2100);
    assert.deepEqual(calls, [["first", "A"], ["second", "C"]]);
  });

  await test("no second dialog while the first is open", async () => {
    const clock = fakeClock(); const calls = []; let dialogs = 0; let answer;
    const choose = createDeviceChooser({ ask: () => { dialogs++; return new Promise((r) => { answer = r; }); }, ...clock });
    choose([dev("A"), dev("B")], (id) => calls.push(id));
    await clock.advance(2100);
    choose([dev("A"), dev("B"), dev("C")], (id) => calls.push(id));
    await clock.advance(5000);
    assert.equal(dialogs, 1);
    answer("B");
    await Promise.resolve(); await Promise.resolve();
    assert.deepEqual(calls, ["B"]);
  });

  console.log(failures ? `\n${failures} FAILED` : "\nAll passed");
  process.exit(failures ? 1 : 0);
})();
