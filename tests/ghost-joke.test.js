const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium, expect } = require("@playwright/test");

const publicRoot = path.resolve(__dirname, "../public");
const screenshots = path.resolve(__dirname, "../artifacts/ghost-joke");

async function openPage(browser, viewport) {
  const context = await browser.newContext({ viewport });
  await context.addCookies([{ name: "ConsentStatus", value: "in", url: "https://ghostwire.test" }]);
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://ghostwire.test" || route.request().method() !== "GET") return route.abort();
    const file = path.resolve(publicRoot, "." + (url.pathname === "/" ? "/index.html" : url.pathname));
    if (!file.startsWith(publicRoot + path.sep)) return route.abort();
    try { await route.fulfill({ path: file }); } catch { await route.fulfill({ status: 404, body: "Not found" }); }
  });
  const page = await context.newPage();
  await page.goto("https://ghostwire.test/", { waitUntil: "load" });
  await expect(page.locator("body")).toHaveCSS("opacity", "1");
  await expect(page.getByRole("button", { name: "Tell a ghost joke" })).toBeVisible();
  return { page, context };
}

test("ghost jokes require a nonblank provider result, render as text, and dismiss accessibly", async () => {
  const browser = await chromium.launch();
  try {
    const { page, context } = await openPage(browser, { width: 1440, height: 1000 });
    const trigger = page.getByRole("button", { name: "Tell a ghost joke" });
    const bubble = page.locator("#ghost-joke");
    const expectedJokes = [
      "Why did the ghost go shopping? To lift its spirits!",
      "Where do ghosts buy their clothes? At the boo-tique!",
      "Why are ghosts bad at telling lies? You can see right through them!"
    ];
    for (const joke of [...expectedJokes, expectedJokes[0]]) {
      await trigger.click();
      await expect(bubble).toHaveText(joke);
      await expect(trigger).toHaveCSS("outline-style", "none");
    }
    await page.evaluate(() => { delete window.getGhostJoke; });
    await trigger.click();
    await expect(bubble).toBeHidden();
    for (const value of [undefined, null, "", "  \n ", 42]) {
      await page.evaluate(value => { window.getGhostJoke = () => value; }, value);
      await trigger.click();
      await expect(bubble).toBeHidden();
    }
    await page.evaluate(() => { window.getGhostJoke = () => { throw new Error("Unavailable"); }; });
    await trigger.click();
    await expect(bubble).toBeHidden();
    await page.evaluate(() => {
      window.jokeCalls = 0;
      window.getGhostJoke = () => "  Why did the ghost go shopping? For the boo-tique! " + (++window.jokeCalls);
    });
    await trigger.click();
    await expect(bubble).toContainText("boo-tique! 1");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(bubble.locator("svg path")).toHaveAttribute("fill", "white");
    await expect(bubble.locator("svg path")).toHaveAttribute("stroke", "black");
    await trigger.click();
    await expect(bubble).toContainText("boo-tique! 2");
    await page.keyboard.press("Escape");
    await expect(bubble).toBeHidden();
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(bubble).toBeVisible();
    await expect(trigger).toHaveCSS("outline-style", "none");
    await page.locator(".heading_container").first().click();
    await expect(bubble).toBeHidden();
    await trigger.scrollIntoViewIfNeeded();
    await page.evaluate(() => { window.getGhostJoke = () => '<img src=x onerror="alert(1)">'; });
    await trigger.click();
    await expect(bubble.locator(".ghost-joke-text")).toHaveText('<img src=x onerror="alert(1)">');
    assert.equal(await bubble.locator("img").count(), 0);
    await context.close();
  } finally { await browser.close(); }
});

test("tellJoke presents custom text without a provider and ghost clicks use the global function", async () => {
  const browser = await chromium.launch();
  try {
    const { page, context } = await openPage(browser, { width: 1440, height: 1000 });
    const bubble = page.locator("#ghost-joke");
    await page.evaluate(() => {
      delete window.getGhostJoke;
      window.tellJoke("  A custom console joke!  ");
    });
    await expect(bubble).toBeVisible();
    await expect(bubble).toHaveText("A custom console joke!");
    await expect(page.getByRole("button", { name: "Tell a ghost joke" })).toHaveAttribute("aria-expanded", "true");
    await page.evaluate(() => window.tellJoke('<img src=x onerror="alert(1)">'));
    await expect(bubble).toHaveText('<img src=x onerror="alert(1)">');
    assert.equal(await bubble.locator("img").count(), 0);
    for (const value of [undefined, null, "", "  \n ", 42]) {
      await page.evaluate(value => {
        window.tellJoke("Previous joke");
        window.tellJoke(value);
      }, value);
      await expect(bubble).toBeHidden();
    }
    await page.evaluate(() => {
      const presentJoke = window.tellJoke;
      window.presentedJokes = [];
      window.tellJoke = joke => {
        window.presentedJokes.push(joke);
        presentJoke(joke);
      };
      window.getGhostJoke = () => "A joke from the ghost";
    });
    await page.getByRole("button", { name: "Tell a ghost joke" }).click();
    await expect(bubble).toHaveText("A joke from the ghost");
    assert.deepEqual(await page.evaluate(() => window.presentedJokes), ["A joke from the ghost"]);
    await context.close();
  } finally { await browser.close(); }
});

