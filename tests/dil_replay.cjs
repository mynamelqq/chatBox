// Read JSONL from dil_live.py. No model, database or external page access on replay.
const { chromium } = require("playwright");
const mockChat = require("./chat_fixture.cjs");
const readline = require("node:readline");

async function replay(browser, sample) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const text = sample.chunks.map(c => c[1]).join("");
  try {
    const save = await mockChat(page, [
      { id: 1, role: "user", content: sample.prompt },
      { id: 2, role: "assistant", content: text },
    ], errors);
    await page.fill("#message-input", sample.prompt);
    await page.click("#send-button");
    await page.waitForFunction(() => typeof pushText === "function");
    const trace = await page.evaluate(async chunks => {
      const trace = { frames: 0, failures: [], flashes: 0 };
      document.addEventListener("render-failure", e => trace.failures.push(e.detail));
      const start = performance.now();
      let next = 0, index = 0, visible = false;
      const speed = Math.max(1, (chunks.at(-1)[0] - chunks[0][0]) / 2800);
      while (index < chunks.length) {
        const now = performance.now() - start;
        while (index < chunks.length && now >= next) {
          const part = chunks[index++][1];
          visible ||= !!part.trim();
          pushText(part);
          if (index < chunks.length) next = (chunks[index][0] - chunks[0][0]) / speed;
        }
        await new Promise(requestAnimationFrame);
        trace.frames++;
        if (!visible) trace.waiting = !!document.querySelector(".message-thinking");
        if (document.querySelector(".message-assistant .message-content")?.innerText.match(/\{@body|<svg\s|<slider\s/)) trace.flashes++;
        const hosts = [...document.querySelectorAll(".message-assistant .dil-card-host")];
        for (const host of hosts) {
          const root = host.shadowRoot;
          if (root.querySelector(".dil-mount")?.childElementCount) trace.firstFrame ??= trace.frames;
          if (window.probe) continue;
          const control = root.querySelector("input[type=range],input[type=checkbox],.dil-segmented-btn[aria-pressed=false],.dil-tab-btn[aria-selected=false]");
          if (!control || control.disabled) continue;
          if (control.type === "range") {
            control.value = Number(control.max) === +control.value ? control.min : control.max;
            control.dispatchEvent(new Event("input", { bubbles: true }));
          } else control.click();
          window.probe = control;
          window.readProbe = () => control.type === "range" ? control.value : control.type === "checkbox" ?
            control.checked : control.getAttribute("aria-pressed") ?? control.getAttribute("aria-selected");
          trace.action = [index, control.type, readProbe()];
        }
      }
      return trace;
    }, sample.chunks);
    save();
    await page.evaluate(() => stop(true));
    await page.waitForSelector(".message-assistant:not(.is-streaming)");
    await page.waitForTimeout(350);
    const inspect = () => page.evaluate(() => {
      const roots = [...document.querySelectorAll(".message-assistant .dil-card-host")].map(h => h.shadowRoot);
      const all = selector => roots.flatMap(r => Array.from(r.querySelectorAll(selector)));
      const figures = all(".dil-svg-viewport > svg").map(svg => {
        const sr = svg.getBoundingClientRect();
        const labels = [...svg.querySelectorAll("text")].filter(t => !t.closest("defs,marker") && t.getBoundingClientRect().width);
        const clipped = [], overlaps = [];
        labels.forEach((t, i) => {
          const a = t.getBoundingClientRect();
          if (a.left < sr.left-1 || a.top < sr.top-1 || a.right > sr.right+1 || a.bottom > sr.bottom+1) clipped.push(t.textContent);
          for (const u of labels.slice(i+1)) {
            const b = u.getBoundingClientRect();
            if (Math.min(a.right,b.right)-Math.max(a.left,b.left)>2 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>3)
              overlaps.push([t.textContent,u.textContent]);
          }
        });
        const lines = [...svg.querySelectorAll("line")].filter(n => n.getAttribute("y1") === n.getAttribute("y2"));
        const crossed = labels.filter(t => {
          const a = t.getBoundingClientRect();
          return lines.some(n => {
            const b = n.getBoundingClientRect();
            return b.top > a.top+1 && b.top < a.bottom-1 && Math.min(a.right,b.right)-Math.max(a.left,b.left)>2;
          });
        }).map(t => t.textContent);
        // Sample actual curves and elbows in screen coordinates. A path's
        // bounding box alone would flag labels in the empty space inside a bend.
        const boxes = labels.map(t => ({text:t.textContent, box:t.getBoundingClientRect()}));
        const throughText = new Set();
        const edges = svg.querySelectorAll("line[marker-end],path[marker-end],polyline[marker-end]");
        for (const edge of Array.from(edges).slice(0,120)) {
          if (edge.closest("defs,marker") || !edge.getClientRects().length) continue;
          const matrix = edge.getScreenCTM(), length = edge.getTotalLength();
          if (!matrix || !length) continue;
          const steps = Math.min(180,Math.ceil(length*Math.hypot(matrix.a,matrix.b)/2));
          for (let i=0; i<=steps; i++) {
            const p = edge.getPointAtLength(i*length/steps).matrixTransform(matrix);
            for (const {text,box:b} of boxes) {
              if (p.x>b.left+2 && p.x<b.right-2 && p.y>b.top+2 && p.y<b.bottom-2) throughText.add(text);
            }
          }
        }
        return { labels: labels.length, clipped, overlaps, crossed, throughText:[...throughText],
          warning:svg.dataset.layoutWarning, width: Math.round(sr.width),
          shifted: labels.filter(el => el.dataset.dilMoved).map(el=>[el.textContent,el.style.translate]) };
      });
      return {
        hosts: roots.length, figures, charts: all(".dil-chart").map(el => el.__chart?.getOption().series.map(s => s.type)),
        controls: all("input,select,.dil-button,.dil-segmented-btn,.dil-tab-btn").length,
        emptyCheckboxes: all(".dil-checkbox-label").filter(n=>!n.textContent.trim()).length,
        captions: all(".dil-svg-caption:not([hidden]),.dil-svg-notes:not([hidden])").map(el=>el.textContent),
        chartValues: all(".dil-chart").map(el=>el.__chart?.getOption().series.map(s=>s.data?.slice(0,5))),
        inline: all(".dil-md code").map(n=>n.textContent).slice(0,4),
        markup: all(".dil-callout pre").length,
        diagnostics: all(".dil-diagnostic:not([hidden])").map(n => n.textContent),
        literal: all(".dil-md").flatMap(n => n.textContent.match(/<\/?[A-Za-z][^>]*>/g) || []).slice(0,12),
        preserved: window.probe ? [probe.isConnected,readProbe()] : null,
        overflow: document.documentElement.scrollWidth > innerWidth,
        metrics: window.__dilMetrics?.()?.componentFailures,
      };
    });
    const desktop = await inspect();
    await page.setViewportSize({width:390,height:844});
    await page.waitForTimeout(250);
    const mobile = await inspect();
    if (sample.case === "tabs" && desktop.controls >= 10 && await page.locator(".dil-segmented-btn").count() >= 2) {
      const buttons = page.locator(".dil-segmented-btn");
      await buttons.first().click();
      const checkbox = page.locator(".dil-checkbox input").first();
      await checkbox.check();
      const progress = await page.locator(".dil-metric").first().innerText();
      await buttons.nth(1).click();
      const other = await checkbox.isChecked();
      await buttons.first().click();
      const restored = await checkbox.isChecked();
      await page.locator(".dil-button").first().click();
      desktop.tabCheck = {progress, other, restored, reset: !await checkbox.isChecked()};
    }
    console.log(JSON.stringify({case:sample.case,trace,desktop,mobile,errors}));
    if (errors.length || trace.waiting === false || trace.failures.length || trace.flashes || [desktop,mobile].some(result =>
      result.diagnostics.length || result.emptyCheckboxes || result.overflow || result.literal.length ||
      result.figures.some(f => f.clipped.length || f.overlaps.length || f.crossed.length || f.throughText.length) ||
      (trace.action && (!result.preserved?.[0] || result.preserved[1] !== trace.action[2])))) process.exitCode = 1;
    if (process.env.DIL_CAPTURE) {
      for (const host of await page.locator(".dil-card-host").all()) {
        if (await host.isVisible()) console.log("IMAGE " + (await host.screenshot({type:"jpeg",quality:82})).toString("base64"));
      }
    }
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({channel: process.env.DIL_BROWSER || undefined});
  try {
    for await (const line of readline.createInterface({input: process.stdin})) {
      if (!line.trim()) continue;
      const sample = JSON.parse(line);
      if (!sample.done) throw Error("Incomplete stream: " + sample.case);
      await replay(browser, sample);
    }
  } finally { await browser.close(); }
})().catch(err => {console.error(err); process.exitCode = 1;});
