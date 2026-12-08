const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const source = fs.readFileSync(path.join(__dirname, "../public/js/mouse-tracking.js"), "utf8");

function setup(options = {}) {
  let now = 0;
  let nextTimer = 0;
  const timers = new Map();
  const beacons = [];
  const requests = [];
  function emitter(properties = {}) {
    const listeners = new Map();
    return Object.assign(properties, {
      addEventListener(name, callback) {
        if (!listeners.has(name)) listeners.set(name, []);
        listeners.get(name).push(callback);
      },
      emit(name, event = {}) {
        event.type = name;
        for (const callback of listeners.get(name) || []) callback(event);
      }
    });
  }
  class Element {
    constructor(tagName = "SPAN", href = null) {
      this.tagName = tagName;
      this.link = href ? { href } : null;
    }
    closest() { return this.link; }
  }
  const window = emitter({
    innerWidth: 1200, innerHeight: 800, thumbmarkResult: { thumbmark: "test-hash" },
    crypto, location: { href: "https://www.ghostwireclothing.com/" }, scrollX: 0, scrollY: 0,
    alloy: options.noAlloy ? undefined : (options.alloy || (() => Promise.resolve({})))
  });
  const document = emitter({
    visibilityState: "visible", cookie: options.cookie || "",
    hasFocus: () => true, querySelectorAll: () => []
  });
  vm.runInNewContext(source, {
    window, document, Element, Blob, Date,
    performance: { now: () => now, timeOrigin: 1800000000000 },
    navigator: {
      sendBeacon: options.noBeacon ? undefined : (url, body) => {
        if (options.throwBeacon) throw new Error("Unavailable");
        beacons.push({ url, body });
        return options.acceptBeacon !== false;
      }
    },
    fetch(url, request) {
      requests.push({ url, ...request });
      return Promise.resolve({ ok: true });
    },
    console: { warn() {} },
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, due: now + delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); }
  });
  function advance(time) {
    for (;;) {
      const entry = [...timers.entries()].filter(([, timer]) => timer.due <= time)
        .sort((a, b) => a[1].due - b[1].due)[0];
      if (!entry) break;
      now = entry[1].due;
      timers.delete(entry[0]);
      entry[1].callback();
    }
    now = time;
  }
  return {
    window, document, beacons, requests, advance, timers,
    element: (tagName, href) => new Element(tagName, href),
    move(time, x, y, pointerType = "mouse") {
      advance(time);
      document.emit("pointermove", { clientX: x, clientY: y, pointerType });
    },
    click(time, x, y, overrides = {}) {
      advance(time);
      document.emit("click", {
        clientX: x, clientY: y, detail: 1, button: 0, pointerType: "mouse",
        target: new Element("SPAN", "https://example.com/product"), ...overrides
      });
      return JSON.parse(JSON.stringify(window.mouseTrackingResult));
    }
  };
}

test("click uploads bounded JSON with viewport, actual target and enclosing href", async () => {
  const page = setup();
  page.move(0, 10, 20);
  const payload = page.click(10, 10, 20);
  assert.equal(payload.type, "mouse_tracking");
  assert.equal(payload.thumbmark, "test-hash");
  assert.equal(payload.analyticsConsent, "unknown");
  assert.equal(payload.version, 2);
  assert.equal(payload.timeOrigin, 1800000000000);
  assert.equal(payload.pageUrl, "https://www.ghostwireclothing.com/");
  assert.match(payload.pageVisitId, /^[a-f0-9-]{36}$/);
  assert.equal(payload.sequence, 0);
  assert.deepEqual(payload.viewport, { width: 1200, height: 800, devicePixelRatio: 1 });
  const click = payload.events.find(event => event.type === "click");
  assert.equal(click.target.tagName, "span");
  assert.equal(click.target.href, "https://example.com/product");
  assert.equal(click.target.selector, "span:nth-of-type(1)");
  assert.equal(payload.events.filter(event => event.type === "pointermove").length, 1);
  assert.deepEqual(payload.events.map(event => event.seq), [0, 1, 2]);
  assert.equal(page.beacons[0].url, "https://www.ghostwireclothing.com/api/interactions");
  assert.equal(page.beacons[0].body.type, "application/json");
  assert.deepEqual(JSON.parse(await page.beacons[0].body.text()), payload);
  assert.equal(page.requests.length, 0);
});

