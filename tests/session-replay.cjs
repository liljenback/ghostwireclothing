const fs = require("node:fs/promises");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium, expect } = require("@playwright/test");

const baseUrl = "https://www.ghostwireclothing.com";
const viewport = { width: 1280, height: 900 };
const speed = Number(process.env.REPLAY_SPEED || 1);
const scenario = process.env.REPLAY_SCENARIO || "home";
const startUrl = baseUrl + (scenario === "product-details" ? "/categories/all.html" : "/");
const outputDirectory = path.resolve("artifacts/session-replay", new Date().toISOString().replace(/[:.]/g, "-"));

function parseBody(request) {
  try { return request.postDataJSON(); } catch { return request.postData(); }
}

function requestKind(request, body) {
  const url = new URL(request.url());
  if (url.pathname === "/api/interactions") return "interactions";
  if (url.pathname === "/api/client_hints") return "client_hints";
  if (/\/interact(?:\?|$)/.test(request.url()) || body?.events?.some(event => event.xdm)) return "adobe_interact";
  if (/adobedc\.net|omtrdc\.net|demdex\.net/.test(url.hostname)) return "adobe_other";
  return null;
}

async function observe(context) {
  const requests = [];
  const records = new Map();
  const pending = new Set();
  const navigations = [];
  const errors = [];
  const beaconBodies = new Map();
  function reconcile() {
    for (const [url, bodies] of beaconBodies) {
      const matching = requests.filter(entry => entry.url === url);
      matching.forEach((entry, index) => {
        if (bodies[index]) {
          entry.requestBody = bodies[index];
          entry.bodySource = "beacon_argument";
        }
      });
    }
  }
  await context.exposeBinding("__captureBeacon", (_, url, json) => {
    let body;
    try { body = JSON.parse(json); } catch { body = json; }
    if (!beaconBodies.has(url)) beaconBodies.set(url, []);
    beaconBodies.get(url).push(body);
    reconcile();
  });
  await context.addInitScript(() => {
    const bodies = new WeakMap();
    window.Blob = new Proxy(window.Blob, {
      construct(target, args) {
        const blob = Reflect.construct(target, args);
        if (Array.isArray(args[0]) && args[0].every(part => typeof part === "string")) bodies.set(blob, args[0].join(""));
        return blob;
      }
    });
    navigator.sendBeacon = new Proxy(navigator.sendBeacon, {
      apply(target, receiver, args) {
        const json = typeof args[1] === "string" ? args[1] : bodies.get(args[1]);
        const accepted = Reflect.apply(target, receiver, args);
        if (accepted && json !== undefined) {
          window.__captureBeacon(new URL(args[0], location.href).href, json).catch(() => {});
        }
        return accepted;
      }
    });
  });
  function track(work) {
    pending.add(work);
    work.finally(() => pending.delete(work));
  }
  context.on("request", request => {
    if (request.method() !== "POST") return;
    const body = parseBody(request);
    const kind = requestKind(request, body);
    if (!kind) return;
    const entry = {
      id: requests.length,
      kind,
      observedAt: new Date().toISOString(),
      url: request.url(),
      method: request.method(),
      requestBody: body
    };
    requests.push(entry);
    records.set(request, entry);
    reconcile();
  });
  context.on("response", response => {
    const entry = records.get(response.request());
    if (!entry) return;
    entry.status = response.status();
    track((async () => {
      try {
        const text = await response.text();
        try { entry.responseBody = JSON.parse(text); } catch { entry.responseBody = text.slice(0, 100000); }
      } catch (error) {
        entry.responseReadError = error.message;
      }
    })());
  });
  context.on("requestfailed", request => {
    const entry = records.get(request);
    if (entry) entry.failure = request.failure()?.errorText;
  });
  context.on("page", page => {
    page.on("pageerror", error => errors.push({ url: page.url(), message: error.message }));
    page.on("framenavigated", frame => {
      if (frame === page.mainFrame()) navigations.push({ url: frame.url(), observedAt: new Date().toISOString() });
    });
  });
  return {
    requests, navigations, errors,
    async settle() { await Promise.allSettled([...pending]); reconcile(); }
  };
}

