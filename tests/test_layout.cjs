// HTML fragments. Uses synthetic data and the local SSE fixture.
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
    // An entering shell is temporarily the card's offset parent.
    await page.waitForFunction(()=>!document.querySelector(".render-html.stream-component-enter"));
    assert.ok(await cards.evaluateAll(nodes=>nodes.every(el=>el.tagName==="DIV" &&
      el.offsetLeft===el.parentElement.offsetLeft && el.offsetWidth===el.parentElement.clientWidth &&
      el.scrollHeight===el.clientHeight &&
      el.scrollWidth===el.clientWidth && !el.shadowRoot.querySelector("pre,iframe,script"))));
    assert.ok(await cards.last().evaluate(el=>el.clientHeight>innerHeight));
    assert.deepEqual(errors,[]);
  }
  await check(2);
  await page.evaluate(async () => {
    const {createLayout} = await import("/static/html/render.js");
    const card = createLayout(()=>{});
    document.body.append(card.element);
    window.motionFixture = card;
    window.motionSource = '<style>@keyframes lift{from{opacity:.3;transform:translateY(-6px);filter:blur(3px);' +
      'height:400px;position:fixed;background-image:url(https://invalid.test/bad)}to{opacity:1;transform:translateY(0)}}' +
      '@keyframes glow{50%{color:red}}.demo{animation:lift 1s ease-in-out infinite alternate, glow 2s linear infinite}' +
      '.demo{position:relative;overflow:hidden}.demo::after{content:"";position:absolute;inset:0;animation:shine 2s infinite}' +
      '@keyframes shine{50%{opacity:.3}}</style><div class="demo">预览</div>' +
      '<div data-control="pause"></div><div data-control="resume"></div><div data-control="replay"></div>';
    card.update({phase:"drawing", source:window.motionSource});
  });
  const motion = page.locator(".layout-card .demo");
  await motion.waitFor();
  const names = () => motion.evaluate(el=>el.getAnimations({subtree:true}).map(a=>a.animationName));
  assert.deepEqual(await names(),["lift","glow","shine"]);
  assert.equal(await motion.evaluate(el=>getComputedStyle(el,"::after").position),"absolute");
  await page.evaluate(()=>window.motionFixture.update({phase:"final",source:window.motionSource}));
  await page.waitForFunction(()=>window.motionFixture.element.shadowRoot.querySelector(".demo")?.getAnimations({subtree:true}).length===3);
  const frame = await motion.evaluate(el=>el.getAnimations()[0].effect.getKeyframes()[0]);
  assert.equal(frame.transform,"translateY(-6px)");
  assert.equal(frame.filter,"blur(3px)");
  for (const key of ["height","position","backgroundImage"]) assert.ok(!(key in frame));
  const states = () => motion.evaluate(el=>el.getAnimations({subtree:true}).map(a=>a.playState));
  await page.getByRole("button",{name:"暂停",exact:true}).click();
  assert.deepEqual(await states(),["paused","paused","paused"]);
  await page.getByRole("button",{name:"继续",exact:true}).click();
  assert.deepEqual(await states(),["running","running","running"]);
  await motion.evaluate(el=>window.oldEffect=el.getAnimations()[0]);
  await page.getByRole("button",{name:"重新播放",exact:true}).click();
  assert.ok(await motion.evaluate(el=>el.getAnimations()[0] !== window.oldEffect));
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.deepEqual(await names(),[]);
  assert.equal(await page.locator("[data-control=replay]").isVisible(),false);
  await page.emulateMedia({reducedMotion:"no-preference"});
  assert.deepEqual(await names(),["lift","glow","shine"]);
  await page.evaluate(()=>window.motionFixture.update({phase:"final",source:
    '<style>@keyframes appear{from{opacity:0}}.once{animation:appear 2s}</style>' +
    '<div data-motion="group"><div data-ui="tabs"><section><h3>甲</h3>甲内容</section>' +
    '<section><h3>乙</h3><span class="once">乙内容</span></section></div>' +
    '<div data-control="replay">再看</div></div>' +
    '<div data-motion="group"><span class="other" style="animation:appear 8s infinite">其他</span></div>'}));
  await page.getByRole("tab",{name:"乙"}).click();
  await page.locator(".other").evaluate(el=>window.otherEffect=el.getAnimations()[0]);
  const once = page.locator(".once");
  await once.evaluate(el=>el.getAnimations()[0].finish());
  await page.waitForFunction(()=>!window.motionFixture.element.shadowRoot.querySelector(".once").getAnimations().length);
  await page.getByRole("button",{name:"再看"}).click();
  assert.equal(await once.evaluate(el=>el.getAnimations()[0]?.playState),"running");
  assert.equal(await page.getByRole("tab",{name:"乙"}).getAttribute("aria-selected"),"true");
  assert.ok(await page.locator(".other").evaluate(el=>el.getAnimations()[0]===window.otherEffect));
  await page.evaluate(()=>{
    window.motionFixture.destroy();
    window.motionFixture.element.remove();
    delete window.motionFixture;
    delete window.motionSource;
  });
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
  await require("./chat_fixture.cjs").reopen(page);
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
  // Interactive html-render: custom buttons, play/pause/replay, state, dynamic DOM,
  // streaming preview, security isolation, loop guard, exception handling, and lifecycle cleanup.
  await page.evaluate(async () => {
    const {createLayout} = await import("/static/html/render.js");
    const card = createLayout(() => {});
    document.body.append(card.element);
    window.interactiveFixture = card;
    window.pwned = undefined;
    const htmlPart =
      '<style>' +
      '@keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}' +
      '@keyframes blink{to{visibility:hidden}}' +
      '.box{--level:30%;display:flex;flex-direction:column;gap:8px}' +
      '.orb{width:24px;height:24px;animation:spin 2s linear infinite;filter:brightness(1.05)}' +
      '.caret{display:inline-block;width:2px;height:14px;background:#2563eb;animation:blink 1s steps(2,start) infinite}' +
      '.shimmer{background-image:linear-gradient(90deg,#999,#111,#999);background-size:200% 100%;background-clip:text;-webkit-background-clip:text;color:transparent}' +
      '.orb[data-paused="true"]{animation-play-state:paused}' +
      '.btn:hover{background:#eef}' +
      '</style>' +
      '<div class="box">' +
      '<div class="orb" id="orb"></div><span id="caret" class="caret"></span>' +
      '<span id="shimmer" class="shimmer" style="background:linear-gradient(100deg,var(--ink) 20%,#4289ef 50%,var(--ink) 80%);background-size:220% auto;background-clip:text;-webkit-background-clip:text;color:transparent">加载中</span>' +
      '<div class="row">' +
      '<button id="toggle" class="btn">暂停</button>' +
      '<button id="replay" class="btn">重播</button>' +
      '<button id="add" class="btn">添加项</button>' +
      '</div>' +
      '<input id="slider" type="range" min="0" max="100" value="30">' +
      '<progress id="prog" value="30" max="100"></progress>' +
      '<output id="count">0</output>' +
      '<div id="items"></div>' +
      '</div>';
    const scriptPart =
      '<script>' +
      'let count = 0, paused = false, ticks = 0;' +
      'const orb = document.getElementById("orb");' +
      'const toggle = document.querySelector("#toggle");' +
      'const replay = root.querySelector("#replay");' +
      'const add = document.querySelector("#add");' +
      'const slider = document.querySelector("#slider");' +
      'const prog = document.querySelector("#prog");' +
      'const out = document.querySelector("#count");' +
      'const items = document.querySelector("#items");' +
      'const timer = setInterval(() => { ticks++; out.dataset.ticks = String(ticks); }, 25);' +
      'onCleanup(() => { out.dataset.cleaned = "yes"; });' +
      'toggle.addEventListener("click", () => {' +
      '  paused = !paused;' +
      '  orb.dataset.paused = String(paused);' +
      '  toggle.textContent = paused ? "继续" : "暂停";' +
      '  toggle.setAttribute("aria-pressed", String(paused));' +
      '});' +
      'replay.onclick = () => {' +
      '  orb.style.animation = "none";' +
      '  void orb.offsetWidth;' +
      '  orb.style.animation = "";' +
      '  paused = false;' +
      '  orb.dataset.paused = "false";' +
      '  toggle.textContent = "暂停";' +
      '};' +
      'add.addEventListener("click", () => {' +
      '  count++;' +
      '  out.textContent = String(count);' +
      '  const li = document.createElement("span");' +
      '  li.className = "chip";' +
      '  li.textContent = "项目 " + count;' +
      '  items.append(li);' +
      '  if (count === 2) {' +
      '    items.innerHTML = "<strong class=safe>动态内容</strong><img src=https://evil.test/a onerror=window.pwned=1><script>window.pwned=2</" + "script>";' +
      '  }' +
      '});' +
      'slider.addEventListener("input", e => {' +
      '  prog.value = Number(e.target.value);' +
      '  root.querySelector(".box").style.setProperty("--level", e.target.value + "%");' +
      '  e.target.style.position = "fixed";' +
      '  e.target.style.backgroundImage = "url(https://evil.test/bg)";' +
      '  e.target.setAttribute("onclick", "window.pwned=3");' +
      '});' +
      '</script>';
    window.interactiveFull = htmlPart + scriptPart;
    // Streaming preview must render HTML/CSS without running script yet.
    card.update({phase: "drawing", source: htmlPart + "<script>out.textContent='99'"});
  });
  await page.locator(".layout-card #toggle").waitFor();
  assert.equal(page.frames().length, 1);
  assert.equal(await page.locator(".layout-card #count").textContent(), "0");
  await page.evaluate(() => window.interactiveFixture.update({phase: "final", source: window.interactiveFull}));
  await page.waitForFunction(() => Number(window.interactiveFixture.element.shadowRoot.querySelector("#count")?.dataset.ticks || 0) >= 1);
  assert.equal(await page.evaluate(() => Boolean(window.interactiveFixture.element.shadowRoot.querySelector("iframe,script"))), false);
  // Play/pause/replay custom buttons implemented by model JS.
  const orb = page.locator(".layout-card #orb");
  assert.equal(await page.locator(".layout-card #shimmer").evaluate(el => getComputedStyle(el).backgroundClip), "text");
  assert.match(await page.locator(".layout-card #shimmer").evaluate(el => getComputedStyle(el).backgroundImage), /linear-gradient/);
  assert.equal(await page.locator(".layout-card #caret").evaluate(el => el.getAnimations()[0]?.effect.getKeyframes().at(-1)?.visibility), "hidden");
  assert.equal(await orb.evaluate(el => el.getAnimations()[0]?.playState), "running");
  await page.locator(".layout-card #toggle").click();
  assert.equal(await orb.evaluate(el => el.getAnimations()[0]?.playState), "paused");
  assert.equal(await page.locator(".layout-card #toggle").textContent(), "继续");
  await orb.evaluate(el => window.beforeReplay = el.getAnimations()[0]);
  await page.locator(".layout-card #replay").click();
  assert.equal(await orb.evaluate(el => el.getAnimations()[0]?.playState), "running");
  assert.ok(await orb.evaluate(el => el.getAnimations()[0] !== window.beforeReplay));
  // State management + dynamic DOM creation + sanitized innerHTML.
  await page.locator(".layout-card #add").click();
  assert.equal(await page.locator(".layout-card #count").textContent(), "1");
  assert.equal(await page.locator(".layout-card .chip").textContent(), "项目 1");
  await page.locator(".layout-card #add").click();
  assert.equal(await page.locator(".layout-card #count").textContent(), "2");
  assert.equal(await page.locator(".layout-card #items .safe").textContent(), "动态内容");
  assert.equal(await page.locator(".layout-card #items img, .layout-card #items script").count(), 0);
  // Slider event + CSS variable + blocked unsafe style/attribute writes.
  await page.locator(".layout-card #slider").fill("80");
  assert.equal(await page.locator(".layout-card #prog").evaluate(el => el.value), 80);
  assert.equal(await page.locator(".layout-card .box").evaluate(el => el.style.getPropertyValue("--level")), "80%");
  assert.deepEqual(await page.locator(".layout-card #slider").evaluate(el =>
    [el.style.position, el.style.backgroundImage, el.getAttribute("onclick")]), ["", "", null]);
  // Lifecycle cleanup: destroy stops timers and runs onCleanup.
  const ticksBeforeDestroy = await page.evaluate(() => {
    const out = window.interactiveFixture.element.shadowRoot.querySelector("#count");
    window.interactiveFixture.destroy();
    return { ticks: Number(out.dataset.ticks || 0), cleaned: out.dataset.cleaned };
  });
  assert.equal(ticksBeforeDestroy.cleaned, "yes");
  await page.waitForTimeout(90);
  const ticksAfterDestroy = await page.evaluate(() =>
    Number(window.interactiveFixture.element.shadowRoot.querySelector("#count").dataset.ticks || 0));
  assert.equal(ticksAfterDestroy, ticksBeforeDestroy.ticks);
  await page.evaluate(() => {
    window.interactiveFixture.element.remove();
    delete window.interactiveFixture;
    delete window.interactiveFull;
  });
  // Security isolation, loop guard, runtime exception isolation, and truncation guard.
  const securityResults = await page.evaluate(async () => {
    const {createLayout} = await import("/static/html/render.js");
    async function runCase(source, extra = {}) {
      const card = createLayout(() => {});
      let failure = null;
      card.element.addEventListener("render-failure", e => { failure = e.detail; });
      document.body.append(card.element);
      card.update({phase: "final", source, ...extra});
      await new Promise(r => setTimeout(r, 80));
      const text = card.element.shadowRoot.textContent;
      const html = card.element.shadowRoot.innerHTML;
      card.destroy();
      card.element.remove();
      return { failure, text, html };
    }
    const cases = {
      win: await runCase('<div id="a">ok</div><script>window.pwned=1;</script>'),
      fetch: await runCase('<div id="a">ok</div><script>fetch("/api/settings");</script>'),
      ctorStatic: await runCase('<div id="a">ok</div><script>({}).constructor.constructor("window.pwned=2")();</script>'),
      ctorDynamic: await runCase('<div id="a">ok</div><script>const k="const"+"ructor"; ({})[k][k]("window.pwned=3")();</script>'),
      ctorDestruct: await runCase('<div id="a">ok</div><script>const {constructor: C} = {}; C("window.pwned=4")();</script>'),
      proto: await runCase('<div id="a">ok</div><script>const x = ({}).__proto__;</script>'),
      extScript: await runCase('<div id="a">ok</div><script src="https://evil.test/x.js"></script>'),
      modScript: await runCase('<div id="a">ok</div><script type="module">export const x=1;</script>'),
      syntax: await runCase('<div id="a">ok</div><script>const = ;</script>'),
      infLoop: await runCase('<div id="a">safe-dom</div><script>while(true){}</script>'),
      runtimeThrow: await runCase('<div id="a">keep</div><script>throw new Error("boom");</script>'),
      truncated: await runCase('<div id="a">initial</div><script>root.querySelector("#a").textContent="ran";</script>', {allowApp: false}),
      ownerDoc: await runCase('<div id="a">ok</div><script>const d=document.querySelector("#a"); void d.ownerDocument;</script>'),
      domBoundary: await runCase('<div id="a">ok</div><script>const root=document.currentScript.getRootNode(); const open=false; const d=root.querySelector("#a"); d.textContent=[d.parentElement===null, d.closest("body")===null, d.getRootNode().host===undefined, open===false].join(":");</script>'),
    };
    return { cases, pwned: window.pwned };
  });
  assert.equal(securityResults.pwned, undefined);
  for (const key of ["win", "fetch", "ctorStatic", "ctorDynamic", "ctorDestruct", "proto", "extScript", "modScript", "syntax", "infLoop", "runtimeThrow", "truncated", "ownerDoc"]) {
    assert.ok(securityResults.cases[key].failure, `expected failure for ${key}`);
  }
  assert.match(securityResults.cases.infLoop.failure, /步数超限/);
  assert.ok(securityResults.cases.infLoop.text.includes("safe-dom"));
  assert.match(securityResults.cases.runtimeThrow.failure, /boom/);
  assert.equal(securityResults.cases.truncated.text, "initial");
  assert.equal(securityResults.cases.domBoundary.failure, null);
  assert.equal(securityResults.cases.domBoundary.text, "true:true:true:true");

  // Declarative reactive bindings (0-JS CSS vars, extended calc/show/active/bind, step control)
  // and sandbox `ui` helper (ui.state, ui.on, ui.steps, ui.loop, ui.tone, loop-guard).
  await page.evaluate(async () => {
    const {createLayout} = await import("/static/html/render.js");
    const card = createLayout(() => {});
    document.body.append(card.element);
    window.reactiveFixture = card;
    card.update({phase: "final", source:
      '<section data-ui="card">' +
      '  <div data-ui="controls">' +
      '    <div data-control="slider" data-key="gap" data-min="0" data-max="32" data-value="12" data-unit="px">间距</div>' +
      '    <div data-control="segmented" data-key="justify" data-options="起点|居中|两端" data-values="flex-start|center|space-between" data-value="0">对齐</div>' +
      '    <div data-control="step" data-key="stage" data-options="准备|执行|完成" data-value="0">流程</div>' +
      '    <div data-control="reset">重置</div>' +
      '  </div>' +
      '  <div data-ui="stage" class="flex-demo" style="display:flex;gap:var(--gap);justify-content:var(--justify-value)">' +
      '    <span id="item0" data-ui="badge" data-tone="blue" data-active="stage=0">A</span>' +
      '    <span id="item1" data-ui="badge" data-tone="green" data-active="stage=1|2">B</span>' +
      '  </div>' +
      '  <p>值:<strong id="b-num" data-bind="gap" data-unit="px"></strong> ' +
      '     标签:<strong id="b-lbl" data-bind="justify.label"></strong> ' +
      '     CSS:<strong id="b-val" data-bind="justify.value"></strong> ' +
      '     计算:<strong id="b-calc" data-calc="clamp(sqrt(gap*4), 2, 10)" data-fixed="2"></strong></p>' +
      '  <div id="gt-panel" data-show="stage>=1">已进入后续阶段</div>' +
      '  <div id="ne-panel" data-show="stage!=2">未完成</div>' +
      '</section>'
    });
  });
  await page.locator(".layout-card .flex-demo").waitFor();
  assert.equal(await page.locator(".layout-card #b-num").textContent(), "12px");
  assert.equal(await page.locator(".layout-card #b-lbl").textContent(), "起点");
  assert.equal(await page.locator(".layout-card #b-val").textContent(), "flex-start");
  assert.equal(await page.locator(".layout-card #b-calc").textContent(), "6.93");
  assert.equal(await page.locator(".layout-card .flex-demo").evaluate(el => getComputedStyle(el).gap), "12px");
  assert.match(await page.locator(".layout-card .flex-demo").evaluate(el => getComputedStyle(el).justifyContent), /^(?:flex|flow)-start$/);
  assert.equal(await page.locator(".layout-card #item0").getAttribute("data-lit"), "true");
  assert.equal(await page.locator(".layout-card #item1").getAttribute("data-lit"), "false");
  assert.equal(await page.locator(".layout-card #gt-panel").isVisible(), false);
  assert.equal(await page.locator(".layout-card #ne-panel").isVisible(), true);
  await page.locator(".layout-card").last().getByRole("button", {name: "两端"}).click();
  assert.equal(await page.locator(".layout-card #b-lbl").textContent(), "两端");
  assert.equal(await page.locator(".layout-card #b-val").textContent(), "space-between");
  assert.equal(await page.locator(".layout-card .flex-demo").evaluate(el => getComputedStyle(el).justifyContent), "space-between");
  await page.locator(".layout-card").last().getByRole("button", {name: "下一步"}).click();
  assert.equal(await page.locator(".layout-card #item0").getAttribute("data-lit"), "false");
  assert.equal(await page.locator(".layout-card #item1").getAttribute("data-lit"), "true");
  assert.equal(await page.locator(".layout-card #gt-panel").isVisible(), true);
  assert.equal(await page.locator(".layout-card #ne-panel").isVisible(), true);
  await page.locator(".layout-card").last().getByRole("button", {name: "下一步"}).click();
  assert.equal(await page.locator(".layout-card #ne-panel").isVisible(), false);
  await page.locator(".layout-card").last().getByRole("button", {name: "重置"}).click();
  assert.equal(await page.locator(".layout-card #item0").getAttribute("data-lit"), "true");
  assert.equal(await page.locator(".layout-card #b-lbl").textContent(), "起点");
  await page.evaluate(() => {
    window.reactiveFixture.destroy();
    window.reactiveFixture.element.remove();
    delete window.reactiveFixture;
  });

  // Sandbox `ui` helper: bidirectional state, ui.on, ui.steps, ui.loop, ui.tone, and re-entrant loop guard.
  const uiResult = await page.evaluate(async () => {
    const {createLayout} = await import("/static/html/render.js");
    const card = createLayout(() => {});
    let failure = null;
    card.element.addEventListener("render-failure", e => { failure = e.detail; });
    document.body.append(card.element);
    card.update({phase: "final", source:
      '<section data-ui="card">' +
      '  <div data-control="slider" data-key="speed" data-min="1" data-max="10" data-value="3">速度</div>' +
      '  <button id="boost">加速</button>' +
      '  <span id="cnt" data-bind="count"></span>' +
      '  <span id="spd" data-bind="speed"></span>' +
      '  <span id="step-out"></span>' +
      '  <span id="tick-out">0</span>' +
      '  <div id="loop-bar"></div>' +
      '  <div class="ui-steps"></div>' +
      '  <script>' +
      '    const s = ui.state({ count: 0 }, st => { document.querySelector("#cnt").dataset.last = String(st.speed); });' +
      '    ui.on("#boost", "click", () => { s.count++; s.speed = 8; });' +
      '    const stepper = ui.steps(3, i => { document.querySelector("#step-out").textContent = "S" + i + ":" + ui.tone("blue").color; });' +
      '    let ticks = 0;' +
      '    const lp = ui.loop(() => { ticks++; document.querySelector("#tick-out").textContent = String(ticks); }, { interval: 25, autoplay: false, controls: "#loop-bar" });' +
      '    lp.step();' +
      '  </script>' +
      '</section>'
    });
    await new Promise(r => setTimeout(r, 80));
    const root = card.element.shadowRoot;
    const before = {
      cnt: root.querySelector("#cnt").textContent,
      spd: root.querySelector("#spd").textContent,
      stepOut: root.querySelector("#step-out").textContent,
      tickOut: root.querySelector("#tick-out").textContent,
      last: root.querySelector("#cnt").dataset.last,
    };
    root.querySelector("#boost").click();
    await new Promise(r => setTimeout(r, 30));
    const afterBoost = {
      cnt: root.querySelector("#cnt").textContent,
      spd: root.querySelector("#spd").textContent,
      sliderVal: root.querySelector('input[type="range"]').value,
      last: root.querySelector("#cnt").dataset.last,
    };
    root.querySelector(".ui-steps button:last-child").click();
    const afterStep = root.querySelector("#step-out").textContent;
    card.destroy();
    card.element.remove();

    // Ensure setting state inside an infinite loop still triggers MAX_STEPS_PER_TURN.
    const guardCard = createLayout(() => {});
    let guardFailure = null;
    guardCard.element.addEventListener("render-failure", e => { guardFailure = e.detail; });
    document.body.append(guardCard.element);
    guardCard.update({phase: "final", source:
      '<div id="x">ok</div><script>const s = ui.state({ a: 0 }, () => {}); while (true) { s.a = 1; }</script>'
    });
    await new Promise(r => setTimeout(r, 80));
    guardCard.destroy();
    guardCard.element.remove();
    // Ensure document.currentScript supports closest/parentElement/previousElementSibling
    // accurately for both nested and top-level scripts (including inside async click handlers).
    const csCard = createLayout(() => {});
    let csFailure = null;
    csCard.element.addEventListener("render-failure", e => { csFailure = e.detail; });
    document.body.append(csCard.element);
    csCard.update({phase: "final", source:
      '<section data-ui="card" id="c1"><span class="tag">one</span></section>' +
      '<section data-ui="card" id="c2"><button id="btn2">go</button><span class="tag">two</span>' +
      '  <script>' +
      '    const me = document.currentScript;' +
      '    const host = me.closest("[data-ui=card]");' +
      '    const prev = me.previousElementSibling;' +
      '    host.querySelector(".tag").textContent = host.id + ":" + prev.className;' +
      '    host.querySelector("#btn2").onclick = () => { host.querySelector(".tag").textContent = me.closest("section").id + ":clicked"; };' +
      '  </script>' +
      '</section>' +
      '<script>' +
      '  const prevCard = document.currentScript.previousElementSibling;' +
      '  const topClosest = document.currentScript.closest("[data-ui=card]");' +
      '  document.querySelector("#c1 .tag").textContent = prevCard.id + ":" + String(topClosest);' +
      '</script>'
    });
    await new Promise(r => setTimeout(r, 80));
    const csRoot = csCard.element.shadowRoot;
    const csBefore = [csRoot.querySelector("#c1 .tag").textContent, csRoot.querySelector("#c2 .tag").textContent];
    csRoot.querySelector("#btn2").click();
    const csAfter = csRoot.querySelector("#c2 .tag").textContent;
    const csComments = [];
    const tw = document.createTreeWalker(csRoot, NodeFilter.SHOW_COMMENT);
    while (tw.nextNode()) csComments.push(tw.currentNode.data);
    csCard.destroy();
    csCard.element.remove();

    // Editorial design primitives: flow, legend (dot/ring/line), kpi, note, and button variants.
    const edCard = createLayout(() => {});
    let edFailure = null;
    edCard.element.addEventListener("render-failure", e => { edFailure = e.detail; });
    document.body.append(edCard.element);
    edCard.update({phase: "final", source:
      '<section data-ui="card">' +
      '  <div data-ui="flow"><div><strong>读取</strong><span>读取 count</span></div><div><strong>写入</strong><span>保存结果</span></div></div>' +
      '  <div data-ui="legend"><span data-tone="blue">当前</span><span data-tone="orange" data-shape="ring">比较</span><span data-tone="blue" data-shape="line">路径</span></div>' +
      '  <div data-ui="kpi"><div data-tone="green"><strong>10</strong><span>放行</span></div><div data-color="danger"><strong>2</strong><span>拒绝</span></div></div>' +
      '  <p data-ui="note" data-color="danger">结论文本</p>' +
      '  <div data-ui="row"><button data-variant="primary" id="bp">主按钮</button><button data-variant="ghost" id="bg">重置</button></div>' +
      '</section>'
    });
    await new Promise(r => setTimeout(r, 80));
    const edRoot = edCard.element.shadowRoot;
    const edCheck = {
      cardRadius: getComputedStyle(edRoot.querySelector("[data-ui=card]")).borderRadius,
      cardShadow: getComputedStyle(edRoot.querySelector("[data-ui=card]")).boxShadow,
      flowDisplay: getComputedStyle(edRoot.querySelector("[data-ui=flow]")).display,
      legendShapes: [...edRoot.querySelectorAll("[data-ui=legend] > *")].map(el => el.getAttribute("data-shape") || "dot"),
      primaryVariant: edRoot.querySelector("#bp").getAttribute("data-variant"),
      ghostVariant: edRoot.querySelector("#bg").getAttribute("data-variant"),
      primaryBg: getComputedStyle(edRoot.querySelector("#bp")).backgroundColor,
      noteText: edRoot.querySelector("[data-ui=note]").textContent,
    };
    edCard.destroy();
    edCard.element.remove();

    return { failure, before, afterBoost, afterStep, guardFailure, csFailure, csBefore, csAfter, csComments, edFailure, edCheck };
  });
  assert.equal(uiResult.failure, null);
  assert.deepEqual(uiResult.before, { cnt: "0", spd: "3", stepOut: "S1:#2563eb", tickOut: "1", last: "3" });
  assert.deepEqual(uiResult.afterBoost, { cnt: "1", spd: "8", sliderVal: "8", last: "8" });
  assert.equal(uiResult.afterStep, "S2:#2563eb");
  assert.match(uiResult.guardFailure || "", /步数超限/);
  assert.equal(uiResult.csFailure, null);
  assert.deepEqual(uiResult.csBefore, ["c2:null", "c2:tag"]);
  assert.equal(uiResult.csAfter, "c2:clicked");
  assert.deepEqual(uiResult.csComments, []);
  assert.equal(uiResult.edFailure, null);
  assert.equal(uiResult.edCheck.cardRadius, "16px");
  assert.equal(uiResult.edCheck.cardShadow, "none");
  assert.equal(uiResult.edCheck.flowDisplay, "flex");
  assert.deepEqual(uiResult.edCheck.legendShapes, ["dot", "ring", "line"]);
  assert.equal(uiResult.edCheck.primaryVariant, "primary");
  assert.equal(uiResult.edCheck.ghostVariant, "ghost");
  assert.equal(uiResult.edCheck.primaryBg, "rgb(23, 23, 23)");
  assert.equal(uiResult.edCheck.noteText, "结论文本");
  assert.deepEqual(errors, []);
};

if (require.main === module) {
  (async()=>{
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error=>{console.error(error);process.exitCode=1;});
}