test("30 ms sampling retains subpixel trailing adjustments and computes speed", () => {
  const page = setup();
  page.move(0, 0, 0);
  page.move(10, 1, 0);
  page.move(20, 1.5, 0);
  page.advance(30);
  page.move(35, 1.75, 0);
  const payload = page.click(36, 1.75, 0);
  const samples = payload.events.filter(event => event.type === "pointermove");
  assert.deepEqual(samples.map(p => [p.x, p.t]), [[0, 0], [1.5, 20], [1.75, 35]]);
  assert.equal(samples[1].speed, 75);
  assert.ok(Math.abs(samples[2].speed - 16.6666666667) < 0.0001);
  assert.equal(page.timers.size, 0);
});

test("stationary positions are omitted and resuming adds an anchor without invented speed", () => {
  const page = setup();
  page.move(0, 10, 20);
  page.move(100, 10, 20);
  page.move(1000, 11, 20);
  page.move(1020, 12, 20);
  const payload = page.click(1030, 12, 20);
  assert.deepEqual(payload.events.filter(event => event.type === "pointermove").map(p => [p.x, p.t, p.kind, p.speed]), [
    [10, 0, "move", null], [10, 1000, "resume", null],
    [11, 1000, "move", null], [12, 1020, "move", 50]
  ]);
});

test("keyboard, touch and pen events do not collect or upload mouse paths", () => {
  const page = setup();
  page.move(0, 20, 20, "touch");
  page.move(1, 20, 20, "pen");
  page.click(2, 20, 20, { pointerType: "touch" });
  page.click(3, 20, 20, { pointerType: "pen" });
  page.click(4, 0, 0, { detail: 0 });
  assert.equal(page.beacons.length, 0);
  const payload = page.click(5, 10, 10, { target: null });
  assert.equal(payload.events.filter(event => event.type === "pointermove").length, 1);
  assert.equal(payload.events.find(event => event.type === "click").target, null);
});

test("rejected, absent and throwing beacons fall back to keepalive JSON fetch", () => {
  for (const options of [{ acceptBeacon: false }, { noBeacon: true }, { throwBeacon: true }]) {
    const page = setup(options);
    const payload = page.click(0, 10, 10);
    assert.equal(page.requests.length, 1);
    assert.equal(page.requests[0].url, "https://www.ghostwireclothing.com/api/interactions");
    assert.equal(page.requests[0].keepalive, true);
    assert.equal(page.requests[0].method, "POST");
    assert.equal(page.requests[0].headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(page.requests[0].body), payload);
  }
});

test("periodic uploads retain movement beyond the old 200-point cap without duplicates", async () => {
  const page = setup();
  for (let i = 0; i < 250; i++) page.move(i * 30, i, 0);
  page.click(7500, 249, 0);
  const batches = await Promise.all(page.beacons.map(async beacon => JSON.parse(await beacon.body.text())));
  const events = batches.flatMap(batch => batch.events);
  assert.equal(events.filter(event => event.type === "pointermove").length, 250);
  assert.deepEqual(batches.map(batch => batch.sequence), batches.map((_, index) => index));
  assert.deepEqual(events.map(event => event.seq), events.map((_, index) => index));
  assert.ok(batches.some(batch => batch.reason === "interval"));
  assert.ok(page.beacons.every(beacon => beacon.body.size <= 48000));
  assert.equal(page.click(7501, 249, 0).events.filter(event => event.type === "pointermove").length, 0);
});