async function writeJson(name, value) {
  await fs.writeFile(path.join(outputDirectory, name), JSON.stringify(value, null, 2) + "\n");
}

async function newContext(browser, phase) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    recordVideo: { dir: path.join(outputDirectory, phase + "-video"), size: viewport }
  });
  await context.addCookies([{
    name: "ConsentStatus", value: "in", domain: ".ghostwireclothing.com", path: "/", secure: true, sameSite: "Lax"
  }]);
  await context.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const cursor = document.createElement("div");
      cursor.setAttribute("data-replay-cursor", "");
      cursor.style.cssText = "position:fixed;left:0;top:0;width:12px;height:12px;border:2px solid #fff;background:#d71920;border-radius:50%;pointer-events:none;z-index:2147483647;transform:translate(-30px,-30px)";
      document.documentElement.appendChild(cursor);
      document.addEventListener("pointermove", event => {
        cursor.style.transform = `translate(${event.clientX - 6}px,${event.clientY - 6}px)`;
      }, { passive: true, capture: true });
      document.addEventListener("pointerdown", () => { cursor.style.background = "#111"; }, true);
      document.addEventListener("pointerup", () => { cursor.style.background = "#d71920"; }, true);
    });
  });
  return context;
}

async function ready(page) {
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 5000))]));
  await expect(page.locator("body")).toHaveCSS("opacity", "1");
}

async function capture(browser) {
  const context = await newContext(browser, "capture");
  const network = await observe(context);
  const planned = [];
  let destination;
  let clickScroll;
  try {
    const page = await context.newPage();
    await page.goto(startUrl, { waitUntil: "domcontentloaded" });
    await ready(page);
    await page.waitForFunction(() => window.mouseTrackingResult?.version === 2, null, { timeout: 20000 });
    await page.screenshot({ path: path.join(outputDirectory, "capture-start.png") });
    await expect.poll(() => network.requests.filter(entry => entry.kind === "adobe_interact").length,
      { timeout: 30000, message: "Adobe interact request after opted-in page load" }).toBeGreaterThan(0);

    let link;
    let from;
    if (scenario === "product-details") {
      const card = page.locator("[data-product-card] .box").nth(8);
      const initialBox = await card.boundingBox();
      expect(initialBox.y, "selected product starts below the viewport").toBeGreaterThan(viewport.height);
      const targetScroll = Math.round(initialBox.y - 280);
      for (let step = 0; step < 20; step++) {
        const previousScroll = await page.evaluate(() => window.scrollY);
        const remaining = targetScroll - previousScroll;
        if (Math.abs(remaining) <= 1) break;
        await page.mouse.wheel(0, Math.sign(remaining) * Math.min(250, Math.abs(remaining)));
        await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 10000 }).not.toBe(previousScroll);
        await delay(100);
      }
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(targetScroll, 0);
      const visibleBox = await card.boundingBox();
      from = { x: visibleBox.x + visibleBox.width / 2, y: visibleBox.y + 40 };
      await page.mouse.move(from.x, from.y);
      await expect(card.locator(".option_container")).toHaveCSS("opacity", "1");
      link = card.getByRole("link", { name: "Details", exact: true });
    } else {
      const pathStarted = performance.now();
      for (let index = 0; index <= 64; index++) {
        const angle = index * Math.PI * 2 / 64;
        const point = { x: 420 + 160 * Math.cos(angle), y: 340 + 90 * Math.sin(angle) };
        await delay(Math.max(0, pathStarted + index * 25 - performance.now()));
        await page.mouse.move(point.x, point.y);
        planned.push({ type: "ellipse", ...point });
      }
      await page.mouse.wheel(0, 420);
      await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 10000 }).toBeGreaterThan(100);
      await page.mouse.wheel(0, -420);
      await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 10000 }).toBe(0);
      link = page.getByRole("link", { name: "Products", exact: true });
      from = { x: 580, y: 340 };
    }
    await expect(link).toBeVisible();
    destination = await link.evaluate(element => element.href);
    const box = await link.boundingBox();
    const target = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const straightStarted = performance.now();
    for (let index = 1; index <= 30; index++) {
      const fraction = index / 30;
      const point = { x: from.x + (target.x - from.x) * fraction, y: from.y + (target.y - from.y) * fraction };
      await delay(Math.max(0, straightStarted + index * 25 - performance.now()));
      await page.mouse.move(point.x, point.y);
      planned.push({ type: "straight", ...point });
    }
    clickScroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
    if (scenario === "product-details") {
      expect(clickScroll.y, "product click happens while scrolled down").toBeGreaterThan(300);
      await page.screenshot({ path: path.join(outputDirectory, "capture-scrolled.png") });
    }
    await page.mouse.down();
    await delay(80);
    await page.mouse.up();
    await page.waitForURL(destination, { timeout: 30000, waitUntil: "domcontentloaded" });
    await ready(page);
    await expect.poll(() => network.requests.filter(entry => entry.kind === "interactions" &&
      entry.requestBody?.pageUrl === destination).length, { timeout: 15000 }).toBeGreaterThan(0);
    await page.screenshot({ path: path.join(outputDirectory, "capture-destination.png") });
    await context.close();
    await network.settle();
    const result = {
      baseUrl, startUrl, scenario, viewport, initialConsent: "in", destination, clickScroll, planned,
      requests: network.requests, navigations: network.navigations, errors: network.errors
    };
    await writeJson("capture.json", result);
    return result;
  } catch (error) {
    await context.close().catch(() => {});
    await network.settle();
    await writeJson("capture.json", {
      baseUrl, startUrl, scenario, viewport, destination, clickScroll, planned,
      requests: network.requests, navigations: network.navigations, errors: network.errors, error: error.message
    });
    throw error;
  }
}