test("async jokes cannot reopen a dismissed bubble or replace a newer joke", async () => {
  const browser = await chromium.launch();
  try {
    const { page, context } = await openPage(browser, { width: 1280, height: 900 });
    const trigger = page.getByRole("button", { name: "Tell a ghost joke" });
    const bubble = page.locator("#ghost-joke");
    await page.evaluate(() => {
      window.getGhostJoke = () => new Promise(resolve => { window.resolveJoke = resolve; });
    });
    await trigger.click();
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.resolveJoke("Old joke"));
    await expect(bubble).toBeHidden();
    await trigger.click();
    await page.evaluate(() => { window.getGhostJoke = () => Promise.resolve("New joke"); });
    await trigger.click();
    await expect(bubble).toHaveText("New joke");
    await page.evaluate(() => window.resolveJoke("Old joke"));
    await expect(bubble).toHaveText("New joke");
    await page.evaluate(() => {
      window.getGhostJoke = () => new Promise(resolve => { window.resolveJoke = resolve; });
    });
    await trigger.click();
    await page.evaluate(() => {
      window.tellJoke("Custom console joke");
      window.resolveJoke("Late provider joke");
    });
    await expect(bubble).toHaveText("Custom console joke");
    await page.evaluate(() => { window.getGhostJoke = () => Promise.reject(new Error("No joke")); });
    await trigger.click();
    await expect(bubble).toBeHidden();
    await context.close();
  } finally { await browser.close(); }
});

test("jokes disappear after reading time, reset the timer on each click, and allow longer jokes more time", async () => {
  const browser = await chromium.launch();
  try {
    const { page, context } = await openPage(browser, { width: 1440, height: 1000 });
    await page.clock.install({ time: new Date("2026-12-10T12:00:00Z") });
    await page.clock.pauseAt(new Date("2026-12-10T12:00:01Z"));
    const trigger = page.getByRole("button", { name: "Tell a ghost joke" });
    const bubble = page.locator("#ghost-joke");
    await trigger.click();
    await page.clock.runFor(7000);
    await expect(bubble).toBeVisible();
    await page.evaluate(() => window.tellJoke("A custom console joke"));
    await expect(bubble).toHaveText("A custom console joke");
    await page.clock.runFor(1000);
    await expect(bubble).toBeVisible();
    await page.clock.runFor(6999);
    await expect(bubble).toBeVisible();
    await page.clock.runFor(1);
    await expect(bubble).toBeHidden();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await page.evaluate(() => { window.getGhostJoke = () => Array(40).fill("Boo!").join(" "); });
    await trigger.click();
    await page.clock.runFor(8000);
    await expect(bubble).toBeVisible();
    await page.clock.runFor(8000);
    await expect(bubble).toBeHidden();
    await context.close();
  } finally { await browser.close(); }
});

for (const viewport of [{ width: 1440, height: 1000 }, { width: 1280, height: 720 }, { width: 1024, height: 768 }, { width: 768, height: 1024 }, { width: 390, height: 844 }, { width: 360, height: 800 }]) {
  test(`ghost target and speech bubble fit at ${viewport.width}px`, async () => {
    const browser = await chromium.launch();
    try {
      const { page, context } = await openPage(browser, viewport);
      await page.evaluate(() => { window.getGhostJoke = () => "Why did the ghost go shopping? To lift its spirits!"; });
      const trigger = page.getByRole("button", { name: "Tell a ghost joke" });
      const target = await trigger.boundingBox();
      assert.ok(target.width >= 44 && target.height >= 44, "ghost needs a usable touch target");
      const heading = page.locator(".slider_section h1");
      const shop = page.getByRole("link", { name: "Shop Now", exact: true });
      const originalHeading = await heading.boundingBox();
      const originalShop = await shop.boundingBox();
      const originalHero = await page.locator("[data-ghost-hero]").boundingBox();
      await expect(page.locator("[data-ghost-hero]")).toHaveCSS("align-items", "center");
      await expect(page.locator("[data-ghost-hero]")).toHaveCSS("padding-top", "90px");
      await expect(page.locator("[data-ghost-hero]")).toHaveCSS("padding-bottom", "75px");
      await trigger.click();
      const bubble = page.locator("#ghost-joke");
      await expect(bubble).toBeVisible();
      const bounds = await bubble.boundingBox();
      const face = await page.locator(".slider_bg_box img").evaluate(image => {
        const bounds = image.getBoundingClientRect();
        const style = getComputedStyle(image);
        const scale = (style.objectFit === "contain" ? Math.min : Math.max)(bounds.width / image.naturalWidth, bounds.height / image.naturalHeight);
        const position = style.objectPosition.split(" ").map(value => parseFloat(value) / 100);
        const width = image.naturalWidth * scale;
        const height = image.naturalHeight * scale;
        return { top: bounds.top, height: bounds.height,
          left: bounds.left + (bounds.width - width) * position[0] + width * 0.64,
          centerY: bounds.top + (bounds.height - height) * position[1] + height * 0.43 };
      });
      assert.ok(Math.abs(bounds.x + bounds.width + 8 - face.left) < 2, "bubble must stay left of the face");
      const expectedTop = face.top + Math.max(8, Math.min(face.height - bounds.height - 8,
        face.centerY - face.top - (bounds.height - 3)));
      assert.ok(Math.abs(bounds.y - expectedTop) < 2, "bubble's lower-right tail must point toward the mouth");
      assert.ok(bounds.y + bounds.height / 2 < face.centerY, "bubble body must sit above the mouth");
      const expectedFontSize = viewport.width <= 767 ? "18px" : viewport.width <= 991 ? "21px" : "26px";
      await expect(bubble.locator(".ghost-joke-text")).toHaveCSS("font-size", expectedFontSize);
      await expect(bubble.locator(".ghost-joke-text")).toHaveCSS("font-weight", "700");
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= viewport.width);
      assert.deepEqual(await heading.boundingBox(), originalHeading, "joke must not move the sale text");
      assert.deepEqual(await shop.boundingBox(), originalShop, "joke must not move Shop Now");
      assert.deepEqual(await page.locator("[data-ghost-hero]").boundingBox(), originalHero, "joke must not resize the hero");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await page.locator(".slider_section h1").evaluate(element => element.scrollWidth <= element.clientWidth), true);
      await fs.mkdir(screenshots, { recursive: true });
      await page.locator(".hero_area").screenshot({ path: path.join(screenshots, `joke-${viewport.width}.png`) });
      const skeletonJoke = "Why couldn\u2019t the skeleton go to the Christmas party?\n\nBecause he had no body to go with!";
      await page.evaluate(joke => window.tellJoke(joke), skeletonJoke);
      await expect(bubble.locator(".ghost-joke-text")).toHaveText(skeletonJoke);
      await expect(bubble.locator(".ghost-joke-text")).toHaveCSS("white-space", "pre-line");
      assert.equal(await bubble.locator(".ghost-joke-text").evaluate(element =>
        element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth), true,
      "the full two-part Christmas joke must fit without scrolling");
      assert.equal(await bubble.locator(".ghost-joke-text").evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const bounds = element.getBoundingClientRect();
        const bodyRight = bounds.left + bounds.width * 304 / 340;
        return [...range.getClientRects()].every(rect => rect.width === 0 ||
          (rect.left >= bounds.left + 6 && rect.right <= bodyRight - 6));
      }), true, "every line must stay inside the SVG body, clear of the tail");
      const expandedBounds = await bubble.boundingBox();
      assert.ok(expandedBounds.y >= 0 && expandedBounds.y + expandedBounds.height <= viewport.height,
        "the expanded bubble must stay in the viewport");
      assert.equal(await bubble.locator("svg").evaluate(element => element.viewBox.baseVal.height), expandedBounds.height);
      assert.deepEqual(await heading.boundingBox(), originalHeading, "a longer joke must not move the sale text");
      await page.locator(".hero_area").screenshot({ path: path.join(screenshots, `skeleton-${viewport.width}.png`) });
      await page.evaluate(() => { window.getGhostJoke = () => "Boo! ".repeat(200) + "a".repeat(200); });
      await trigger.click();
      await expect(bubble).toBeVisible();
      assert.equal(await bubble.locator(".ghost-joke-text").evaluate(element => element.scrollWidth <= element.clientWidth), true);
      await page.keyboard.press("Escape");
      assert.deepEqual(await heading.boundingBox(), originalHeading, "dismissing the joke must not move the sale text");
      await shop.click({ trial: true });
      await context.close();
    } finally { await browser.close(); }
  });
}