test("pagehide flushes pending data; pageshow starts a distinct visit without duplicate handlers", async () => {
  const page = setup();
  page.move(0, 10, 10);
  page.move(10, 11, 10);
  page.window.emit("pagehide");
  assert.equal(page.timers.size, 0);
  assert.equal(page.window.mouseTrackingResult, null);
  const previous = JSON.parse(await page.beacons[0].body.text());
  assert.equal(previous.reason, "pagehide");
  assert.equal(previous.events.filter(event => event.type === "pointermove").length, 2);
  page.click(40, 11, 10);
  assert.equal(page.beacons.length, 1);
  page.window.emit("pageshow");
  page.window.emit("pageshow");
  const payload = page.click(50, 20, 20);
  assert.equal(payload.events.filter(event => event.type === "page_start").length, 1);
  assert.equal(payload.events.find(event => event.type === "pointermove").t, 10);
  assert.notEqual(payload.pageVisitId, previous.pageVisitId);
  assert.equal(payload.timeOrigin, previous.timeOrigin + 40);
  assert.equal(payload.sequence, 0);
  assert.equal(page.beacons.length, 2);
});

test("blur, resize and visibility flush paths and record lifecycle changes", async () => {
  for (const reason of ["blur", "resize", "hidden"]) {
    const page = setup();
    page.move(0, 10, 10);
    page.move(10, 11, 10);
    if (reason === "hidden") {
      page.document.visibilityState = "hidden";
      page.document.emit("visibilitychange");
    } else page.window.emit(reason);
    const boundary = JSON.parse(await page.beacons[0].body.text());
    assert.equal(boundary.events.filter(event => event.type === "pointermove").length, 2);
    assert.equal(boundary.events.at(-1).type, reason === "hidden" ? "visibility" : reason);
    const payload = page.click(20, 12, 10);
    const moves = payload.events.filter(event => event.type === "pointermove");
    assert.equal(moves.length, 1);
    assert.equal(moves[0].x, 12);
  }
});

const exampleEcid = "12345678901234567890123456789012345678";
const settleIdentity = () => new Promise(resolve => setImmediate(resolve));

test("consent choice is read fresh on every click and included in both transports", async () => {
  for (const acceptBeacon of [true, false]) {
    const page = setup({ acceptBeacon });
    const cases = [
      ["", "unknown"],
      ["other=value; ConsentStatus=in; another=value", "in"],
      ["ConsentStatus=out", "out"],
      ["ConsentStatus=invalid", "unknown"],
      ["OtherConsentStatus=in; ConsentStatusExtra=out", "unknown"],
      ["ConsentStatus=", "unknown"]
    ];
    for (const [index, [cookie, expected]] of cases.entries()) {
      page.document.cookie = cookie;
      const payload = page.click(index, 10, 10);
      assert.equal(payload.analyticsConsent, expected);
      const json = acceptBeacon ? await page.beacons[index].body.text() : page.requests[index].body;
      assert.equal(JSON.parse(json).analyticsConsent, expected);
    }
  }
});

test("unreadable consent cookies do not prevent uploads", () => {
  const page = setup();
  Object.defineProperty(page.document, "cookie", { get() { throw new Error("Blocked"); } });
  assert.equal(page.click(0, 10, 10).analyticsConsent, "unknown");
  assert.equal(page.beacons.length, 1);
});

test("Alloy ECID is cached as a string and included in beacon and fetch payloads", async () => {
  for (const acceptBeacon of [true, false]) {
    const calls = [];
    const page = setup({ acceptBeacon, alloy: (command, options) => {
      calls.push([command, options]);
      return Promise.resolve({ identity: { ECID: exampleEcid } });
    } });
    await settleIdentity();
    const payload = page.click(0, 10, 10);
    assert.equal(payload.ecid, exampleEcid);
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [["getIdentity", { namespaces: ["ECID"] }]]);
    const uploaded = acceptBeacon ? await page.beacons[0].body.text() : page.requests[0].body;
    assert.equal(JSON.parse(uploaded).ecid, exampleEcid);
    page.click(1, 10, 10);
    assert.equal(calls.length, 1);
  }
});

test("delayed Alloy loading resolves ECID without delaying earlier clicks", async () => {
  const page = setup({ noAlloy: true });
  assert.equal(page.click(0, 10, 10).ecid, null);
  assert.equal(page.beacons.length, 1);
  page.window.alloy = () => Promise.resolve({ identity: { ECID: exampleEcid } });
  page.advance(200);
  await settleIdentity();
  assert.equal(page.click(201, 10, 10).ecid, exampleEcid);
});