function prepareReplay(captured) {
  const batches = captured.requests.filter(entry => entry.kind === "interactions").map(entry => entry.requestBody);
  const clickBatch = batches.find(batch => batch.events?.some(event => event.type === "click" &&
    event.target?.href === captured.destination));
  expect(clickBatch, "captured hyperlink click").toBeTruthy();
  const source = batches.filter(batch => batch.pageVisitId === clickBatch.pageVisitId).sort((a, b) => a.sequence - b.sequence);
  const events = source.flatMap(batch => batch.events);
  expect(source.map(batch => batch.sequence)).toEqual(source.map((_, index) => index));
  expect(events.map(event => event.seq)).toEqual(events.map((_, index) => index));
  expect(events.map(event => event.t)).toEqual(events.map(event => event.t).sort((a, b) => a - b));
  const lastClick = events.findIndex(event => event.type === "click" && event.target?.href === captured.destination);
  return { batches, source, events: events.slice(0, lastClick + 1), clickBatch };
}

async function replay(browser, captured, prepared) {
  const context = await newContext(browser, "replay");
  const blocked = [];
  const actions = [];
  const checks = [];
  await context.route("**/*", async route => {
    const request = route.request();
    if (!["GET", "HEAD"].includes(request.method())) {
      blocked.push({ method: request.method(), url: request.url() });
      await route.fulfill({ status: 204 });
    } else await route.continue();
  });
  try {
    const page = await context.newPage();
    await page.goto(prepared.source[0].pageUrl, { waitUntil: "domcontentloaded" });
    await ready(page);
    const initial = prepared.events.find(event => event.type === "page_start");
    await page.evaluate(scroll => window.scrollTo({ left: scroll.x, top: scroll.y, behavior: "instant" }), initial.scroll);
    const started = performance.now();
    let previous;
    const modifiers = new Set();
    for (const event of prepared.events) {
      if (event.type === "pointermove" && event.kind !== "resume" && previous?.type === "pointermove" && previous.kind !== "resume") {
        for (let time = previous.t + 16 * speed; time < event.t; time += 16 * speed) {
          const fraction = (time - previous.t) / (event.t - previous.t);
          await delay(Math.max(0, started + time / speed - performance.now()));
          await page.mouse.move(previous.x + (event.x - previous.x) * fraction, previous.y + (event.y - previous.y) * fraction);
        }
      }
      await delay(Math.max(0, started + event.t / speed - performance.now()));
      if (event.type === "pointermove" && event.kind !== "resume") {
        await page.mouse.move(event.x, event.y);
      } else if (event.type === "scroll") {
        if (event.target) {
          expect(event.target.selector, "scroll target locator").toBeTruthy();
          await page.locator(event.target.selector).evaluate((element, entry) => {
            element.scrollTo({ left: entry.x, top: entry.y, behavior: "instant" });
          }, event);
        } else await page.evaluate(entry => window.scrollTo({ left: entry.x, top: entry.y, behavior: "instant" }), event);
        let actual;
        await expect.poll(async () => {
          actual = event.target ? await page.locator(event.target.selector).evaluate(element => ({
            x: element.scrollLeft, y: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight
          })) : await page.evaluate(() => ({
            x: window.scrollX, y: window.scrollY,
            scrollHeight: document.scrollingElement.scrollHeight, clientHeight: window.innerHeight
          }));
          return Math.max(Math.abs(actual.x - event.x), Math.abs(actual.y - event.y));
        }, { timeout: 2000, intervals: [16, 32, 50], message: "replay reaches the recorded scroll offset" }).toBeLessThanOrEqual(1);
        checks.push({ type: "scroll", seq: event.seq, requested: { x: event.x, y: event.y }, actual, passed: true });
      } else if (event.type === "pointerdown" || event.type === "pointerup") {
        for (const [key, name] of [["alt", "Alt"], ["ctrl", "Control"], ["meta", "Meta"], ["shift", "Shift"]]) {
          if (event.modifiers[key] && !modifiers.has(name)) { await page.keyboard.down(name); modifiers.add(name); }
          if (!event.modifiers[key] && modifiers.has(name)) { await page.keyboard.up(name); modifiers.delete(name); }
        }
        await page.mouse.move(event.x, event.y);
        if (event.type === "pointerdown") {
          const actual = await page.evaluate(entry => {
            const hit = document.elementFromPoint(entry.x, entry.y);
            const expected = entry.target?.selector ? document.querySelector(entry.target.selector) : null;
            return {
              matches: !!hit && hit === expected,
              href: hit?.closest("a[href]")?.href || null,
              scroll: { x: window.scrollX, y: window.scrollY }
            };
          }, event);
          checks.push({ type: "target", seq: event.seq, ...actual });
          expect(actual.matches, "recorded coordinates hit the same DOM target").toBe(true);
          expect(actual.href).toBe(event.target.href);
          expect(Math.abs(actual.scroll.x - captured.clickScroll.x)).toBeLessThanOrEqual(1);
          expect(Math.abs(actual.scroll.y - captured.clickScroll.y)).toBeLessThanOrEqual(1);
          if (captured.scenario === "product-details") {
            await page.screenshot({ path: path.join(outputDirectory, "replay-scrolled.png") });
          }
          await page.mouse.down({ button: ["left", "middle", "right"][event.button] });
        } else await page.mouse.up({ button: ["left", "middle", "right"][event.button] });
      } else if (event.type === "resize") {
        await page.setViewportSize({ width: event.viewport.width, height: event.viewport.height });
      }
      actions.push({ ...event, replayElapsedMs: performance.now() - started });
      previous = event;
    }
    await page.waitForURL(captured.destination, { timeout: 30000, waitUntil: "domcontentloaded" });
    await ready(page);
    await page.screenshot({ path: path.join(outputDirectory, "replay-destination.png") });
    const result = { speed, destination: page.url(), checks, actions, blockedRequests: blocked };
    expect(page.url()).toBe(captured.destination);
    await context.close();
    await writeJson("replay.json", result);
    return result;
  } catch (error) {
    const page = context.pages()[0];
    if (page) {
      await page.screenshot({ path: path.join(outputDirectory, "replay-failure.png"), timeout: 10000 }).catch(() => {});
      const state = await page.evaluate(() => ({
        url: location.href, scroll: { x: scrollX, y: scrollY },
        scrollHeight: document.scrollingElement.scrollHeight, clientHeight: innerHeight
      })).catch(() => null);
      checks.push({ type: "failure_state", state });
    }
    await context.close().catch(() => {});
    await writeJson("replay.json", { speed, checks, actions, blockedRequests: blocked, error: error.message });
    throw error;
  }
}

