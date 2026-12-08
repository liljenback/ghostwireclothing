(function () {
  "use strict";

  const endpoint = "https://www.ghostwireclothing.com/api/interactions";
  const sampleInterval = 30;
  const scrollInterval = 50;
  const uploadInterval = 2000;
  const maxEvents = 200;
  const maxPayloadBytes = 48000;
  let active = false;
  let startedAt;
  let timeOrigin;
  let pageVisitId;
  let pageUrl;
  let batchSequence;
  let eventSequence;
  let events = [];
  let sending = false;
  let uploadTimer;
  let lastMovement;
  let lastPosition;
  let pending;
  let timer;
  const scrolls = new Map();
  let ecid = null;
  let identityRequest = null;
  let identityTimer = null;
  let identityAttempts = 0;
  window.mouseTrackingResult = null;

  function getEcid() {
    if (!active || ecid || identityRequest) return;
    if (typeof window.alloy !== "function") {
      if (identityTimer == null && identityAttempts < 50) {
        identityAttempts += 1;
        identityTimer = setTimeout(function () {
          identityTimer = null;
          getEcid();
        }, 200);
      }
      return;
    }
    clearTimeout(identityTimer);
    identityTimer = null;
    const request = {};
    identityRequest = request;
    try {
      Promise.resolve(window.alloy("getIdentity", { namespaces: ["ECID"] })).then(function (result) {
        if (identityRequest !== request) return;
        const value = result?.identity?.ECID;
        ecid = typeof value === "string" && /^\d{38}$/.test(value) ? value : null;
      }).catch(function () {
        if (identityRequest === request) ecid = null;
      }).finally(function () {
        if (identityRequest === request) identityRequest = null;
      });
    } catch (error) {
      identityRequest = null;
    }
  }

  function now() {
    return performance.now() - startedAt;
  }

  function viewport() {
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio || 1
    };
  }

  function targetInfo(target) {
    if (!(target instanceof Element)) return null;
    const link = target.closest("a[href], area[href]");
    const path = [];
    let node = target;
    while (node && path.length < 20) {
      const tag = node.tagName.toLowerCase();
      const siblings = node.parentElement ? Array.from(node.parentElement.children)
        .filter(sibling => sibling.tagName === node.tagName) : [node];
      path.unshift(tag + ":nth-of-type(" + (siblings.indexOf(node) + 1) + ")");
      node = node.parentElement;
    }
    return {
      tagName: target.tagName.toLowerCase(),
      href: link ? link.href.slice(0, 2048) : null,
      selector: node ? null : path.join(" > ")
    };
  }

  function scheduleUpload() {
    if (uploadTimer == null && active && document.visibilityState !== "hidden") {
      uploadTimer = setTimeout(function () {
        uploadTimer = null;
        sendBatch("interval");
      }, uploadInterval);
    }
  }

  function record(event) {
    events.push(event);
    if (!sending && events.length >= maxEvents) sendBatch("size");
    else if (!sending) scheduleUpload();
  }

  function flushMovement() {
    clearTimeout(timer);
    timer = null;
    if (pending) {
      const point = pending;
      pending = null;
      append(point);
    }
  }

  function append(point) {
    const previous = lastMovement;
    const dt = previous ? point.t - previous.t : 0;
    point.speed = previous && dt > 0 && point.kind !== "resume" && previous.kind !== "resume" ?
      Math.hypot(point.x - previous.x, point.y - previous.y) * 1000 / dt : null;
    lastMovement = point;
    record({ type: "pointermove", ...point });
  }

  function position(x, y) {
    if (lastPosition && x === lastPosition.x && y === lastPosition.y) return;
    const point = { x, y, t: now(), kind: "move" };
    if (lastPosition && point.t - lastPosition.t > sampleInterval) {
      flushMovement();
      append({ x: lastPosition.x, y: lastPosition.y, t: point.t, kind: "resume" });
      append(point);
    } else {
      const previous = lastMovement;
      if (!previous || point.t - previous.t >= sampleInterval) {
        flushMovement();
        append(point);
      } else {
        pending = point;
        if (timer == null) timer = setTimeout(flushMovement, sampleInterval - (point.t - previous.t));
      }
    }
    lastPosition = { x, y, t: point.t };
  }

  function upload(payload) {
    const json = JSON.stringify(payload);
    try {
      if (typeof navigator.sendBeacon === "function" &&
          navigator.sendBeacon(endpoint, new Blob([json], { type: "application/json" }))) return;
    } catch (error) {
      // Unsupported or rejected beacons still get a keepalive attempt.
    }
    try {
      Promise.resolve(fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: json,
        keepalive: true
      })).then(function (response) {
        if (!response.ok) throw new Error("HTTP " + response.status);
      }).catch(function (error) {
        console.warn("[MouseTracking] Upload failed:", error);
      });
    } catch (error) {
      console.warn("[MouseTracking] Upload failed:", error);
    }
  }

  function onMove(event) {
    if (active && event.pointerType === "mouse") position(event.clientX, event.clientY);
  }

  function getAnalyticsConsent() {
    try {
      const cookie = document.cookie.split(";").map(value => value.trim())
        .find(value => value.startsWith("ConsentStatus="));
      const status = cookie ? cookie.slice("ConsentStatus=".length) : null;
      return status === "in" || status === "out" ? status : "unknown";
    } catch (error) {
      return "unknown";
    }
  }

  function flushScrolls() {
    for (const state of scrolls.values()) {
      clearTimeout(state.timer);
      state.timer = null;
      if (state.pending) {
        const event = state.pending;
        state.pending = null;
        state.lastRecorded = event.t;
        record(event);
      }
    }
  }

  function flushPending() {
    flushMovement();
    flushScrolls();
  }

  function sendBatch(reason) {
    if (!active || sending) return;
    sending = true;
    clearTimeout(uploadTimer);
    uploadTimer = null;
    flushPending();
    const queued = events.sort((left, right) => left.t - right.t);
    events = [];
    const context = {
      type: "mouse_tracking",
      version: 2,
      timestamp: new Date().toISOString(),
      thumbmark: window.thumbmarkResult?.thumbmark || null,
      ecid,
      analyticsConsent: getAnalyticsConsent(),
      pageVisitId,
      pageUrl,
      timeOrigin,
      reason,
      coordinateSpace: "viewport_css_pixels",
      speedUnit: "css_pixels_per_second",
      sampleIntervalMs: sampleInterval,
      scrollIntervalMs: scrollInterval,
      viewport: viewport()
    };
    while (queued.length) {
      let count = Math.min(queued.length, maxEvents);
      let payload;
      do {
        payload = {
          ...context,
          sequence: batchSequence,
          events: queued.slice(0, count).map((event, index) => ({ ...event, seq: eventSequence + index }))
        };
        if (new Blob([JSON.stringify(payload)]).size <= maxPayloadBytes) break;
        count = Math.floor(count / 2);
      } while (count > 0);
      if (!count) {
        console.warn("[MouseTracking] Oversized event could not be uploaded.");
        break;
      }
      batchSequence += 1;
      eventSequence += count;
      queued.splice(0, count);
      window.mouseTrackingResult = payload;
      upload(payload);
    }
    sending = false;
  }

  function onPointer(event) {
    if (!active || ((event.type === "click" || event.type === "auxclick") && event.detail === 0) ||
        (event.pointerType && event.pointerType !== "mouse")) return;
    getEcid();
    flushPending();
    position(event.clientX, event.clientY);
    flushMovement();
    record({
      type: event.type,
      t: now(),
      x: event.clientX,
      y: event.clientY,
      button: event.button,
      buttons: event.buttons,
      detail: event.detail,
      modifiers: { alt: !!event.altKey, ctrl: !!event.ctrlKey, meta: !!event.metaKey, shift: !!event.shiftKey },
      target: targetInfo(event.target)
    });
    if (event.type === "click" || event.type === "auxclick") sendBatch(event.type);
  }

  function onScroll(event) {
    if (!active) return;
    const target = event.target;
    const isWindow = target === document || target === window || target === document.scrollingElement;
    if (!isWindow && !(target instanceof Element)) return;
    const key = isWindow ? window : target;
    const x = isWindow ? window.scrollX : target.scrollLeft;
    const y = isWindow ? window.scrollY : target.scrollTop;
    let state = scrolls.get(key);
    if (!state) {
      state = { lastRecorded: -Infinity, timer: null };
      scrolls.set(key, state);
    }
    if (state.x === x && state.y === y) return;
    state.x = x;
    state.y = y;
    const entry = { type: "scroll", t: now(), x, y, target: isWindow ? null : targetInfo(target) };
    if (entry.t - state.lastRecorded >= scrollInterval) {
      state.pending = null;
      clearTimeout(state.timer);
      state.timer = null;
      state.lastRecorded = entry.t;
      record(entry);
    } else {
      state.pending = entry;
      if (state.timer == null) state.timer = setTimeout(function () {
        state.timer = null;
        if (state.pending) {
          const latest = state.pending;
          state.pending = null;
          state.lastRecorded = latest.t;
          record(latest);
        }
      }, scrollInterval - (entry.t - state.lastRecorded));
    }
  }

  function boundary(type, extra = {}) {
    if (!active) return;
    flushPending();
    record({ type, t: now(), ...extra });
    sendBatch(type);
    lastPosition = null;
    lastMovement = null;
  }

  function start() {
    if (active) return;
    events = [];
    scrolls.clear();
    lastPosition = null;
    lastMovement = null;
    pending = null;
    startedAt = performance.now();
    timeOrigin = (performance.timeOrigin || Date.now() - performance.now()) + startedAt;
    pageVisitId = window.crypto.randomUUID();
    pageUrl = window.location.href.slice(0, 2048);
    batchSequence = 0;
    eventSequence = 0;
    window.mouseTrackingResult = null;
    active = true;
    identityAttempts = 0;
    getEcid();
    record({
      type: "page_start", t: 0, viewport: viewport(),
      scroll: { x: window.scrollX, y: window.scrollY },
      visibility: document.visibilityState,
      focused: document.hasFocus(),
      analyticsConsent: getAnalyticsConsent()
    });
    for (const element of document.querySelectorAll("*")) {
      if (element.scrollLeft || element.scrollTop) onScroll({ target: element });
    }
  }

  document.addEventListener("pointermove", onMove, { passive: true, capture: true });
  for (const type of ["pointerdown", "pointerup", "pointercancel", "click", "auxclick"]) {
    document.addEventListener(type, onPointer, { passive: true, capture: true });
  }
  document.addEventListener("scroll", onScroll, { passive: true, capture: true });
  window.addEventListener("blur", function () { boundary("blur"); });
  window.addEventListener("focus", function () { boundary("focus"); });
  window.addEventListener("resize", function () { boundary("resize", { viewport: viewport() }); });
  for (const type of ["popstate", "hashchange"]) {
    window.addEventListener(type, function () {
      boundary("navigation", { url: window.location.href.slice(0, 2048) });
    });
  }
  document.addEventListener("visibilitychange", function () {
    boundary("visibility", { state: document.visibilityState });
  });
  window.addEventListener("pageshow", start);
  window.addEventListener("pagehide", function (event) {
    boundary("pagehide", { persisted: !!event.persisted });
    active = false;
    clearTimeout(uploadTimer);
    uploadTimer = null;
    clearTimeout(identityTimer);
    identityTimer = null;
    identityRequest = null;
    ecid = null;
    scrolls.clear();
    lastPosition = null;
    lastMovement = null;
    window.mouseTrackingResult = null;
  });
  start();
})();