test("pending identity requests do not block clicks or create duplicate requests", async () => {
  let resolve;
  let calls = 0;
  const page = setup({ alloy: () => {
    calls += 1;
    return new Promise(done => { resolve = done; });
  } });
  assert.equal(page.click(0, 10, 10).ecid, null);
  assert.equal(page.click(1, 10, 10).ecid, null);
  assert.equal(page.beacons.length, 2);
  assert.equal(calls, 1);
  resolve({ identity: { ECID: exampleEcid } });
  await settleIdentity();
  assert.equal(page.click(2, 10, 10).ecid, exampleEcid);
});

test("failed or malformed identity lookups leave ECID null and uploads working", async () => {
  for (const alloy of [
    () => { throw new Error("Not configured"); },
    () => Promise.reject(new Error("Consent denied")),
    () => Promise.resolve({}),
    () => Promise.resolve({ identity: { ECID: 123 } }),
    () => Promise.resolve({ identity: { ECID: "invalid" } })
  ]) {
    const page = setup({ alloy });
    await settleIdentity();
    assert.equal(page.click(0, 10, 10).ecid, null);
    assert.equal(page.beacons.length, 1);
    await settleIdentity();
  }
});

test("pagehide discards stale identities and restoration requests a fresh ECID", async () => {
  const resolves = [];
  const page = setup({ alloy: () => new Promise(resolve => resolves.push(resolve)) });
  page.window.emit("pagehide");
  page.window.emit("pageshow");
  resolves[0]({ identity: { ECID: exampleEcid } });
  await settleIdentity();
  assert.equal(page.click(0, 10, 10).ecid, null);
  const freshEcid = "98765432109876543210987654321098765432";
  resolves[1]({ identity: { ECID: freshEcid } });
  await settleIdentity();
  assert.equal(page.click(1, 10, 10).ecid, freshEcid);
});

test("missing Alloy polling is bounded and cancelled on pagehide", () => {
  const page = setup({ noAlloy: true });
  page.advance(10000);
  assert.equal(page.timers.size, 0);
  page.window.emit("pagehide");
  page.window.emit("pageshow");
  assert.equal(page.timers.size, 2);
  page.window.emit("pagehide");
  assert.equal(page.timers.size, 0);
});

test("activity uploads after two seconds without a click and idle periods send no empty batches", async () => {
  const page = setup();
  page.move(100, 10, 10);
  page.move(110, 11, 10);
  page.advance(1999);
  assert.equal(page.beacons.length, 0);
  page.advance(2000);
  assert.equal(page.beacons.length, 1);
  const payload = JSON.parse(await page.beacons[0].body.text());
  assert.equal(payload.reason, "interval");
  assert.equal(payload.events.filter(event => event.type === "pointermove").length, 2);
  page.advance(20000);
  assert.equal(page.beacons.length, 1);
  page.move(20001, 20, 20);
  page.advance(22001);
  assert.equal(page.beacons.length, 2);
});

test("scrolling captures window and container positions with trailing samples and ordered event times", () => {
  const page = setup();
  const container = page.element("DIV");
  container.scrollLeft = 5;
  container.scrollTop = 100;
  page.window.scrollY = 200;
  page.document.emit("scroll", { target: page.document });
  page.document.emit("scroll", { target: container });
  page.move(10, 20, 20);
  page.advance(20);
  page.window.scrollY = 210;
  page.document.emit("scroll", { target: page.document });
  page.advance(25);
  container.scrollTop = 105;
  page.document.emit("scroll", { target: container });
  page.advance(30);
  page.window.scrollY = 220;
  page.document.emit("scroll", { target: page.document });
  page.advance(50);
  const payload = page.click(60, 20, 20);
  const scrolls = payload.events.filter(event => event.type === "scroll");
  assert.deepEqual(scrolls.map(event => [event.x, event.y, event.t]), [
    [0, 200, 0], [5, 100, 0], [5, 105, 25], [0, 220, 30]
  ]);
  assert.equal(scrolls[0].target, null);
  assert.equal(scrolls[1].target.selector, "div:nth-of-type(1)");
  assert.deepEqual(payload.events.map(event => event.t), payload.events.map(event => event.t).sort((a, b) => a - b));
});

