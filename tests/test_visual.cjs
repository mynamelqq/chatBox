// Run with node tests/test_visual.cjs and a development Playwright installation.
const assert = require("node:assert/strict");

module.exports = async function testVisual(page) {
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const fence = "```";
  const app = '<!doctype html><html data-libs="tailwind lucide echarts"><head><title>表单测试</title><style>html{background:#ddd}body{min-height:200px;background:linear-gradient(red,blue)}.flex{background:#fff}</style></head>' +
    '<body><form class="flex"><i data-lucide="database"></i>A<input id="score" type="number" inputmode="numeric" value="10" style="color:var(--viz-series-1)">' +
    '<button>ZADD</button><output>10</output></form><style>output{color:#112233}</style><div id="chart" style="height:100px"></div>' +
    '<script>const out=document.querySelector("output");document.querySelector("form").onsubmit=e=>{e.preventDefault();out.textContent=document.querySelector("input").value};' +
    'echarts.init(document.querySelector("#chart")).setOption({series:[{type:"pie",data:[{value:10}]}]})</script></body></html>';
  const parts = [
    "正文\n" + fence + 'html-render\n<style>.tip{font-weight:600}</style><div data-ui="card"><span class="tip">进度</span>' +
    '<progress value="20" max="100"></progress><progress value="',
    '80" max="100"></progress></div>\n' + fence + '\n' + fence + 'svg-render\n<svg viewBox="0 0 10 10"><circle r="3"/></svg>\n' +
    fence + '\n' + fence + "app-render\n" + app + "\n" + fence,
    "\n", "后续正文\n" + fence + "html\n<script>throw Error()</script>\n" + fence,
  ];
  const messages = [{id:1,role:"user",content:fence+"app-render\n"+app+"\n"+fence},
    {id:2,role:"assistant",content:parts.join(""),reply_to:1}];
  const save = await require("./chat_fixture.cjs")(page, messages, errors);
  await page.evaluate(async () => {
    const {createAppFrame} = await import("/static/app-frame/frame.js");
    const {createLayout} = await import("/static/html/render.js");
    const {layout} = await import("/static/html/validate.js");
    const {validateApp} = await import("/static/app-frame/validate.js");
    const {readData} = await import("/static/render/normalize.js");
    const {parseChart} = await import("/static/render/chart.js");
    const {parseScene} = await import("/static/render/three.js");
    const {prepareGallery} = await import("/static/render/image.js");
    const label = "https://example.invalid/a,] // text /* keep */";
    const chart = parseChart("~~~json\n{type:' BAR ', /* test */ categories:[2024,2025,], " +
      "series:{name:'"+label+"', data:['2.5',3,]},}\n~~~");
    if (chart.option.series[0].name !== label || chart.option.series[0].data[0] !== 2.5 ||
        chart.option.xAxis.data[0] !== "2024") throw Error("chart normalization");
    const scene = parseScene("{objects:{shape:' BOX ', color:'#abc', position:{x:'2',y:0,z:1},scale:2}}");
    if (scene.objects[0].color !== "#aabbcc" || scene.objects[0].scale[1] !== 2 ||
        scene.objects[0].position[0] !== 2) throw Error("scene normalization");
    const gallery = prepareGallery("{layout:' ROW ',type:'Stock',count:'3',items:[{query:'sky'},{query:'sea'},]}",new Map());
    if (gallery.layout !== "row" || gallery.entries[0].params.count !== 3 ||
        gallery.entries[1].params.type !== "stock") throw Error("image normalization");
    const recoveredApp = await validateApp('~~~html\n<body><input type="NUMBER">' +
      '<script type="text/javascript">const n = 1;</script></body>\n~~~');
    if (recoveredApp.scripts[0] !== "const n = 1;" || !recoveredApp.markup.includes('type="number"'))
      throw Error("app normalization");
    const progress = layout('~~~html\n<progress data-ui=" PROGRESS " value="35%"></progress>\n~~~',false);
    if (progress.nodes.length !== 1 || progress.nodes[0].value !== 35 || progress.nodes[0].max !== 100 ||
        progress.nodes[0].dataset.ui !== "progress") throw Error("card normalization");
    const staticDoc = await validateApp('<main>静态正文</main>');
    if (staticDoc.markup !== '<main>静态正文</main>' || staticDoc.scripts.length || staticDoc.kit)
      throw Error("static app validation");
    for (const invalid of [
      () => validateApp('<main onclick="alert(1)">test</main>'),
      () => readData("{x:window.alert(1)}"), () => readData("{x: [1,2"),
      () => parseChart("{type:'line', labels:['A','B'], data:[1]}"),
      () => parseScene("{shape:'box', position:{x:0,y:1}}"),
      () => validateApp('<div>test</div><script type="module">0</script>'),
      () => validateApp('<div>test</div><script src="bad.js"></script>'),
      () => validateApp('<div>test</div><script>let x=1')
    ]) {
      let rejected = false;
      try { await invalid(); } catch { rejected = true; }
      if (!rejected) throw Error("unsafe normalization: " + invalid);
    }
    const {html, app} = await import("/static/render/catalog.js");
    const {splitMarkdown} = await import("/static/render/protocol.js");
    if (splitMarkdown("\n\n~~~app-render\n" + app.example + "\n~~~", false)[0].kind !== "app")
      throw Error("leading whitespace must not shift app alignment");
    const card = createLayout(()=>{});
    card.update({phase:"final",source:'<script>throw 1</script>'});
    if (!card.element.shadowRoot.textContent || card.element.shadowRoot.querySelector("pre,script")) throw Error("unsafe fallback");
    card.destroy();
    const pending = createAppFrame(()=>{});
    document.body.append(pending.element);
    await pending.update({phase:"incomplete",source:app.example});
    if (!pending.element.textContent.includes("未闭合") || pending.element.querySelector("pre,iframe")) throw Error("truncated");
    const start = pending.update({phase:"final",source:app.example});
    pending.destroy();
    await start;
    if (pending.element.querySelector("iframe")) throw Error("late app");
    pending.element.remove();
    layout(html.example, false);
    const forms = '<div data-ui="column">' +
      '<ol data-ui="timeline"><li>开始</li><li>结束</li></ol>' +
      '<ol data-ui="steps"><li>准备</li><li>发布</li></ol>' +
      '<ul data-ui="checklist"><li data-state="done">已完成</li><li data-state="invalid">未知</li></ul>' +
      '<aside data-ui="callout" data-color="warning">注意</aside>' +
      '<ul data-ui="bars"><li><span>本周</span><strong>8</strong><progress value="8" max="10"></progress></li></ul>' +
      '<dl data-ui="facts"><dt>版本</dt><dd>1.0</dd>';
    if (!layout(forms,true).nodes[0].querySelector("[data-ui=facts] dd")) throw Error("facts preview");
    let rendered;
    const ready = new Promise(resolve=>{ rendered = resolve; });
    const panel = createLayout(rendered);
    document.body.prepend(panel.element);
    panel.update({phase:"final",source:forms+"</dl></div>"});
    await ready;
    const find = selector=>panel.element.shadowRoot.querySelector(selector);
    if (!find("[data-ui=timeline] li") || !find("[data-ui=steps] li") ||
        !find("[data-ui=checklist] [data-state=done]") || find("[data-state=invalid]") ||
        getComputedStyle(find("[data-ui=callout]")).borderInlineStartWidth !== "3px" ||
        find("[data-ui=bars] progress").position !== 0.8) throw Error("static forms");
    for (const width of [520,260]) {
      panel.element.style.width = width+"px";
      const dt = find("dt").getBoundingClientRect(), dd = find("dd").getBoundingClientRect();
      if ((dt.top === dd.top) !== (width === 520) || panel.element.scrollWidth > panel.element.clientWidth)
        throw Error("responsive facts");
    }
    panel.destroy();
    panel.element.remove();
    const bill = '<style>.stats{display:grid;grid-template-columns:repeat(3, 1fr)}' +
      '.stats strong{font-size:36px}.stats span{font-size:10.5px}</style>' +
      '<main><header id="title">账单</header><section class="stats" aria-labelledby="title">' +
      '<article><strong>34.8%</strong><span>储蓄率</span></article>' +
      '<div role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="35.8">' +
      '<div style="width:35.8%"></div></div></section></main>';
    const parsed = layout(bill, false);
    if (parsed.nodes[0].querySelector('[role="progressbar"]').firstChild.style.width !== "35.8%") throw Error("bill");
    if (!layout(bill.split("</article>")[0]+"</article>", true).nodes[0].querySelector("article")) throw Error("bill preview");
    const nested = layout('<div data-ui="column"><div data-ui="grid"><div data-ui="card"><strong>第一项</strong></div><div data-ui="card"><span data-', true);
    if (nested.nodes[0].querySelectorAll('[data-ui="card"]').length !== 1) throw Error("nested preview");
    const report = createLayout(()=>{});
    document.body.prepend(report.element);
    const rings = [25,50,75,100].map(value=>'<progress data-variant="ring" value="'+value+'" max="100"></progress>').join("");
    const content = '<div data-ui="column"><div data-ui="box">'+rings+'</div>' + '<p>指标详情</p>'.repeat(80);
    report.update({phase:"drawing",source:content});
    await new Promise(resolve=>setTimeout(resolve,300));
    if (report.element.clientHeight <= innerHeight || report.element.scrollHeight > report.element.clientHeight) throw Error("nested scrolling");
    report.update({phase:"final",source:content+"</div>"});
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const tracks = [...report.element.shadowRoot.querySelectorAll("progress")].map(el=>el.getBoundingClientRect());
    if (tracks.length !== 4 || tracks.some((r,i)=>Math.abs(r.width-r.height)>1 ||
        Math.abs(r.y + r.height/2 - tracks[0].y - tracks[0].height/2)>1 ||
        (i && r.width>=tracks[i-1].width))) throw Error("rings");
    report.destroy();
    report.element.remove();
    const daily = layout('<div data-ui="row" style="justify-content:space-between;align-items:flex-start">' +
      '<progress data-ui="progress" value="82.46" max="100" style="margin-top:7px"></progress></div>', false).nodes[0];
    if (daily.style.justifyContent !== "space-between" || daily.style.alignItems !== "flex-start" ||
        daily.firstChild.style.marginTop !== "7px") throw Error("daily layout");
    await validateApp(app.example);
    // The parser budget counts source nodes, including text, while preserving
    // the sandbox and final script checks for a large WebApp response.
    const manyItems = '<p>item</p>'.repeat(2876);
    const largeApp = '<!doctype html><html><body><main>' + 'x'.repeat(100000) + manyItems +
      '<p id="ready">Pending</p></main>' +
      '<script>document.getElementById("ready").textContent = "Ready";</script></body></html>';
    const largePreview = await validateApp(largeApp, true);
    const largeFinal = await validateApp(largeApp);
    if (!largePreview.markup.includes('<p>item</p>') ||
        (largeFinal.markup.match(/<p>item<\/p>/g) || []).length !== 2876 ||
        largeFinal.scripts.length !== 1) throw Error("large app preview/final mismatch");
    const overBudget = '<html><body>' + '<p>item</p>'.repeat(4000) +
      '<script>void 0</script></body></html>';
    if (await validateApp(overBudget).then(() => true, () => false)) throw Error("app node budget bypass");
    if (await validateApp(largeApp.replace('<main>', '<main><img src="https://test.invalid/x">'))
        .then(() => true, () => false)) throw Error("large app attribute validation bypass");
    for (const [invalid, expected] of [
      ["<main></div>", "应先闭合 <main>"],
      ["<script>let = ;</script>", "第 1 段应用脚本第 1 行"],
    ]) {
      const reason = await validateApp(app.example.replace("<body>", "<body>"+invalid)).then(()=>"", e=>e.message);
      if (!reason.includes(expected)) throw Error("missing diagnostic: "+reason);
    }
    const themed = await validateApp(app.example.replace("<head>",
      '<head><style>.box{background:var(--muted);border:1px solid var(--border)}.bad{background:var(--muted) url(https://test.invalid/a)}</style>'));
    if (!themed.styles[0].includes("background: var(--muted)") ||
        !themed.styles[0].includes("solid var(--border)") || themed.styles[0].includes("url(")) throw Error("theme shorthand");
    const large = app.example.replace("</head>", "<style>h2{font-size:22px}.item{font-size:18px;padding:14px 4px}</style></head>");
    const compact = await validateApp(large);
    if (!compact.styles.at(-1).includes("@media(min-width:680px)") ||
        !compact.styles.at(-1).includes("padding-top:8px") ||
        compact.styles.join("") !== (await validateApp(large,true)).styles.join("")) throw Error("desktop density");
    const drawing = await validateApp(large.replace("<body>", "<body><canvas></canvas>"));
    if (drawing.styles.length !== 1) throw Error("canvas density");
    const diagram = '<svg viewBox="0 0 340 200"><title>状态</title><g hidden id="off">' +
      '<rect class="node" width="80" height="40"/></g></svg>';
    for (const preview of [true,false]) {
      const doc = await validateApp(app.example.replace("<body>", "<body>"+diagram), preview);
      const template = document.createElement("template");
      template.innerHTML = doc.markup;
      if (!template.content.querySelector('svg[viewBox="0 0 340 200"] > g#off[hidden] > rect.node'))
        throw Error("inline SVG diagram");
    }
    await validateApp(app.example.replace("<body>", '<body><input type="number" inputmode="decimal" value="568">'));
    const mixed = layout('<style>@import "https://test.invalid/a"; :host{display:none}' +
      '.ok:hover{position:fixed}.ok,.other{background:url(https://test.invalid/a);position:fixed;color:#123456;box-shadow:0 1px 4px #0002}' +
      '.ok strong{font-size:41px;line-height:1.5}</style>' +
      '<custom-box><div class=ok data-columns="12" onclick="bad()" unknown="x" ' +
      'style="color:rgb(1,2,3);position:fixed;margin-top:-10px;gap:12px;bad-property:42">' +
      '<strong>保留</strong><img src="https://test.invalid/image"><script>bad()</script>' +
      '<iframe src="https://test.invalid/frame"></iframe><progress value="101" max="100"></progress>' +
      '<span data-ui="badge"><b>正常</b></span></div></custom-box>',false);
    const fixture = document.createElement("div");
    const shadow = fixture.attachShadow({mode:"open"});
    shadow.adoptedStyleSheets = [mixed.sheet];
    shadow.append(...mixed.nodes);
    document.body.append(fixture);
    const safe = shadow.querySelector(".ok");
    if (!safe.textContent.includes("保留") || !safe.textContent.includes("正常") ||
        safe.querySelector("script,img,iframe,b,progress") || safe.matches("[unknown],[onclick],[data-columns]") ||
        safe.style.position || safe.style.marginTop || safe.style.gap!=="12px" || !safe.style.color) throw Error("attribute isolation");
    const css = [...mixed.sheet.cssRules].map(r=>r.cssText).join("");
    if (/url|@import|:host|position: fixed|41px/.test(css) || !css.includes("line-height") || !css.includes("box-shadow")) throw Error(css);
    if (getComputedStyle(safe).position !== "static" || getComputedStyle(safe).backgroundImage !== "none" ||
        getComputedStyle(safe).gap !== "12px" || getComputedStyle(safe).color !== "rgb(1, 2, 3)") throw Error("mounted style");
    if (getComputedStyle(document.body).backgroundColor !== "rgb(255, 255, 255)") throw Error("paper color");
    await new Promise(resolve=>requestAnimationFrame(resolve));
    fixture.remove();
    const isolated = await validateApp(app.example.replace("<head>",'<head><style>/* local */ @media(max-width:600px){button{color:red;background-image:url(https://test.invalid)}} </style>')
      .replace("<body>",'<body class="demo"><input inputmode="invalid" autocomplete="off" style="font-size:15px;position:bogus">'));
    if (!isolated.styles[0].includes("color: red") || isolated.styles[0].includes("url") ||
        !isolated.markup.includes("15px") || isolated.markup.includes("invalid")) throw Error("sandbox styles");
    for (const code of ['<img src="https://test.invalid">','<script>0</script>', '<div>',
      '<div>'.repeat(26)+'</div>'.repeat(26), '<p></p>'.repeat(1100), 'a'.repeat(131073)]) {
      let rejected = false;
      try { layout(code, false); } catch { rejected = true; }
      if (!rejected) throw Error("accepted: " + code.slice(0,50));
    }
    for (const invalid of ['<script src="x"></script>', '<a href="x">x</a>', '<iframe></iframe>', '<form action="https://test.invalid"></form>',
      '<svg viewBox="0 0 10 10"><rect onclick="x"/></svg>', '<svg viewBox="0 0 10 10"><foreignObject/></svg>',
      '<svg viewBox="0 0 10 10"><script>0</script></svg>', '<div/>',
      '<button onclick="x"></button>', '<script>let = ;</script>', '<meta http-equiv="refresh">']) {
      if (await validateApp(app.example.replace("<body>", "<body>"+invalid)).then(()=>true,()=>false)) throw Error(invalid);
    }
    const sample = "~~~app-render\r\n" + app.example + "\r\n~~~\r\n";
    for (let i=1;i<sample.length;i++) {
      if (splitMarkdown(sample.slice(0,i),true).some(b=>b.kind==="app" && b.phase==="final")) throw Error("premature");
    }
    if (splitMarkdown(sample,true)[0].phase !== "final" || splitMarkdown(sample.trim(),false)[0].phase !== "final") throw Error("closure");
    if (splitMarkdown("~~~~html\n"+sample+"~~~~",false).length !== 1) throw Error("nested");
  });
  await page.fill("#message-input", messages[0].content);
  await page.press("#message-input","Enter");
  await page.waitForFunction(()=>requests.length===1);
  const send = value=>page.evaluate(v=>pushText(v),value);
  await send(parts[0]);
  await page.waitForSelector(".layout-card progress");
  await page.evaluate(()=>window.firstProgress=document.querySelector(".layout-card").shadowRoot.querySelector("progress"));
  const cut = parts[1].indexOf("<button>") + 4;
  const headCut = parts[1].indexOf("min-height");
  await send(parts[1].slice(0,headCut));
  await page.locator(".app-card .component-status.is-busy").filter({hasText:/表单测试 · 正在生成样式/}).waitFor();
  await send(parts[1].slice(headCut,cut));
  await page.waitForSelector(".svg-stage img");
  assert.equal(await page.locator(".layout-card progress").count(),2);
  assert.ok(await page.evaluate(()=>firstProgress.isConnected));
  const preview = page.frameLocator("iframe[data-preview]");
  const checkCanvas = async frame => {
    const theme = await page.evaluate(async ()=>(await import("/static/render/catalog.js")).app.theme);
    assert.ok(await frame.locator("input").evaluate((input, theme)=>{
      const style = getComputedStyle(input);
      const expected = document.createElement("span");
      expected.style.color = theme["--viz-series-1"];
      return Object.entries(theme).every(([name,value])=>style.getPropertyValue(name).trim()===value)
        && style.borderRadius===theme["--radius"] && style.color===expected.style.color;
    },theme));
    for (const layer of [page.locator(".app-card"),page.locator(".app-card iframe"),frame.locator("html"),frame.locator("body")]) {
      assert.deepEqual(await layer.evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el).backgroundImage]),["rgb(255, 255, 255)","none"]);
    }
    assert.equal(await frame.locator(".flex").evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(255, 255, 255)");
  };
  await preview.locator("input").waitFor();
  const activity = page.locator(".app-card > [role=status]");
  assert.ok(await activity.isVisible());
  assert.match(await activity.textContent(), /暂不可操作/);
  assert.equal(await activity.locator("span").count(),1);
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await activity.evaluate(el=>getComputedStyle(el).animationName),"none");
  await page.emulateMedia({reducedMotion:"no-preference"});
  assert.equal(await activity.evaluate(el=>getComputedStyle(el).animationName),"component-pulse");
  await page.emulateMedia({reducedMotion:null});
  await checkCanvas(preview);
  assert.equal(await preview.locator("button").count(),0);
  assert.ok(await page.locator("iframe").evaluate(el=>el.inert));
  await preview.locator("input").evaluate(el=>window.firstInput=el);
  await send(parts[1].slice(cut));
  await preview.locator("button").waitFor();
  assert.ok(await preview.locator("input").evaluate(el=>window.firstInput===el));
  assert.equal(await preview.locator("output").evaluate(el=>getComputedStyle(el).color),"rgb(17, 34, 51)");
  assert.equal(await preview.locator("canvas").count(),0);
  assert.ok(await preview.locator("button").evaluate(el=>el.onclick===null));
  await send(parts[2]);
  await page.locator("iframe[data-preview]").waitFor({state:"detached"});
  const frame = page.frameLocator(".app-card iframe:not([data-staging]):not([data-preview])");
  await frame.locator("canvas").waitFor();
  assert.ok(await activity.isHidden());
  assert.equal(await page.locator(".component-status.is-busy").count(),0);
  assert.equal(await page.locator(".app-card > :is(details,pre)").count(),0);
  await checkCanvas(frame);
  assert.ok(await frame.locator("body").evaluate(body=>{
    const wrap = document.createElement("div");
    wrap.style.cssText = "width:240px;overflow:auto";
    wrap.innerHTML = '<canvas width="800" height="400" style="width:100%;min-width:800px;height:auto"></canvas>';
    body.append(wrap);
    const fits = wrap.scrollWidth === 240 && wrap.firstChild.clientHeight === 120;
    wrap.remove();
    return fits;
  }));
  await frame.locator("i svg").waitFor();
  await frame.locator("body").evaluate(b=>b.style.minHeight="1500px");
  await page.waitForFunction(()=>document.querySelector("iframe").clientHeight===1500);
  const scrollTop = () => page.locator(".conversation").evaluate(c=>c.scrollTop);
  assert.ok(await page.locator(".conversation").evaluate(c=>c.scrollHeight-c.clientHeight-c.scrollTop<=2));
  await frame.locator("body").evaluate(b=>b.style.minHeight="200px");
  await page.waitForFunction(()=>document.querySelector("iframe").clientHeight<500);
  assert.equal(await frame.locator(".flex").evaluate(el=>getComputedStyle(el).display),"flex");
  assert.equal(await page.locator("iframe").getAttribute("sandbox"),"allow-scripts");
  assert.equal(await page.locator("iframe").getAttribute("referrerpolicy"),"no-referrer");
  assert.equal(await page.locator("iframe").evaluate(el=>el.inert),false);
  await frame.locator("input").fill("75");
  await frame.locator("button").press("Enter");
  await page.evaluate(()=>stop(false));
  await page.waitForFunction(()=>requests.length===2);
  await send(parts[3]);
  save();
  await page.evaluate(()=>stop(true));
  await page.waitForSelector(".message-assistant:not(.is-streaming)");
  assert.equal(await frame.locator("output").innerText(),"75");
  assert.equal(await page.locator("iframe").count(),1);
  await page.emulateMedia({colorScheme:"dark"});
  await page.setViewportSize({width:390,height:820});
  await frame.locator('html[style*="dark"]').waitFor();
  await checkCanvas(frame);
  assert.ok(await page.locator(".app-card").evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.equal(await frame.locator("body").evaluate(()=>self.origin),"null");
  const blocked = await frame.locator("body").evaluate(async body=>{
    const url = "https://test.invalid/resource";
    const violations = [];
    document.addEventListener("securitypolicyviolation",e=>violations.push(e.effectiveDirective));
    fetch(url).catch(()=>{});
    const x = new XMLHttpRequest(); x.open("GET",url); x.send();
    new WebSocket("wss://test.invalid/socket");
    for (const name of ["script","img","link"]) {
      const el = document.createElement(name);
      if (name==="link") {el.rel="stylesheet";el.href=url;} else el.src=url;
      body.append(el);
    }
    const form = document.createElement("form"); form.action=url; body.append(form); form.submit();
    let isolated=false;
    try { top.document.body; } catch { isolated=true; }
    try { top.location.href=url; } catch {}
    const popup = window.open(url);
    await new Promise(r=>setTimeout(r,300));
    return {isolated,popup:!!popup,violations};
  });
  assert.ok(blocked.isolated && !blocked.popup);
  assert.ok(blocked.violations.filter(v=>v==="connect-src").length>=3);
  for (const key of ["img-src","style-src-elem","script-src-elem"]) assert.ok(blocked.violations.includes(key),key);
  await page.evaluate(()=>postMessage({type:"error",height:1},"*"));
  assert.equal(await page.locator(".app-card button").count(),0);
  assert.equal(await page.locator("iframe").count(),1);
  assert.deepEqual(errors,[]);
  messages.push({id:3,role:"user",content:"第二个问题"},{id:4,role:"assistant",content:"第二个回答",reply_to:3});
  await page.setViewportSize({width:1380,height:900});
  assert.ok(await page.locator(".app-card").first().evaluate(card=>
    card.clientWidth === card.parentElement.clientWidth &&
    card.closest(".conversation").scrollWidth === card.closest(".conversation").clientWidth));
  await page.reload();
  await page.locator(".session-open").first().click();
  await frame.locator("output").waitFor();
  assert.equal(await page.locator(".app-card button").count(),0);
  // The frame can paint before its ready message clears the host loading state.
  await page.locator(".app-card > div").waitFor({state:"hidden"});
  assert.equal(await frame.locator("output").innerText(),"10");
  // First interaction in a saved app changes the result height.
  await frame.locator("button").evaluate(button=>{
    button.addEventListener("click",()=>document.body.style.minHeight="1500px",{once:true});
  });
  const beforeClick = await scrollTop();
  await frame.locator("button").click();
  await page.waitForFunction(()=>document.querySelector("iframe").clientHeight>=1500);
  assert.equal(await scrollTop(),beforeClick);
  await page.locator(".conversation").evaluate(c=>c.scrollTop=c.scrollHeight);
  // Measure the settled layout after the message entrance transform finishes.
  await page.locator("iframe").evaluate(el=>Promise.all(
    el.closest(".message").getAnimations().map(animation=>animation.finished)));
  const bottom = await scrollTop();
  const top = await page.locator("iframe").evaluate(el=>el.getBoundingClientRect().top);
  for (const height of [1476,1500,1476]) {
    await frame.locator("body").evaluate((b,h)=>b.style.minHeight=h+"px",height);
    await page.waitForTimeout(180);
    assert.equal(await scrollTop(),bottom);
    const currentTop = await page.locator("iframe").evaluate(el=>el.getBoundingClientRect().top);
    assert.ok(Math.abs(currentTop - top) < 0.01, "iframe position changed");
  }
  await frame.locator("body").evaluate(b=>b.style.minHeight="200px");
  await page.waitForFunction(()=>document.querySelector("iframe").clientHeight<500);
  const edit = page.locator(".message-edit").last();
  await edit.click();
  const field = page.locator(".message-editor textarea");
  assert.equal(await field.inputValue(), "第二个问题");
  await field.fill("取消这个修改");
  await page.locator(".message-editor button").first().click();
  assert.equal(await page.locator(".message-user .message-content").last().innerText(), "第二个问题");
  // Regenerate the earlier answer in place, preserving the later turn.
  await page.locator(".message-retry").first().evaluate(b=>b.click());
  await page.waitForFunction(()=>requests.length===1);
  const reply = fence+"app-render\n"+app+"\n"+fence+"\n";
  await send(reply);
  assert.equal(await page.locator(".message-assistant").count(), 2);
  await page.waitForSelector(".is-streaming .app-card iframe:not([data-staging]):not([data-preview])");
  const retryFrame = page.frameLocator(".app-card iframe:not([data-staging]):not([data-preview])").last();
  await retryFrame.locator("input").fill("75");
  await retryFrame.locator("button").press("Enter");
  assert.equal(await retryFrame.locator("output").innerText(),"75","before reorder");
  messages[1].content = reply;
  await page.evaluate(()=>stop(true));
  await page.waitForFunction(()=>!document.querySelector(".is-streaming"));
  assert.equal(await retryFrame.locator("output").innerText(),"75");
  assert.equal(await page.locator(".message-assistant .message-content").last().innerText(),"第二个回答");
  await retryFrame.locator("body").evaluate(()=>{location.href="https://test.invalid/nav";});
  await page.waitForFunction(()=>!document.querySelector("iframe"));
  const tail = fence + "app-render\n" + app + "\n" + fence;
  await page.locator(".message-retry").first().evaluate(b=>b.click());
  await page.waitForFunction(()=>requests.length===2);
  await send(tail);
  await page.locator(".is-streaming iframe[data-preview]").waitFor();
  assert.equal(await page.locator(".is-streaming iframe:not([data-preview])").count(),0);
  messages[1].content = tail;
  await page.evaluate(()=>stop(true));
  await page.waitForFunction(()=>!document.querySelector(".is-streaming") && document.querySelectorAll("iframe:not([data-preview])").length===1);
  await page.locator(".message-edit").first().click();
  await field.fill("更新的问题");
  await page.locator(".message-editor button").last().click();
  await page.waitForFunction(()=>requests.length===3);
  const editedRequest = await page.evaluate(()=>requests.at(-1));
  assert.equal(editedRequest.edit_message, true);
  assert.equal(editedRequest.retry_of_message_id, 1);
  assert.equal(editedRequest.content, "更新的问题");
  await send("更新的回答");
  messages[0].content = editedRequest.content;
  messages.splice(1, messages.length - 1, {id:5,role:"assistant",content:"更新的回答",reply_to:1});
  await page.evaluate(()=>stop(true));
  await page.waitForFunction(()=>!document.querySelector(".is-streaming, .message-thinking"));
  assert.equal(await page.locator(".message-assistant .message-content").innerText(), "更新的回答");
  await page.locator("#reset-button").evaluate(b=>b.click());
  await page.waitForFunction(()=>!document.querySelector("iframe"));
  await page.evaluate(async ()=>{
    const {createAppFrame} = await import("/static/app-frame/frame.js");
    const card = window.testCard = createAppFrame(()=>{});
    card.element.style.cssText = "position:fixed;inset:0 auto auto 0;width:710px";
    document.body.append(card.element);
    await card.update({phase:"drawing",source:"<html><body><main></main>"});
  });
  await page.waitForTimeout(150);
  assert.equal(await page.locator("iframe").count(),0);
  await page.evaluate(()=>testCard.update({phase:"final",source:
    '<main class="ui-panel ui-stack"><svg viewBox="0 0 340 120">' +
    '<g data-node="normal"><rect x="6" y="41" width="84"/><text>输入</text></g>' +
    '<g data-node="focus"><rect x="250" y="34" width="84"/><text>输出</text><text>传感器</text></g>' +
    '<g fill="none" stroke="currentColor" stroke-width="2">' +
    '<path id="link" d="M90 60H250 M244 54L250 60L244 66"/>' +
    '<path id="cut" hidden d="M90 60H158 M182 60H250 M165 55L175 65 M175 55L165 65"/></g></svg>' +
    '<div class="ui-actions"><button>断开输入</button><button>恢复输入</button></div>' +
    '<p class="ui-status" aria-live="polite"></p><button class="ui-reset">重置</button></main>' +
    '<script>function draw(off){document.querySelector("#link").toggleAttribute("hidden",off);' +
    'document.querySelector("#cut").toggleAttribute("hidden",!off);' +
    'document.querySelector("p").textContent=off?"已断开":"已连接"}' +
    'document.querySelectorAll("button").forEach((b,i)=>b.onclick=()=>draw(i===0));draw(false)</script>'}));
  const demo = page.frameLocator("iframe");
  await demo.locator(".ui-actions").waitFor();
  for (const width of [680,340,260]) {
    await page.evaluate(w=>testCard.element.style.width=w+"px",width);
    await page.waitForFunction(w=>document.querySelector("iframe").clientWidth===w,width);
    // The sandbox may receive its viewport resize after the outer frame.
    const layout = await demo.locator("main").evaluate(async main=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const [first, second, reset] = main.querySelectorAll("button");
      return [first.offsetTop===second.offsetTop,first.offsetWidth===second.offsetWidth,
        reset.offsetWidth<main.clientWidth/2, main.scrollWidth<=main.clientWidth];
    });
    assert.deepEqual(layout,[width>=340,true,true,true]);
  }
  await demo.locator(".ui-actions button").first().click();
  assert.equal(await demo.locator("#link").isVisible(),false);
  assert.equal(await demo.locator("#cut").isVisible(),true);
  assert.equal(await demo.locator("p").innerText(),"已断开");
  await demo.locator(".ui-reset").click();
  assert.equal(await demo.locator("#link").isVisible(),true);
  assert.equal(await demo.locator("p").innerText(),"已连接");
  await page.evaluate(()=>testCard.update({phase:"final",source:
    '<main class="ui-panel ui-stack"><svg viewBox="0 0 300 60"><rect height="40" y="10" width="60"/></svg>' +
    '<div class="ui-steps"></div><p class="ui-status"></p></main>' +
    '<script>uiSteps(3,i=>{document.querySelector("rect").setAttribute("x",(i-1)*100);' +
    'document.querySelector("p").textContent="位置 "+i})</script>'}));
  const steps = demo.locator(".ui-steps");
  const prev = steps.locator("button").first(), next = steps.locator("button").last();
  await next.waitFor();
  for (const width of [260,340,680]) {
    await page.evaluate(w=>testCard.element.style.width=w+"px",width);
    await page.waitForFunction(w=>document.querySelector("iframe").clientWidth===w,width);
    assert.ok(await steps.evaluate(el=>el.scrollWidth<=el.clientWidth));
    for (const [control,i] of [[null,1],[next,2],[prev,1],[next,2],[next,3],[next,1]]) {
      if (control) await control.click();
      assert.equal(await prev.isDisabled(),i===1);
      assert.equal(await next.innerText(),i===3?"重新演示":"下一步");
      assert.equal(await steps.locator("output").innerText(),"第 "+i+" / 3 步");
      const percent = await steps.locator("output").evaluate(el=>parseFloat(el.style.getPropertyValue("--step-progress")));
      assert.ok(Math.abs(percent - 100*i/3) < .01);
      assert.equal(await demo.locator("rect").getAttribute("x"),String((i-1)*100));
      assert.equal(await demo.locator("p").innerText(),"位置 "+i);
    }
  }
  await page.evaluate(()=>testCard.element.style.width="710px");
  await page.evaluate(()=>testCard.update({phase:"final",source:
    '<html><body><div class="ui-grid" style="min-height:100vh"><span class="ui-caption">A</span><span class="ui-status">B</span></div>' +
    '<div role="tooltip" style="position:absolute;top:3000px">hint</div><script>void 0</script></body></html>'}));
  const probe = page.frameLocator("iframe").locator(".ui-grid");
  await probe.waitFor();
  const height = () => page.locator("iframe").evaluate(el=>el.clientHeight);
  await page.waitForTimeout(240);
  const stable = await height();
  assert.ok(stable < 220);
  await page.waitForTimeout(240);
  assert.equal(await height(),stable,"viewport sizing must converge");
  const columns = () => probe.evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(" ").length);
  assert.equal(await columns(),2);
  for (const size of [300,440,580]) {
    await probe.evaluate((el,n)=>el.style.minHeight=n+"px",size);
    await page.waitForFunction(n=>document.querySelector("iframe").clientHeight===n+8,size);
  }
  await page.evaluate(()=>testCard.element.style.width="340px");
  await page.waitForFunction(()=>document.querySelector("iframe").clientHeight===604);
  assert.equal(await columns(),1);
  await probe.evaluate(()=>window.dispatchEvent(new Event("error")));
  await page.locator(".app-reload").waitFor();
  assert.match(await page.evaluate(()=>testCard.element.textContent),/应用脚本运行异常/);
  await page.locator(".app-reload").click();
  await probe.waitFor();
  assert.equal(await page.locator(".app-reload").count(),0);
  await page.evaluate(()=>{testCard.destroy(); testCard.element.remove();});

  // Phase 2 app-render: compact <app>, declarative <controls><param><action>, streaming preview,
  // kit.canvas + kit.loop, and embedded interactive <diagram> with data-id + kit.svg + kit.steps.
  const kitAppSource =
    '<app title="振动与结构演示">' +
    '  <controls>' +
    '    <param key="freq" label="频率" min="1" max="8" step="0.5" value="2" unit="Hz"/>' +
    '    <param key="mode" label="模式" options="自由|阻尼" values="free|damped" value="0"/>' +
    '    <param key="grid" label="网格" type="checkbox" value="1"/>' +
    '    <action key="reset" label="恢复"/>' +
    '  </controls>' +
    '  <canvas id="plot"></canvas>' +
    '  <diagram id="arch" title="链路">' +
    '    <row>' +
    '      <node id="client" tone="blue">客户端</node>' +
    '      <node id="cache" tone="green">缓存</node>' +
    '      <node id="db" tone="orange">数据库</node>' +
    '    </row>' +
    '    <link from="client.right" to="cache.left"/>' +
    '    <link from="cache.right" to="db.left"/>' +
    '  </diagram>' +
    '  <div class="ui-steps"></div>' +
    '  <output class="ui-status" id="st"></output>' +
    '  <script>' +
    '    const c = kit.canvas("#plot", { height: 150 });' +
    '    const lp = kit.loop((dt, t) => {' +
    '      c.clear("#ffffff");' +
    '      if (kit.state.grid) c.grid(24);' +
    '      c.axes({ xLabel: "t", yLabel: "y", origin: [36, 75] });' +
    '      c.arrow(36, 75, 120, 45);' +
    '      c.label(kit.value("mode") + ":" + kit.state.freq, 140, 30);' +
    '    }, { autoplay: false, controls: true });' +
    '    const d = kit.svg("#arch");' +
    '    const path = [["client"], ["client", "cache"], ["cache", "db"]];' +
    '    const stp = kit.steps(3, i => {' +
    '      d.highlight(path[i - 1]);' +
    '      kit.status("#st", "步骤" + i + ":" + kit.state.freq + ":" + kit.label("mode") + ":" + kit.value("mode"));' +
    '    });' +
    '    kit.onChange(() => {' +
    '      lp.step();' +
    '      kit.status("#st", "参数:" + kit.state.freq + ":" + kit.label("mode") + ":" + kit.value("mode") + ":" + kit.state.grid);' +
    '    });' +
    '    d.onClick(id => {' +
    '      d.highlight([id]);' +
    '      kit.status("#st", "点击:" + id);' +
    '    });' +
    '  </script>' +
    '</app>';

  await page.evaluate(async src => {
    const {createAppFrame} = await import("/static/app-frame/frame.js");
    window.kitCard = createAppFrame(() => {});
    document.body.append(window.kitCard.element);
    // Streaming preview before <script> arrives should already render title + controls + diagram!
    window.kitCard.update({phase: "drawing", source: src.split("<script>")[0]});
  }, kitAppSource);
  const previewFrame = page.frameLocator("iframe[data-preview]");
  await previewFrame.locator(".kit-controls").waitFor();
  assert.equal(await previewFrame.locator("header.ui-header strong").textContent(), "振动与结构演示");
  assert.equal(await previewFrame.locator('[data-kit-readout="freq"]').textContent(), "2 Hz");
  assert.equal(await previewFrame.locator('svg[data-diagram="true"] [data-id="client"]').count(), 1);
  assert.equal(await previewFrame.locator('svg[data-diagram="true"] [data-kind="link"]').count(), 2);

  // Finalize and verify live kit.state, kit.canvas, kit.loop, kit.steps, and kit.svg interactions.
  await page.evaluate(src => window.kitCard.update({phase: "final", source: src}), kitAppSource);
  const kitFrame = page.frameLocator("iframe:not([data-preview])");
  await kitFrame.locator("#st").waitFor();
  await page.waitForFunction(() => !document.querySelector("iframe[data-preview]"));
  assert.equal(await kitFrame.locator("#st").textContent(), "步骤1:2:自由:free");
  assert.equal(await kitFrame.locator('svg [data-id="client"]').getAttribute("data-state"), "active");
  assert.equal(await kitFrame.locator('svg [data-id="db"]').getAttribute("data-state"), "dim");
  assert.ok(await kitFrame.locator("#plot").evaluate(el => el.width > 0 && el.height >= 150));

  // Click segmented mode option -> updates state, label, value, and triggers onChange.
  await kitFrame.getByRole("button", {name: "阻尼"}).click();
  assert.equal(await kitFrame.locator("#st").textContent(), "参数:2:阻尼:damped:true");
  // Click step Next -> highlights client + cache AND the link between them.
  await kitFrame.getByRole("button", {name: "下一步"}).click();
  assert.equal(await kitFrame.locator("#st").textContent(), "步骤2:2:阻尼:damped");
  assert.equal(await kitFrame.locator('svg [data-id="client"]').getAttribute("data-state"), "active");
  assert.equal(await kitFrame.locator('svg [data-id="cache"]').getAttribute("data-state"), "active");
  assert.equal(await kitFrame.locator('svg [data-id="db"]').getAttribute("data-state"), "dim");
  assert.equal(await kitFrame.locator('svg [data-from="client"][data-to="cache"]').getAttribute("data-state"), "active");
  assert.equal(await kitFrame.locator('svg [data-from="cache"][data-to="db"]').getAttribute("data-state"), "dim");
  // Click embedded diagram node directly -> fires d.onClick.
  await kitFrame.locator('svg [data-id="db"]').click();
  assert.equal(await kitFrame.locator("#st").textContent(), "点击:db");
  assert.equal(await kitFrame.locator('svg [data-id="db"]').getAttribute("data-state"), "active");
  // Click reset action -> restores defaults (freq=2, mode=0/自由).
  await kitFrame.getByRole("button", {name: "恢复"}).click();
  assert.equal(await kitFrame.locator("#st").textContent(), "参数:2:自由:free:true");
  await page.evaluate(() => { window.kitCard.destroy(); window.kitCard.element.remove(); delete window.kitCard; });

  // Editorial kit.steps player mode (meta + desc + full-width progress + autoplay + speed),
  // <action variant="primary" tone="blue"> grouping, and multi-state kit.svg highlight.
  const playerAppSource =
    '<app title="算法分步演示">' +
    '  <controls>' +
    '    <param key="target" label="目标值" type="number" min="0" max="99" value="37"/>' +
    '    <action key="find" label="查找" variant="primary"/>' +
    '    <action key="burst" label="强调动作" variant="primary" tone="blue"/>' +
    '    <action key="reset" label="重置"/>' +
    '  </controls>' +
    '  <diagram id="d"><row><node id="a">头</node><node id="b">37</node><node id="c">50</node></row><link from="a.right" to="b.left"/><link from="b.right" to="c.left"/></diagram>' +
    '  <div class="ui-legend"><span data-tone="blue">当前</span><span data-tone="orange" data-shape="ring">比较</span><span data-tone="green">变更</span></div>' +
    '  <div id="player"></div>' +
    '  <script>' +
    '    const g = kit.svg("#d");' +
    '    const stepsData = [' +
    '      { meta: "查找 37 · 比较 0 次", desc: "从头节点出发。", st: { active: ["a"] } },' +
    '      { meta: "查找 37 · 比较 1 次", desc: "比较 50，大于目标。", st: { active: ["a"], compare: ["c"], path: ["a", "b"] } },' +
    '      { meta: "查找 37 · 命中", desc: "找到目标节点 37。", st: { changed: ["b"], path: ["a", "b"] } }' +
    '    ];' +
    '    const pl = kit.steps(stepsData.length, i => {' +
    '      const s = stepsData[i - 1];' +
    '      g.highlight(s.st);' +
    '      return { meta: s.meta, desc: s.desc };' +
    '    }, { host: "#player", autoplay: true, speed: true });' +
    '    kit.onAction("find", () => pl.go(1));' +
    '  </script>' +
    '</app>';
  await page.evaluate(async src => {
    const { createAppFrame } = await import("/static/app-frame/frame.js?v=11");
    window.playerCard = createAppFrame(() => {});
    document.body.append(window.playerCard.element);
    window.playerCard.update({ phase: "final", source: src });
  }, playerAppSource);
  const plFrame = page.frameLocator("iframe:not([data-preview])");
  await plFrame.locator(".kit-player").waitFor();
  assert.equal(await plFrame.locator(".kit-action-row").count(), 1);
  assert.equal(await plFrame.locator('[data-kit-action="find"]').evaluate(el => getComputedStyle(el).backgroundColor), "rgb(23, 23, 23)");
  assert.equal(await plFrame.locator('[data-kit-action="burst"]').evaluate(el => getComputedStyle(el).backgroundColor), "rgb(37, 99, 235)");
  assert.equal(await plFrame.locator(".kit-player-counter").textContent(), "步骤 1 / 3");
  assert.equal(await plFrame.locator(".kit-player-desc").textContent(), "从头节点出发。");
  assert.equal(await plFrame.locator(".kit-player-speed select").count(), 1);
  await plFrame.getByRole("button", { name: "下一步" }).click();
  assert.equal(await plFrame.locator(".kit-player-counter").textContent(), "步骤 2 / 3");
  assert.equal(await plFrame.locator('svg [data-id="c"]').getAttribute("data-state"), "compare");
  assert.equal(await plFrame.locator('svg [data-from="a"][data-to="b"]').getAttribute("data-state"), "path");
  await plFrame.getByRole("button", { name: "下一步" }).click();
  assert.equal(await plFrame.locator('svg [data-id="b"]').getAttribute("data-state"), "changed");
  await page.evaluate(() => { window.playerCard.destroy(); window.playerCard.element.remove(); delete window.playerCard; });

  // Inline SVG in app-render: allows safe interactive styles (cursor/touch-action/display) and width="full",
  // while still rejecting unsafe url(...) in inline SVG styles.
  await page.evaluate(async () => {
    const { validateApp } = await import("/static/app-frame/validate.js?v=kit-7");
    const good = await validateApp(
      '<app title="opt"><svg id="s" viewBox="0 0 100 100" width="full" height="auto" style="display:block;touch-action:none">' +
      '<path id="ray" d="" fill="none" stroke="#2563eb"/><polyline id="pl" points="" fill="none"/>' +
      '<circle id="h" cx="50" cy="50" r="8" style="cursor:grab"/></svg><script>void 0</script></app>'
    );
    if (!good.markup.includes('width="100%"') || !good.markup.includes("cursor:grab") || !good.markup.includes("touch-action:none")) {
      throw Error("inline svg safe style/width normalization failed");
    }
    const badRejected = await validateApp(
      '<app><svg viewBox="0 0 100 100" style="background:url(https://evil.test/x)"></svg><script>void 0</script></app>'
    ).then(() => false, () => true);
    if (!badRejected) throw Error("unsafe inline svg style must be rejected");
  });
  await page.evaluate(async () => {
    const { createAppFrame } = await import("/static/app-frame/frame.js");
    const host = document.createElement("div");
    host.id = "large-app-test";
    document.body.append(host);
    const card = createAppFrame(() => {});
    host.append(card.element);
    window.largeAppCard = card;
    const source = '<html><body><main>' + 'x'.repeat(100000) + '<p>item</p>'.repeat(2876) +
      '<p id="ready">Pending</p></main><script>' +
      'document.getElementById("ready").textContent = "Ready";</script></body></html>';
    void card.update({ phase: "final", source });
  });
  const largeFrame = page.frameLocator("#large-app-test iframe");
  await largeFrame.locator("#ready").waitFor({ timeout: 12000 });
  assert.equal(await largeFrame.locator("#ready").textContent(), "Ready");
  assert.equal(await largeFrame.locator("main p").count(), 2877);
  await page.evaluate(() => {
    window.largeAppCard.destroy();
    document.querySelector("#large-app-test").remove();
    delete window.largeAppCard;
  });
  assert.deepEqual(errors,[]);
};

if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
