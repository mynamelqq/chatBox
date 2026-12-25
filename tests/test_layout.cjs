// Static HTML only. Uses synthetic data and the local SSE fixture.
const assert = require("node:assert/strict");

module.exports = async function testLayout(page) {
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const fence = "~~~html-render\n";
  const chunks = [
    "本周计划\n" + fence + '<div data-ui="grid"><div data-ui="card">阅读<progress value="3" max="5"></progress></div><div data-ui="card"><progress value="',
    '2" max="4"></progress>运动</div></div>\n~~~\n\n',
    "每日记录\n" + fence + '<section data-ui="column">' +
      '<div data-ui="row"><strong>今日记录</strong><span data-ui="badge">完成</span></div>'.repeat(50) +
      '</section>\n~~~\n',
  ];
  const messages = [{id:1,role:"user",content:"展示本周计划"},
    {id:2,role:"assistant",content:chunks.join("")}];
  const save = await require("./chat_fixture.cjs")(page,messages,errors);
  await page.fill("#message-input", messages[0].content);
  await page.press("#message-input", "Enter");
  await page.waitForFunction(()=>window.pushText);
  const send = chunk => page.evaluate(text=>pushText(text),chunk);
  const progress = page.locator(".layout-card progress");
  await send(chunks[0]);
  await progress.first().waitFor();
  await page.locator(".render-html .component-status.is-busy").waitFor();
  assert.equal(await progress.count(),1);
  const first = await progress.first().elementHandle();
  await send(chunks[1]);
  await progress.nth(1).waitFor();
  await send(chunks[2]);
  save();
  await page.evaluate(()=>stop(true));
  await page.waitForSelector(".message-assistant:not(.is-streaming)");
  assert.equal(await page.locator(".render-html .component-status.is-busy").count(),0);
  assert.ok(await first.evaluate(el=>el.isConnected));
  async function check(columns) {
    await page.locator(".layout-card section").waitFor();
    assert.equal(page.frames().length,1);
    assert.deepEqual(await progress.evaluateAll(nodes=>nodes.map(n=>n.value)),[3,2]);
    assert.equal(await page.locator(".layout-card [data-ui=grid]").evaluate(el=>
      getComputedStyle(el).gridTemplateColumns.split(" ").length),columns);
    const cards = page.locator(".layout-card");
    assert.equal(await cards.count(),2);
    assert.ok(await cards.evaluateAll(nodes=>nodes.every(el=>el.tagName==="DIV" &&
      el.offsetLeft===el.parentElement.offsetLeft && el.offsetWidth===el.parentElement.clientWidth &&
      el.scrollHeight===el.clientHeight &&
      el.scrollWidth===el.clientWidth && !el.shadowRoot.querySelector("pre,iframe,script"))));
    assert.ok(await cards.last().evaluate(el=>el.clientHeight>innerHeight));
    assert.deepEqual(errors,[]);
  }
  await check(2);
  await page.locator(".layout-card").first().evaluate(host => {
    const wrapper = document.createElement("div");
    wrapper.style.containerType = "inline-size";
    host.shadowRoot.append(wrapper);
    for (const nested of [false, true]) {
      const list = document.createElement("dl");
      list.innerHTML = "<dt>差额</dt><dd>960 − 1,584 = −624 元</dd>";
      const facts = nested ? document.createElement("div") : list;
      if (nested) facts.append(list);
      facts.dataset.ui = "facts";
      wrapper.replaceChildren(facts);
      const value = list.querySelector("dd");
      wrapper.style.width = "500px";
      if (value.offsetWidth < 300 || value.offsetTop !== list.firstChild.offsetTop)
        throw Error("facts should use the full row");
      wrapper.style.width = "260px";
      if (value.offsetTop <= list.firstChild.offsetTop || value.offsetWidth !== 260)
        throw Error("narrow facts should stack");
    }
    wrapper.remove();
  });
  await page.setViewportSize({width:390,height:820});
  await page.reload();
  await check(1);
  // Calendar axes are data, not cards that should stack on a narrow screen.
  await page.evaluate(async () => {
    const {layout} = await import("/static/html/validate.js");
    const {inlineStyle} = await import("/static/html/styles.js");
    const source = '<style>.matrix{display:grid;grid-template-columns:24px repeat(12,minmax(0,1fr));gap:4px}' +
      '.week{display:grid;grid-template-rows:18px repeat(7,20px);gap:4px}</style>' +
      '<div class="matrix"><span>日</span>' +
      '<div class="week">'.concat('<b>W</b>', '<span></span>'.repeat(7), '</div>').repeat(12) + '</div>';
    const host = document.createElement("div");
    host.style.cssText = "container-type:inline-size;position:fixed;top:0;left:0";
    const root = host.attachShadow({mode:"open"});
    document.body.append(host);
    for (const partial of [true,false]) {
      const {sheet,nodes} = layout(partial ? source.slice(0,-6) : source,partial);
      root.adoptedStyleSheets = [sheet];
      root.replaceChildren(...nodes);
      for (const width of [720,362,292]) {
        host.style.width = width+"px";
        const cells = [...root.querySelectorAll(".week span")];
        if (cells.length !== 84 || new Set(cells.map(c=>c.offsetLeft)).size !== 12 ||
            new Set(cells.map(c=>c.offsetTop)).size !== 7 || cells[0].offsetHeight !== 20 ||
            host.scrollWidth > width) throw Error("calendar layout");
      }
    }
    host.remove();
    for (const axis of ["columns","rows"]) {
      const prop = "grid-template-"+axis;
      if (inlineStyle(prop+":24px repeat(32,1fr 1fr)") ||
          !inlineStyle(prop+":repeat(32,1fr 1fr)")) throw Error("grid track limit");
    }
  });
};

if (require.main === module) {
  (async()=>{
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error=>{console.error(error);process.exitCode=1;});
}