async function main() {
  if (!(speed > 0) || !Number.isFinite(speed)) throw new Error("REPLAY_SPEED must be a positive number.");
  if (!["home", "product-details"].includes(scenario)) throw new Error("REPLAY_SCENARIO must be home or product-details.");
  await fs.mkdir(outputDirectory, { recursive: true });
  console.log("Artifacts: " + outputDirectory);
  const browser = await chromium.launch({ headless: process.env.HEADED !== "1" });
  try {
    console.log("Capturing opted-in production browsing and request bodies...");
    const captured = await capture(browser);
    const prepared = prepareReplay(captured);
    await writeJson("events.json", prepared.events);
    console.log("Captured " + prepared.batches.length + " telemetry batches; replaying " + prepared.events.length + " source-page events...");
    const result = await replay(browser, captured, prepared);
    const telemetry = captured.requests.filter(entry => entry.kind === "interactions");
    const adobe = captured.requests.filter(entry => entry.kind === "adobe_interact");
    const telemetryEcids = [...new Set(prepared.batches.map(batch => batch.ecid).filter(Boolean))];
    const adobeEcids = [...new Set(adobe.flatMap(entry => (entry.responseBody?.handle || [])
      .filter(handle => handle.type === "identity:result")
      .flatMap(handle => handle.payload || [])
      .filter(identity => identity.namespace?.code === "ECID").map(identity => identity.id)))];
    const ecidJoinConfirmed = telemetryEcids.length > 0 && telemetryEcids.every(ecid => adobeEcids.includes(ecid));
    const summary = {
      passed: telemetry.every(entry => entry.status >= 200 && entry.status < 300) &&
        adobe.some(entry => entry.status >= 200 && entry.status < 300) &&
        ecidJoinConfirmed,
      replayPassed: true,
      scenario,
      startUrl,
      clickScroll: captured.clickScroll,
      scrollEvents: prepared.events.filter(event => event.type === "scroll").length,
      destination: result.destination,
      browser: browser.version(),
      replaySpeed: speed,
      telemetryBatches: telemetry.length,
      telemetryStatuses: telemetry.map(entry => entry.status || entry.failure || "pending"),
      adobeInteractCalls: adobe.length,
      adobeStatuses: adobe.map(entry => entry.status || entry.failure || "pending"),
      ecids: telemetryEcids,
      adobeEcids,
      ecidJoinConfirmed,
      xdmEvents: adobe.flatMap(entry => (entry.requestBody?.events || []).map(event => ({
        eventType: event.xdm?.eventType,
        url: event.xdm?.web?.webPageDetails?.URL,
        link: event.xdm?.web?.webInteraction
      }))),
      sourceEvents: prepared.events.length,
      pageErrors: captured.errors,
      replayChecks: result.checks,
      serverPersistenceVerified: false
    };
    await writeJson("summary.json", summary);
    console.log(JSON.stringify(summary, null, 2));
    expect(telemetry.every(entry => entry.status >= 200 && entry.status < 300), "interaction requests accepted").toBe(true);
    expect(adobe.some(entry => entry.status >= 200 && entry.status < 300), "Adobe interact request accepted").toBe(true);
    expect(ecidJoinConfirmed, "telemetry ECIDs match Adobe response identities").toBe(true);
  } catch (error) {
    await writeJson("failure.json", { message: error.message, stack: error.stack });
    throw error;
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });