(function () {
  "use strict";

  const hero = document.querySelector("[data-ghost-hero]");
  if (!hero) return;
  const image = hero.querySelector(".slider_bg_box img");
  const trigger = hero.querySelector(".ghost-joke-trigger");
  const bubble = hero.querySelector(".ghost-joke");
  const text = bubble.querySelector(".ghost-joke-text");
  const shape = bubble.querySelector("svg");
  const outline = shape.querySelector("path");
  let requestId = 0;
  let dismissTimer;

  if (typeof window.getGhostJoke === "undefined") {
    const jokes = [
      "Why did the ghost go shopping? To lift its spirits!",
      "Where do ghosts buy their clothes? At the boo-tique!",
      "Why are ghosts bad at telling lies? You can see right through them!"
    ];
    let nextJoke = 0;
    window.getGhostJoke = function () {
      const joke = jokes[nextJoke];
      nextJoke = (nextJoke + 1) % jokes.length;
      return joke;
    };
  }

  function dismiss() {
    clearTimeout(dismissTimer);
    requestId += 1;
    bubble.hidden = true;
    text.textContent = "";
    trigger.setAttribute("aria-expanded", "false");
  }

  function positionTrigger() {
    if (!image.naturalWidth || !image.naturalHeight) return;
    const bounds = image.getBoundingClientRect();
    const heroBounds = hero.getBoundingClientRect();
    const imageLeft = bounds.left - heroBounds.left;
    const imageTop = bounds.top - heroBounds.top;
    const imageStyle = getComputedStyle(image);
    const scale = (imageStyle.objectFit === "contain" ? Math.min : Math.max)(bounds.width / image.naturalWidth, bounds.height / image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    const position = imageStyle.objectPosition.split(" ").map(value => parseFloat(value) / 100);
    const offsetLeft = (bounds.width - width) * position[0];
    const offsetTop = (bounds.height - height) * position[1];
    const left = Math.max(0, offsetLeft + width * 0.64);
    const top = Math.max(0, offsetTop + height * 0.22);
    const right = Math.min(bounds.width, offsetLeft + width * 0.89);
    const bottom = Math.min(bounds.height, offsetTop + height * 0.6);
    trigger.hidden = right <= left || bottom <= top;
    Object.assign(trigger.style, {
      left: imageLeft + left + "px", top: imageTop + top + "px", width: Math.max(0, right - left) + "px", height: Math.max(0, bottom - top) + "px"
    });
    if (bubble.hidden) return;
    const faceLeft = imageLeft + offsetLeft + width * 0.64;
    const bubbleWidth = Math.min(480, Math.max(0, faceLeft - 24));
    bubble.style.width = bubbleWidth + "px";
    bubble.style.left = faceLeft - bubbleWidth - 8 + "px";
    const bodyHeight = text.getBoundingClientRect().height;
    const bubbleHeight = bubble.getBoundingClientRect().height;
    shape.setAttribute("viewBox", "0 0 340 " + bubbleHeight);
    outline.setAttribute("d", `M20 3 H287 Q304 3 304 20 V${bodyHeight - 34} L337 ${bubbleHeight - 3} L265 ${bodyHeight} H20 Q3 ${bodyHeight} 3 ${bodyHeight - 17} V20 Q3 3 20 3 Z`);
    bubble.style.top = imageTop + Math.max(8, Math.min(bounds.height - bubble.offsetHeight - 8,
      offsetTop + height * 0.43 - (bubbleHeight - 3))) + "px";
  }

  window.tellJoke = function (joke) {
    dismiss();
    if (typeof joke !== "string" || !joke.trim()) return;
    text.textContent = joke.trim();
    bubble.hidden = false;
    positionTrigger();
    trigger.setAttribute("aria-expanded", "true");
    const readingTime = Math.max(8000, joke.trim().split(/\s+/).length * 350 + 2000);
    dismissTimer = setTimeout(dismiss, readingTime);
  };

  trigger.addEventListener("click", async function () {
    dismiss();
    if (typeof window.getGhostJoke !== "function") return;
    const currentRequest = requestId;
    try {
      const joke = await window.getGhostJoke();
      if (currentRequest !== requestId) return;
      window.tellJoke(joke);
    } catch (error) {
      if (currentRequest === requestId) dismiss();
    }
  });

  document.addEventListener("click", function (event) {
    if (!trigger.contains(event.target) && !bubble.contains(event.target)) dismiss();
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") dismiss();
  });
  image.addEventListener("load", positionTrigger);
  image.addEventListener("error", dismiss);
  new ResizeObserver(positionTrigger).observe(hero);
  positionTrigger();
})();