test("click flushes final scroll and pointer positions before the upload", () => {
  const page = setup();
  page.document.emit("scroll", { target: page.document });
  page.advance(10);
  page.window.scrollY = 12;
  page.document.emit("scroll", { target: page.document });
  page.move(11, 1, 1);
  page.move(12, 2, 1);
  const payload = page.click(13, 3, 1);
  assert.deepEqual(payload.events.filter(event => event.type === "scroll").map(event => event.y), [0, 12]);
  assert.equal(payload.events.at(-2).x, 3);
  assert.equal(payload.events.at(-1).type, "click");
  assert.equal(page.timers.size, 0);
});

test("pointerdown and pointerup preserve exact coordinates, buttons, modifiers and locators", () => {
  const page = setup();
  const link = page.element("A", "https://example.com/");
  const span = page.element("SPAN", "https://example.com/");
  span.parentElement = link;
  link.children = [page.element("SPAN"), span];
  page.document.emit("pointerdown", {
    pointerType: "mouse", detail: 0, clientX: 10, clientY: 20,
    button: 0, buttons: 1, ctrlKey: true, target: span
  });
  page.advance(10);
  page.document.emit("pointerup", {
    pointerType: "mouse", detail: 0, clientX: 11, clientY: 21,
    button: 0, buttons: 0, target: span
  });
  const payload = page.click(11, 11, 21, { target: span });
  const actions = payload.events.filter(event => event.type !== "pointermove" && event.type !== "page_start");
  assert.deepEqual(actions.map(event => event.type), ["pointerdown", "pointerup", "click"]);
  assert.equal(actions[0].modifiers.ctrl, true);
  assert.equal(actions[0].buttons, 1);
  assert.equal(actions[0].target.selector, "a:nth-of-type(1) > span:nth-of-type(2)");
  assert.deepEqual(actions.map(event => [event.x, event.y]), [[10, 20], [11, 21], [11, 21]]);
});

test("size-triggered batches preserve every event and stay within the beacon budget", async () => {
  const page = setup();
  for (let index = 0; index < 205; index++) {
    page.document.emit("pointerdown", {
      pointerType: "mouse", detail: 0, clientX: 10, clientY: 10,
      button: 0, target: page.element("A", "https://example.com/" + '"'.repeat(2048))
    });
  }
  page.window.emit("pagehide");
  const batches = await Promise.all(page.beacons.map(async beacon => JSON.parse(await beacon.body.text())));
  assert.ok(batches.length > 2);
  assert.ok(page.beacons.every(beacon => beacon.body.size <= 48000));
  assert.ok(batches.every(batch => batch.events.length <= 200));
  const events = batches.flatMap(batch => batch.events);
  assert.equal(events.filter(event => event.type === "pointerdown").length, 205);
  assert.deepEqual(events.map(event => event.seq), events.map((_, index) => index));
  assert.ok(batches.some(batch => batch.reason === "size"));
});

test("resize and navigation snapshots preserve the shared clock and changed state", () => {
  const page = setup();
  page.advance(100);
  page.window.innerHeight = 600;
  page.window.emit("resize");
  const resized = page.window.mouseTrackingResult;
  assert.equal(resized.events.at(-1).viewport.height, 600);
  assert.equal(resized.events.at(-1).t, 100);
  page.advance(150);
  page.window.location.href += "#products";
  page.window.emit("hashchange");
  const navigated = page.window.mouseTrackingResult;
  assert.equal(navigated.pageVisitId, resized.pageVisitId);
  assert.equal(navigated.events[0].url, "https://www.ghostwireclothing.com/#products");
  assert.equal(navigated.events[0].t, 150);
  assert.equal(navigated.sequence, resized.sequence + 1);
});