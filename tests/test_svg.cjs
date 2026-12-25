// Optional dev-only browser test: node tests/test_svg.cjs (Playwright + Chromium).
// No real server, upstream credentials or chat data are needed.
const assert = require("node:assert/strict");

module.exports = async function testSvg(page, inspect = async () => {}) {
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const start = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 235"><title>数据传递路径</title>' +
    '<defs><marker id="tip" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0 0L7 3L0 6Z" fill="#54514a"/></marker></defs>' +
    '<g><rect x="190" y="18" width="220" height="60" rx="8" fill="#f3f1e9" stroke="#54514a"/>' +
    '<text x="300" y="55" text-anchor="middle" font-size="21">AI Flux</text></g>';
  const rest = '<path d="M300 78V150" stroke="#54514a" stroke-width="2" marker-end="url(#tip)"/>' +
    '<rect x="190" y="152" width="220" height="60" rx="8" fill="#345d91"/>' +
    '<text x="300" y="189" text-anchor="middle" font-size="20" fill="#fafafa">模型</text></svg>';
  const fence = "```";
  const open = fence + "svg-render\n";
  const close = "\n" + fence + "\n";
  const chunks = ["节点按顺序出现。\n" + open.slice(0, 6), open.slice(6) + start + rest.slice(0, 13),
    rest.slice(13) + close, "*数据经由", " AI Flux 传递。*\n图后正文\n", open + start + rest + close, fence + "svg\n" + start + rest + close];
  const messages = [{id: 1, role: "user", content: "展示数据路径"}, {id: 2, role: "assistant", content: chunks.join("")}];
  const save = await require("./chat_fixture.cjs")(page, messages, errors);
  await page.evaluate(async () => {
    const {validateSvg} = await import("/static/svg/validate.js");
    const invalid = [
      '<path fill="context-stroke url(https://example.invalid)"/>',
      '<use href="https://example.invalid/icon.svg#id"/>',
      '<g id="loop"><use href="#loop"/></g>',
      '<path id="a"/><use href="#a" onload="alert(1)"/>',
      '<path id="a"/><use href="#a"><script/></use>',
      '<g id="a">' + '<rect/>'.repeat(40) + '</g>' + '<use href="#a"/>'.repeat(40),
      '<g visibility="sometimes"/>', '<g style="display:none!important"/>',
      '<g style="fill:url(https://example.invalid/p)"/>',
      '<g style="stroke:url(#unknown)"/>', '<g style="onload:alert(1)"/>',
      '<g data-test="safe" aria-label="test" onclick="alert(1)"/>',
      '<g marker-end="url(https://example.invalid/a)"/>', '<g marker-start="url(#missing)"/>',
      '<marker id="tip"><g marker-end="url(#tip)"/></marker>',
      '<rect id="wrong"/><g marker-end="url(#wrong)"/>',
      '<script>alert(1)</script>', '<foreignObject/>', '<image href="https://example.invalid"/>',
      '<path onload="alert(1)"/>', '<rect fill="url(https://example.invalid)"/>', '<use href="#a"/>',
      '<circle cx="seventy" r="2" fill="red"/>',
      '<circle cx="seventy" fill="none" onload="alert(1)"/>',
      '<g stroke="black"><circle cx="seventy" fill="none"/></g>',
      '<rect fill="u&#114;l(data:text/html,xxx)"/>', '<g style="background:url(x)"/>',
      '<animate/>', '<style>@import "x"</style>', '<rect xml:base="https://example.invalid"/>',
      '<rect xmlns="http://www.w3.org/1999/xhtml"/>', '<path marker-end="url(#unknown)"/>',
      '<g>', '<g>'.repeat(40) + '</g>'.repeat(40), '<rect/>'.repeat(1600), ' '.repeat(160001),
    ].map(content => '<svg viewBox="0 0 50 50">' + content + '</svg>');
    invalid.push('<!DOCTYPE svg><svg viewBox="0 0 1 1"/>', '<?xml-stylesheet href="x"?><svg viewBox="0 0 1 1"/>');
    for (const source of invalid) {
      let rejected = false;
      try { validateSvg(source); } catch { rejected = true; }
      if (!rejected) throw Error("Unexpectedly accepted " + source.slice(0, 100));
    }
    validateSvg('<svg width="100" height="100"><rect width="60" height="40"/></svg>');
    for (const ending of ["</svg-render>", "</svg-render"]) {
      const repaired = validateSvg('<svg viewBox="0 0 100 50"><text>图例</text>\n' + ending);
      if (repaired.textContent.trim() !== "图例") throw Error("Incorrect SVG end tag normalization");
    }
    const math = '<svg viewBox="0 0 200 50"><text>\\(15^\\circ\\) / \\(a\\times b\\) / \\(\\frac{1}{2}\\)</text></svg>';
    if (validateSvg(math).textContent !== "15° / a× b / \\(\\frac{1}{2}\\)" ||
        !validateSvg(math,{inline:true}).textContent.includes("\\circ")) throw Error("SVG math label normalization");
    const nodes = validateSvg('<svg viewBox="0 0 340 150"><g data-node="focus"><rect x="10" y="4" width="120"/>' +
      '<text>标题</text><text>说明</text></g><g data-node="normal"><rect rx="0" fill="red"/><text font-size="18">测试</text></g>' +
      '<rect width="8" height="9"/></svg>');
    const [a,b,c] = nodes.querySelectorAll("rect");
    const [label,note,custom] = nodes.querySelectorAll("text");
    if (a.getAttribute("height") !== "52" || a.getAttribute("rx") !== "7" ||
        a.getAttribute("stroke") !== "#0d9488" || a.getAttribute("fill-opacity") !== "0.1" ||
        label.getAttribute("x") !== "70" || label.getAttribute("font-size") !== "13" ||
        note.getAttribute("font-size") !== "11" || custom.getAttribute("font-size") !== "18" ||
        b.getAttribute("width") !== "42" || b.getAttribute("height") !== "38" ||
        b.getAttribute("rx") !== "0" || b.hasAttribute("fill-opacity") || c.hasAttribute("rx"))
      throw Error("SVG node defaults or explicit overrides failed");
    const grouped = '<svg viewBox="0 0 340 160"><g data-node="region">' +
      '<rect x="10" y="10" width="140" height="130"/><text>输入</text>' +
      '<g data-node="normal"><rect x="20" y="54" width="120"/><text>数据</text></g></g></svg>';
    for (const inline of [false,true]) {
      const repeated = validateSvg('<svg viewBox="0 0 80 60"><defs><g id="part"><path id="stem" d="M0 0V8"/></g></defs>' +
        '<use href="#part" x="20" y="5" fill="red"/></svg>', {inline});
      if (repeated.querySelector("use,[href]") || repeated.querySelectorAll("[id]").length !== 2 ||
          !repeated.querySelector('g[transform="translate(20 5)"][fill="red"] path'))
        throw Error("Local SVG references should expand without duplicated IDs");
      const dynamic = validateSvg('<svg viewBox="0 0 80 60"><defs><marker id="end">' +
        '<path d="M0 0L8 4L0 8Z" fill="context-stroke"/></marker></defs>' +
        '<g display="inline"><path visibility="hidden" marker-end="url(#end)" d="M0 0L20 0"/></g></svg>', {inline});
      if (!dynamic.querySelector('marker path[fill="context-stroke"]') ||
          !dynamic.querySelector('g[display="inline"] path[visibility="hidden"]'))
        throw Error("SVG marker paint or initial visibility lost");
      const group = validateSvg(grouped,{inline});
      const [title, child] = group.querySelectorAll("text");
      if (title.getAttribute("y") !== "28" || child.getAttribute("y") !== "73" ||
          !group.querySelector("rect[stroke-dasharray]") || child.getAttribute("font-weight") !== "500")
        throw Error("diagram region layout");
    }
    const cleaned = validateSvg('<svg viewBox="0 0 100 50" aria-label="test" focusable="false">' +
      '<g class="label" data-source="model" style="fill: #333; font-size: 12px">' +
      '<text x="1" y="12">A & B &amp; C</text></g></svg>');
    if (cleaned.querySelector("[style],[class],[data-source]") || cleaned.hasAttribute("aria-label") ||
        cleaned.querySelector("g").getAttribute("fill") !== "#333" || cleaned.textContent !== "A & B & C")
      throw Error("SVG presentation normalization failed");
    const diagram = validateSvg('<svg role="img" viewBox="0 0 100 50"><title>示意图</title>' +
      '<defs><marker id="arrow" orient="auto-start-reverse"><path d="M0 0L5 5L0 10Z"/></marker></defs>' +
      '<g marker-start="url(#arrow)" marker-end="url(#arrow)"><path d="M10 20H90"/></g></svg>');
    if (diagram.querySelector("g").getAttribute("marker-end") !== "url(#arrow)" ||
        diagram.hasAttribute("role")) throw Error("SVG group marker or root metadata regression");
    const {imageUrl} = await import("/static/svg/theme.js");
    const seasons = validateSvg('<svg viewBox="0 0 340 270"><title>季节</title>' +
      '<rect width="340" height="270" fill="#ffffff"/><circle cx=" seventy" cy="112" r="1" fill="none"/>' +
      '<circle cx="70" cy="112" r="29"/><rect width="70" height="30" fill="white"/></svg>');
    const rendered = decodeURIComponent(imageUrl(seasons,false));
    if (rendered.includes("seventy") || rendered.includes("#ffffff") ||
        !rendered.includes('cx="70"') || !rendered.includes('width="70"')) throw Error("Incorrect paper removal");
  });
  await page.fill("#message-input", messages[0].content);
  await page.press("#message-input", "Enter");
  await page.waitForFunction(() => requests.length === 1);
  const send = async text => page.evaluate(value => pushText(value), text);
  await send(chunks[0]);
  await send(chunks[1]);
  await page.waitForSelector(".svg-card.drawing img");
  const pulse = page.locator(".svg-card .component-status.is-busy");
  await pulse.waitFor();
  assert.deepEqual(await pulse.evaluate(el=>[el.offsetWidth,el.offsetHeight,getComputedStyle(el).position]),[8,8,"absolute"]);
  assert.equal(await pulse.locator("span").evaluate(el=>getComputedStyle(el).clipPath),"inset(50%)");
  await inspect("preview");
  await page.evaluate(() => {
    window.preview = document.querySelector(".svg-stage img");
    window.before = preview.src;
    window.changes = 0;
    new MutationObserver(records => changes += records.length).observe(preview, {attributeFilter: ["src"]});
    stop(false);
  });
  assert.ok(await page.evaluate(() => before.startsWith("data:image/svg+xml;charset=utf-8,") &&
    preview.decoding === "async" && preview.style.aspectRatio.includes("600 / 235") &&
    decodeURIComponent(before).includes("AI Flux")));
  await page.waitForFunction(() => requests.length === 2);
  const calls = await page.evaluate(() => requests);
  assert.deepEqual(calls[1], {session_id: "s", request_id: calls[0].request_id, resume_from: 2});
  assert.ok(await page.evaluate(() => preview.isConnected));
  await send(chunks[2]);
  await page.waitForSelector(".svg-card:not(.drawing) img");
  assert.equal(await page.locator(".svg-card .component-status.is-busy").count(),0);
  assert.ok(await page.evaluate(() => preview.isConnected && preview.src !== before && changes === 1));
  for (const chunk of chunks.slice(3)) await send(chunk);
  await page.waitForFunction(() => document.querySelectorAll(".svg-stage img").length === 2);
  save();
  await page.evaluate(() => stop(true));
  await page.waitForSelector(".message-assistant:not(.is-streaming)");
  assert.ok(await page.evaluate(() => preview.isConnected && changes === 1));
  assert.equal((await page.locator(".message-content pre code").textContent()).trim(), start + rest);
  const card = page.locator(".svg-card").first();
  const checkWidth = async () => assert.ok(await page.locator(".svg-card").evaluateAll(cards =>
    cards.every(el => el.offsetWidth === el.parentElement.clientWidth &&
      el.getBoundingClientRect().left === el.parentElement.getBoundingClientRect().left)));
  await page.setViewportSize({width: 1920, height: 1080});
  await checkWidth();
  assert.equal(await card.locator("figcaption").innerText(), "数据经由 AI Flux 传递。");
  assert.ok((await page.locator(".message-assistant .message-content").innerText()).includes("图后正文"));
  await page.mouse.move(0, 0);
  await card.hover();
  assert.equal(await card.locator("button,.svg-tools,[download]").count(),0);
  await inspect("final");
  await page.emulateMedia({colorScheme: "dark"});
  assert.ok(await card.evaluate(el=>{
    const style = getComputedStyle(el);
    return style.backgroundColor === "rgba(0, 0, 0, 0)" && style.borderTopWidth === "0px" &&
      style.paddingLeft === "0px" && !decodeURIComponent(el.querySelector("img").src).includes("#f7f5eb");
  }));
  assert.ok(await page.evaluate(() => {
    const xml = decodeURIComponent(preview.src.split(",")[1]);
    const svg = new DOMParser().parseFromString(xml, "application/xml");
    return svg.querySelectorAll("rect").length === 2 && xml.includes("#345d91");
  }));
  await page.setViewportSize({width: 390, height: 820});
  await checkWidth();
  assert.equal(await card.locator("button,.svg-tools,[download]").count(),0);
  assert.ok(await card.evaluate(c => c.getBoundingClientRect().right <= innerWidth));
  await inspect("dark");
  const stage = card.locator(".svg-stage");
  await stage.press("Enter");
  const zoom = page.locator(".diagram-viewer[open]");
  await zoom.waitFor();
  assert.ok(await zoom.evaluate(el => el.clientWidth <= innerWidth &&
    el.querySelector("img").clientWidth > el.querySelector("div").clientWidth));
  await page.keyboard.press("Escape");
  await zoom.waitFor({state:"detached"});
  await stage.click();
  await zoom.locator("button").click();
  await zoom.waitFor({state:"detached"});
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll(".svg-stage img").length === 2);
  // Tall diagrams should scroll with the conversation at a legible scale.
  await page.evaluate(async () => {
    const {createDiagram} = await import("/static/svg/render.js");
    window.tall = createDiagram(()=>{});
    document.querySelector(".message-assistant .message-content").append(tall.element);
    tall.update({phase:"drawing",source:'<svg viewBox="0 0 340 720"><path d="M170 20V690" stroke="#123"/>'});
  });
  const portrait = page.locator(".svg-stage.portrait img");
  await portrait.waitFor();
  for (const viewport of [{width:390,height:820},{width:1280,height:720}]) {
    await page.setViewportSize(viewport);
    assert.ok(await portrait.evaluate(img => img.clientWidth <= img.closest("figure").clientWidth &&
      img.clientHeight >= 680 && Math.abs(img.clientHeight - img.clientWidth * 720/340) < 2));
  }
  await page.evaluate(({start,rest})=>tall.update({phase:"final",source:start+rest}),{start,rest});
  await page.waitForFunction(()=>tall.element.querySelector('[role="button"]'));
  assert.equal(await portrait.count(),0);
  await page.evaluate(()=>{ tall.destroy(); tall.element.remove(); });
  await page.evaluate(async ({start, rest, open, close}) => {
    const {createDiagram} = await import("/static/svg/render.js");
    const {splitMarkdown} = await import("/static/svg/protocol.js");
    const note = "图注：灰色路径表示请求方向，青色路径表示流式响应方向。";
    for (const suffix of ["\n",close]) {
      const recovered = open + start + "\n</svg-render>" + suffix + "*图注*\n后续正文\n" + open + start + rest + close;
      for (const streaming of [true,false]) {
        const [first,body,last] = splitMarkdown(recovered, streaming);
        if (first.phase !== "final" || first.caption !== "图注" || body.source.trim() !== "后续正文" ||
            last.kind !== "svg" || last.phase !== "final") throw Error("Lost content after SVG");
      }
    }
    const saved = open + start + "</svg>" + close + "\n*" + note + "*\n\n工作过程如下：";
    for (const text of [saved, saved.replaceAll("\n", "\r\n")]) {
      const parts = splitMarkdown(text, false);
      if (parts[0].caption !== note || parts[1].source.trim() !== "工作过程如下：") throw Error("Separated caption");
    }
    const sample = open + start + "</svg>" + close + "\n*按原图结构与配色重绘，透明画布，可直接保存为 `.svg` 文件。*";
    const example = createDiagram(() => {});
    for (const streaming of [true, false]) {
      example.update(splitMarkdown(sample, streaming)[0]);
      const caption = example.element.querySelector("figcaption");
      if (caption.querySelector("code")?.textContent !== ".svg" ||
          caption.textContent !== "按原图结构与配色重绘，透明画布，可直接保存为 .svg 文件。") throw Error("Inline caption");
    }
    example.destroy();
    for (const tail of ["**加粗**", "* 列表", "\n\n*正文*", "*未结束"]) {
      const parts = splitMarkdown(open + start + "</svg>" + close + tail, false);
      if (parts[0].caption || parts[1].source !== tail) throw Error("Caption consumed prose");
    }
    const figure = createDiagram(() => {});
    figure.update({source: start, phase: "drawing"});
    await new Promise(resolve => setTimeout(resolve, 350));
    if (!figure.element.querySelector("img")) throw Error("No preview");
    figure.update({source: start + '<script>bad</script></svg>', phase: "final"});
    if (figure.element.querySelector(".is-busy") || figure.element.hasAttribute("aria-busy")) throw Error("Loading after error");
    if (!figure.element.classList.contains("failed") || figure.element.querySelector("pre,img,script")) throw Error("Unsafe fallback");
    figure.update(splitMarkdown(open + start, false)[0]);
    if (!figure.element.textContent.includes("未闭合")) throw Error("Missing fallback");
    figure.destroy();
    const complete = start + rest;
    const next = createDiagram(() => {});
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    next.update({source: start.slice(0, start.indexOf(">") + 1), phase: "drawing"});
    await delay(200);
    if (next.element.querySelector(".svg-stage").style.aspectRatio !== "600 / 235") throw Error("No reserved canvas");
    if (next.element.querySelector(".svg-stage").clientHeight) throw Error("Empty canvas occupied the page");
    next.update({source: complete, phase: "drawing"});
    await delay(300);
    const img = next.element.querySelector("img");
    if (!img) throw Error("Missing complete preview");
    next.update({source: complete + "\n", phase: "final"});
    if (next.element.classList.contains("drawing") || img !== next.element.querySelector("img")) throw Error("Duplicate final");
    next.destroy();
    const late = createDiagram(() => {});
    late.update({source: complete, phase: "final"});
    late.destroy();
    await delay(150);
    if (late.element.querySelector("img")) throw Error("Late frame after destroy");
    const mixed = (open + start + "</svg>" + close).replaceAll("\n", "\r\n");
    if (splitMarkdown(mixed, false)[0].phase !== "final") throw Error("CRLF");
  }, {start, rest, open, close});
  await page.evaluate(() => { window.oldImages = [...document.querySelectorAll(".svg-stage img")]; });
  await page.locator("#reset-button").evaluate(b => b.click());
  await page.waitForFunction(() => oldImages.every(img => !img.isConnected && !img.hasAttribute("src")));
  await page.emulateMedia({colorScheme: "light"});
  assert.ok(await page.evaluate(() => oldImages.every(img => !img.hasAttribute("src"))));
  assert.deepEqual(errors, []);
};

if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
