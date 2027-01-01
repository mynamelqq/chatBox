const path = require("node:path");

module.exports = async function mockChat(page, messages, errors) {
  let saved = false;
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (url.origin !== "http://localhost") {
      errors.push(url.origin);
      return route.abort();
    }
    if (p === "/" || p.startsWith("/static/")) return route.fulfill({
      path: path.join(__dirname, "../web", p === "/" ? "index.html" : p.slice(8)),
    });
    if (p === "/api/sessions" && route.request().method() === "POST")
      return route.fulfill({json:{id:"s",title:"图解测试"}});
    const data = {
      "/api/sessions": [{id: "s", title: "图解测试"}],
      "/api/sessions/s/messages": saved ? messages : [],
      "/api/sessions/s/draft": {content: "", images: []},
      "/api/settings": {provider_format: "openai", model: "test", thinking_level: "medium"},
      "/api/profiles": [],
    };
    return route.fulfill({json: data[p] || {}});
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {value: {writeText(text) { window.copied = text; }}});
    const original = window.fetch;
    window.requests = [];
    window.fetch = async (url, options) => {
      if (url !== "/api/chat") return original(url, options);
      requests.push(JSON.parse(options.body));
      return new Response(new ReadableStream({start(controller) {
        window.pushFrame = data => controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(data) + "\n\n"));
        window.pushText = text => window.pushFrame({ text });
        window.stop = done => {
          if (done) controller.enqueue(new TextEncoder().encode("event: done\ndata: {}\n\n"));
          controller.close();
        };
      }}));
    };
  });
  await page.goto("http://localhost/");
  await page.waitForSelector(".session-open", {state: "attached"});
  return () => { saved = true; };
};

// Reload now starts at home. Open the saved session even with a collapsed mobile sidebar.
module.exports.reopen = async function(page) {
  await page.reload();
  await page.locator(".session-open").first().evaluate(button=>button.click());
  await page.waitForSelector(".message-assistant");
};

// Let Chrome commit the new hit-test region of any cross-origin iframe before a pointer click.
module.exports.scrollToTop = async function(page) {
  await page.locator(".conversation").evaluate(async el => {
    el.dispatchEvent(new WheelEvent("wheel",{deltaY:-100}));
    el.scrollTop = 0;
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
  });
};
