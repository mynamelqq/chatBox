const assert = require("node:assert/strict");
const path = require("node:path");

// Tiny valid 1x1 PNG data URL so Chromium loads AsyncImage with zero external network access.
const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function setupMockPage(page, { messages = [], errors = [], onImageSearch = null } = {}) {
  let saved = false;
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (url.origin !== "http://localhost") {
      errors.push("external:" + url.origin);
      return route.abort();
    }
    if (p === "/" || p.startsWith("/static/")) {
      return route.fulfill({
        path: path.join(__dirname, "../web", p === "/" ? "index.html" : p.slice(8)),
      });
    }
    if (p === "/api/capabilities") {
      return route.fulfill({
        json: {
          protocol: "DIL",
          version: "2.0",
          capabilities: {
            svg: true,
            charts: true,
            images: { web: true, stock: false },
            interactive: true,
            three: false,
            actions: ["copyText", "resetScope"],
            externalActions: false,
          },
        },
      });
    }
    if (p === "/api/images/search") {
      const body = route.request().postDataJSON();
      onImageSearch?.(body);
      return route.fulfill({
        json: {
          images: [{
            thumbnail: TINY_PNG,
            original: TINY_PNG,
            source: "https://example.org/redis",
            credit: "example.org",
          }],
        },
      });
    }
    if (p === "/api/sessions" && route.request().method() === "POST") {
      return route.fulfill({ json: { id: "s", title: "DIL 测试" } });
    }
    const data = {
      "/api/sessions": [{ id: "s", title: "DIL 测试" }, { id: "other", title: "另一会话" }],
      "/api/sessions/other/messages": [],
      "/api/sessions/other/draft": { content: "", images: [] },
      "/api/sessions/s/messages": saved ? messages : [],
      "/api/sessions/s/draft": { content: "", images: [] },
      "/api/settings": { provider_format: "openai", model: "test", thinking_level: "medium", visual_mode: "compact" },
      "/api/profiles": [],
    };
    return route.fulfill({ json: data[p] || {} });
  });

  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText(text) { window.copied = text; return Promise.resolve(); } },
    });
    const original = window.fetch;
    window.streams = new Map();
    window.fetch = async (url, options) => {
      if (url !== "/api/chat") return original(url, options);
      const { session_id } = JSON.parse(options.body);
      return new Response(new ReadableStream({
        start(controller) {
          window.pushText = text => controller.enqueue(
            new TextEncoder().encode("data: " + JSON.stringify({ text }) + "\n\n")
          );
          window.stop = done => {
            if (done) controller.enqueue(new TextEncoder().encode("event: done\ndata: {}\n\n"));
            controller.close();
          };
          window.streams.set(session_id, { push: window.pushText, finish: window.stop });
        },
      }));
    };
  });

  await page.goto("http://localhost/");
  await page.waitForSelector(".session-open", { state: "attached" });
  return {
    save() { saved = true; },
    async reopen() {
      await page.reload();
      await page.locator(".session-open").first().evaluate(b => b.click());
      await page.waitForSelector(".message-assistant");
    },
  };
}

const REDIS_SIMULATOR_DIL = `## 交互组件：Redis Hash 编码切换

{@body const [mode,setMode] = DIL.useState("listpack")}
{@body const [count,setCount] = DIL.useState(3)}
{@body const [longValue,setLongValue] = DIL.useState(false)}
{@body const convert = count > 512 || longValue}
{@body const actualMode = convert ? "hashtable" : mode}

<box border radius="2xl" padding={3} gap={3}>
  <title size="xl">Redis Hash 内存结构模拟器</title>
  <text color="secondary" size="xs">调整数据规模，观察底层编码变化</text>

  <segmented-control
    block
    size="lg"
    value={mode}
    onChange={setMode}
    options={[
      {label:"Listpack",value:"listpack"},
      {label:"Hashtable",value:"hashtable"}
    ]}
  />

  <divider color="subtle"/>

  **模拟数据规模**

  <row justify="between">
    <text color="secondary" size="sm">Field-Value 对数量</text>
    **{count} 对**
  </row>

  <slider min={1} max={600} step={1} value={count} onChange={setCount} />

  <checkbox checked={longValue} onChange={setLongValue} lineThrough={false}>
    存在超过 64 字节的 Field 或 Value
  </checkbox>

  <divider color="subtle"/>

  <row justify="between" align="center">
    **当前底层编码**
    <badge color={convert ? "success" : "info"}>
      {convert ? "Hashtable" : "Listpack"}
    </badge>
  </row>

  {#if actualMode === "hashtable"}
    <box background="surface-secondary" radius="lg" padding={3} gap={2}>
      <title color="success" size="lg">Hashtable（Dict）</title>
      {#each ["name → Tom","age → 25","city → Tokyo","email → test@example.com"] as item,i}
        <row align="center" gap={2}>
          <box background="#DBEAFE" border={{size:1,color:"#3B82F6"}} radius="md" padding={2} width="65px" align="center">
            <text color="#1E40AF" size="xs">桶 {i}</text>
          </box>
          <icon name="arrow-right" color="secondary"/>
          <box flex="1" background="#DCFCE7" border={{size:1,color:"#16A34A"}} radius="md" padding={2}>
            <text color="#166534" size="sm">{item}</text>
          </box>
        </row>
      {/each}
    </box>
  {:else}
    <box background="surface-secondary" radius="lg" padding={3} gap={2}>
      <title color="success" size="lg">Listpack</title>
      <grid columns={2} gap={1}>
        {#each ["name","Tom","age","25","city","Tokyo"] as item,i}
          <grid-item>
            <box background={i%2===0?"#DBEAFE":"#DCFCE7"} radius="md" padding={2} align="center">
              <text color={i%2===0?"#1E40AF":"#166534"}>{item}</text>
              <caption>{i%2===0?"Field":"Value"}</caption>
            </box>
          </grid-item>
        {/each}
      </grid>
    </box>
  {/if}

  {#if convert}
    <row align="center" gap={2}>
      <icon name="alert-circle" color="success"/>
      <text color="success" weight="medium" size="sm">已触发编码转换条件</text>
    </row>
  {:else}
    <row align="center" gap={2}>
      <icon name="check-circle" color="success"/>
      <text color="success" size="sm">当前数据未触发转换条件</text>
    </row>
  {/if}

  <button block color="secondary" variant="outline" onClick={() => { setCount(3); setLongValue(false); setMode("listpack"); }}>
    <icon name="refresh-ccw" size="xs"/>
    重置模拟器
  </button>
</box>`;

module.exports = async function testDilE2E(page) {
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", e => errors.push("pageerror:" + e.message));

  // ---- Test 1: Full Redis Hash Simulator + Reactive Inline SVG + Reactive Chart + L3 Action + Anti-False-Positive ----
  const combinedReply = [
    "比较表达式 `a < b`、普通文本 a < b && List<String> 不会误触发 DIL。",
    "",
    "```jsx",
    "<box><title>普通代码块不执行</title></box>",
    "```",
    "",
    REDIS_SIMULATOR_DIL,
    "",
    "## 第二部分：组合 SVG、图表与宿主 Action",
    "",
    "{@body const [scale, setScale] = DIL.useState(40)}",
    "<box border radius=\"xl\" padding={3} gap={3}>",
    "  <title size=\"lg\">组合 SVG + 图表 + 宿主 Action</title>",
    "  <slider label=\"宽度比例\" min={20} max={100} value={scale} onChange={setScale} showValue unit=\"%\" />",
    "  <svg viewBox=\"0 0 240 60\" width=\"100%\" theme=\"ocean\" caption=\"主题色彩示例\">",
    "    <rect x=\"10\" y=\"10\" width={scale * 2} height=\"40\" rx=\"8\" fill=\"var(--accent-soft)\" stroke=\"var(--accent)\" />",
    "    <text x=\"20\" y=\"35\" font-size=\"14\" fill=\"var(--accent-ink)\">W={scale * 2}</text>",
    '    <text x="110" y="35" font-size="12">{ left, right } / {scale, scale}</text>',
    "    <script>window.pwned = true;</script>",
    "  </svg>",
    '  <svg viewbox="0 0 640 80"><text x="320" y="45" fontSize="14" textAnchor="middle">窄屏标签</text></svg>',
    "  <text>公式 \\(\\frac{x}{2}\\)</text>",
    "  <Chart type=\"bar\" title=\"动态统计\" labels={[\"A\",\"B\"]} series={[{name:\"数值\", data:[scale, 100 - scale]}]} height={200} />",
    "  <button action=\"copyText\" actionParams={{ text: `Scale=${scale}` }}>复制当前比例</button>",
    "</box>",
    "",
    "兼容旧围栏：",
    "```svg-render",
    "<svg viewBox=\"0 0 120 40\"><rect x=\"4\" y=\"4\" width=\"112\" height=\"32\" rx=\"6\" fill=\"#dcfce7\" stroke=\"#16a34a\"/><text x=\"60\" y=\"24\" text-anchor=\"middle\" font-size=\"12\">Legacy SVG</text></svg>",
    "```",
  ].join("\n");

  const messages = [
    { id: 1, role: "user", content: "测试 DIL 2.0" },
    { id: 2, role: "assistant", content: combinedReply },
  ];
  const env = await setupMockPage(page, { messages, errors });
  await page.evaluate(async () => {
    const { splitMarkdown, splitMessageBlocks } = await import("/static/render/protocol.js");
    const sample = ["😀", "<box>first</box>", "", "<text>second</text>", "段落",
      "~~~js", "<input/>", "~~~", "$$", "<text>math</text>", "$$",
      "<box>third</box>", "    <input/>", "end", "<slider/>", "tail"].join("\r\n");
    let cache = null, reused = false;
    for (let i = 1; i <= sample.length; i++) {
      const prefix = sample.slice(0, i);
      const step = splitMessageBlocks(prefix, true, cache);
      if (JSON.stringify(step.blocks) !== JSON.stringify(splitMarkdown(prefix, true))) {
        throw Error("chunk boundary mismatch at " + i);
      }
      cache = step.cache;
      reused ||= step.blocks.slice(0, step.reused).some(b => b.kind === "dil");
    }
    const final = splitMessageBlocks(sample, false, cache);
    if (!reused || final.cache || final.blocks.filter(b => b.kind === "dil").length !== 3) {
      throw Error("DIL boundary or final reconciliation failed");
    }
    const edit = sample.slice(0, sample.indexOf("tail")) + "<button>more</button>";
    if (JSON.stringify(splitMessageBlocks(edit, true, cache).blocks) !== JSON.stringify(splitMarkdown(edit, true))) {
      throw Error("cache reused after island extension");
    }
  });
  env.save();
  await env.reopen();

  const msg = page.locator(".message-assistant .message-content");
  await msg.locator(".render-dil").first().waitFor();

  // Verify prose & code block were NOT hijacked by DIL
  assert.equal(await msg.locator(".render-code").count(), 1, "JSX code fence must stay ordinary code block");
  assert.ok((await msg.locator(".render-code code").textContent()).includes("<box><title>普通代码块不执行</title></box>"));
  assert.ok((await msg.textContent()).includes("List<String>"));

  // Verify legacy svg-render still renders side-by-side
  await msg.locator(".svg-card img").waitFor();

  // Interact with Redis Hash Simulator inside first DIL Shadow DOM
  const dilHost1 = msg.locator(".render-dil .dil-card-host").nth(0);
  await dilHost1.locator(".dil-title", { hasText: "Redis Hash 内存结构模拟器" }).waitFor();
  assert.equal(await dilHost1.locator(".dil-badge").textContent(), "Listpack");
  assert.ok((await dilHost1.locator(".dil-mount").textContent()).includes("3 对"));
  assert.ok((await dilHost1.locator(".dil-mount").textContent()).includes("当前数据未触发转换条件"));

  // Click Hashtable segmented button
  await dilHost1.locator(".dil-segmented-btn", { hasText: "Hashtable" }).click();
  await dilHost1.locator(".dil-title", { hasText: "Hashtable（Dict）" }).waitFor();
  assert.equal(await dilHost1.locator(".dil-text", { hasText: /^桶 \d$/ }).count(), 4);

  // Switch back to Listpack, then drag slider to 550 -> automatic conversion to Hashtable!
  await dilHost1.locator(".dil-segmented-btn", { hasText: "Listpack" }).click();
  await dilHost1.locator(".dil-title", { hasText: "Listpack" }).waitFor();

  await dilHost1.locator("input[type='range']").evaluate(el => {
    el.value = "550";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await dilHost1.locator(".dil-badge", { hasText: "Hashtable" }).waitFor();
  assert.ok((await dilHost1.locator(".dil-mount").textContent()).includes("550 对"));
  assert.ok((await dilHost1.locator(".dil-mount").textContent()).includes("已触发编码转换条件"));

  // Click Reset button -> returns to 3, Listpack
  await dilHost1.locator(".dil-button", { hasText: "重置模拟器" }).click();
  await dilHost1.locator(".dil-badge", { hasText: "Listpack" }).waitFor();
  assert.ok((await dilHost1.locator(".dil-mount").textContent()).includes("3 对"));

  // Verify Checkbox triggers Hashtable too
  await dilHost1.locator(".dil-checkbox input[type='checkbox']").check();
  await dilHost1.locator(".dil-badge", { hasText: "Hashtable" }).waitFor();

  // Verify second DIL card: reactive SVG + theme tokens + ECharts + L3 copyText action + XSS script blocked
  const dilHost2 = msg.locator(".render-dil .dil-card-host").nth(1);
  await dilHost2.locator(".dil-svg-wrap svg rect").waitFor();
  assert.equal(await dilHost2.locator(".dil-svg-wrap").first().getAttribute("data-theme"), "ocean");
  assert.equal(await dilHost2.locator(".dil-svg-caption").first().textContent(), "主题色彩示例");
  assert.equal(await dilHost2.locator(".dil-svg-wrap svg text").nth(1).textContent(), "{ left, right } / 40");
  await page.locator('.message-assistant [aria-label="复制消息"]').first().click();
  const copiedAnswer = await page.evaluate(() => window.copied);
  assert.ok(copiedAnswer.includes("图示：主题色彩示例"));
  assert.ok(!copiedAnswer.includes("{@body"));
  const svgColors = await dilHost2.locator(".dil-svg-wrap svg rect").evaluate(el => {
    const cs = getComputedStyle(el);
    return { fill: cs.fill, stroke: cs.stroke };
  });
  assert.equal(svgColors.fill, "rgb(232, 240, 254)", "var(--accent-soft) must resolve under ocean theme");
  assert.equal(svgColors.stroke, "rgb(37, 99, 235)", "var(--accent) must resolve under ocean theme");
  assert.equal(await dilHost2.locator(".dil-svg-wrap svg rect").getAttribute("width"), "80");
  assert.equal(await dilHost2.locator(".dil-svg-wrap svg script").count(), 0, "SVG <script> must be blocked");
  assert.equal(await page.evaluate(() => window.pwned), undefined);

  // Wait for ECharts canvas inside <Chart>
  await dilHost2.locator(".dil-chart-stage canvas").waitFor();

  // Drag scale slider to 75 -> reactive SVG rect width updates to 150 + copyText copies Scale=75
  await dilHost2.locator("input[type='range']").evaluate(el => {
    el.value = "75";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForFunction(() => {
    const hosts = document.querySelectorAll(".render-dil .dil-card-host");
    const rect = hosts[1]?.shadowRoot?.querySelector(".dil-svg-wrap svg rect");
    return rect?.getAttribute("width") === "150";
  });
  await dilHost2.locator(".dil-button", { hasText: "复制当前比例" }).click();
  assert.equal(await page.evaluate(() => window.copied), "Scale=75");
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 820 });
  await dilHost2.locator(".katex .mfrac").waitFor();
  const wideFigure = dilHost2.locator(".dil-svg-viewport").nth(1);
  await wideFigure.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await wideFigure.evaluate(container => {
    const label = container.querySelector("text");
    return container.scrollWidth <= container.clientWidth && label.getAttribute("text-anchor") === "middle"
      && parseFloat(getComputedStyle(label).fontSize) * label.getScreenCTM().a > 10
      && document.documentElement.scrollWidth <= innerWidth;
  }));
  await dilHost2.locator(".dil-svg-zoom").first().click();
  const zoomed = page.locator(".diagram-viewer[open] svg");
  assert.ok(await zoomed.evaluate(svg => svg.clientWidth > svg.parentElement.clientWidth));
  await page.keyboard.press("Escape");
  if (viewport) await page.setViewportSize(viewport);
  if (viewport?.width > 1000) await dilHost2.locator(".dil-svg-viewport[tabindex='0']").waitFor({ state: "detached" });

  const sizing = await page.evaluate(async () => {
    const { createDomAdapter } = await import("/static/dil/components.js");
    const { createTransactionalDilController } = await import("/static/dil/renderer.js");
    const { createDilRuntime } = await import("/static/dil/runtime.js");
    const host = document.body.appendChild(document.createElement("div"));
    host.style.width = "740px";
    const root = host.attachShadow({mode:"open"});
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(await (await fetch("/static/dil/theme.css")).text());
    root.adoptedStyleSheets = [sheet];
    const runtime = createDilRuntime();
    const ctrl = createTransactionalDilController({
      runtime, blockId:"sizing", mountContainer:root, adapter:createDomAdapter({runtime}),
    });
    const start = '<svg viewBox="0 0 240 80" font-weight="400"><rect width="240" height="80" tone="blue"/>';
    const source = start + '<text x="120" y="40" center>输入</text></svg>';
    const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    ctrl.update(start, {streaming:true});
    const svg = root.querySelector("svg");
    const initial = svg.clientWidth;
    ctrl.update(source, {streaming:true});
    await settle();
    ctrl.update(source);
    await settle();
    const label = svg.querySelector("text");
    const px = parseFloat(getComputedStyle(label).fontSize) * label.getScreenCTM().a;
    const result = {
      stable: svg === root.querySelector("svg") && initial === svg.clientWidth,
      readable: px >= 15 && px <= 21,
      weight: getComputedStyle(label).fontWeight,
    };
    host.style.width = "260px";
    await settle();
    result.narrow = svg.clientWidth >= 230 && svg.clientWidth <= svg.parentElement.clientWidth;
    host.style.width = "740px";
    ctrl.update(source.replace("240 80", "640 80"));
    await settle();
    result.expanded = root.querySelector("svg").clientWidth > 600;
    ctrl.destroy();
    runtime.destroy();
    host.remove();
    return result;
  });
  assert.deepEqual(sizing, {stable:true, readable:true, weight:"400", narrow:true, expanded:true});

  const checks = await page.evaluate(async () => {
    const { createDomAdapter } = await import("/static/dil/components.js");
    const { createTransactionalDilController } = await import("/static/dil/renderer.js");
    const { createDilRuntime } = await import("/static/dil/runtime.js");
    const host = document.body.appendChild(document.createElement("div"));
    const root = host.attachShadow({ mode: "open" });
    const runtime = createDilRuntime();
    if (runtime.capabilities.images.stock !== false || runtime.capabilities.images.web !== true) {
      throw Error("DIL runtime did not inherit the negotiated capabilities");
    }
    const ctrl = createTransactionalDilController({
      runtime, blockId: "extra", mountContainer: root, adapter: createDomAdapter({ runtime }),
    });
    const diagram = '<svg width="360" height="180"><defs><linearGradient id="paint">' +
      '<stop offset="0" stop-color="red"/></linearGradient></defs>' +
      '<rect width="100" height="100" fill="url(#paint)"/><text>A &amp; B</text></svg>';
    const base = '<box><input/><slider/><checkbox/>' + diagram + diagram;
    const chart = series => '<card><Chart type="line" labels={["A","B"]} series={' + series + '}/></card></box>';
    ctrl.update(base, { streaming: true, phase: "drawing" });
    const [field, slider, checkbox] = root.querySelectorAll("input");
    checkbox.click();
    slider.value = "73";
    slider.dispatchEvent(new Event("input"));
    field.focus();
    field.value = "中文测试";
    field.dispatchEvent(new Event("input"));
    field.setSelectionRange(1, 2);
    const single = '[{name:"a",data:[1,2]}]';
    const draw = async series => {
      ctrl.update(base + chart(series));
      await new Promise(resolve => requestAnimationFrame(resolve));
      return root.querySelector(".dil-chart").__chart;
    };
    const initial = await draw('[{name:"a",data:[1,2]},{name:"b",data:[3,4]}]');
    const reduced = await draw(single);
    const seriesCount = reduced.getOption().series.filter(Boolean).length;
    await draw("[]");
    const recovered = await draw(single);
    const diagrams = [...root.querySelectorAll("svg")];
    const result = {
      focus: root.activeElement === field && field.selectionStart === 1 && field.selectionEnd === 2,
      controls: [field.value, slider.value, checkbox.checked],
      references: diagrams.length === 2 && new Set(diagrams.map(svg => svg.querySelector("linearGradient").id)).size === 2 &&
        diagrams.every(svg => svg.querySelector("rect").getAttribute("fill") ===
          "url(#" + svg.querySelector("linearGradient").id + ")" &&
          svg.getAttribute("viewBox") === "0 0 360 180" && svg.querySelector("text").textContent === "A & B"),
      seriesCount, reused: initial === reduced, recovered: initial.isDisposed() && !!recovered,
    };
    ctrl.update("<box/>");
    result.disposed = recovered.isDisposed();
    const controls = '<box><input key="dup"/><input key="dup"/><select options={[1,2]}/>' +
      '<input type="number" min={1} max={9} step={2}/><slider min={0} max={10} showValue/></box>';
    ctrl.update(controls, { streaming: true });
    const [a,b,num,range] = root.querySelectorAll("input");
    const select = root.querySelector("select");
    a.value = "one";
    a.dispatchEvent(new Event("input"));
    b.value = "two";
    b.dispatchEvent(new Event("input"));
    range.value = "8";
    range.dispatchEvent(new Event("input"));
    select.selectedIndex = 1;
    select.dispatchEvent(new Event("change"));
    ctrl.update(controls);
    result.duplicate = [a.isConnected, b.isConnected, a.value, b.value, num.min, num.max, num.step];
    runtime.resetScope();
    result.reset = [a.value, b.value, select.selectedIndex, range.value];
    ctrl.update('{@body const [n,setN] = DIL.useState(1)}<select options={[1,2]} value={n} onChange={setN}/><text>{n + 1}</text>');
    const typed = root.querySelector("select");
    typed.selectedIndex = 1;
    typed.dispatchEvent(new Event("change"));
    result.numeric = root.querySelector(".dil-text").textContent;
    const theme = document.createElement("style");
    theme.textContent = await (await fetch("/static/dil/theme.css")).text();
    ctrl.update('<card padding="lg"><col gap="md"><text color="muted">说明</text><divider /><text weight="normal">正文</text></col></card>');
    root.append(theme);
    const [firstLine, secondLine] = root.querySelectorAll(".dil-text");
    result.cardSpacing = [getComputedStyle(root.querySelector(".dil-card")).paddingLeft,
      Math.round(secondLine.getBoundingClientRect().top - firstLine.getBoundingClientRect().top)];
    result.textWeights = [...root.querySelectorAll(".dil-text")].map(el => getComputedStyle(el).fontWeight);
    const paletteSvg = '<svg viewBox="0 0 240 80"><rect width="80" height="60" tone="blue"/>' +
      '<text x="10" y="30">A</text>' +
      '<line x1="90" y1="10" x2="220" y2="10" stroke="var(--svg-blue-accent)"/>' +
      '<path d="M90 40H220" arrow="blue"/></svg>';
    function paints(svg) {
      const style = selector => getComputedStyle(svg.querySelector(selector));
      return [style("rect").fill, style("rect").stroke, style("text").fill, style("line").stroke,
        style(":scope > path").stroke, style('marker[id$="dil-arrow-blue"] path').stroke];
    }
    const background = document.body.style.backgroundColor;
    const explanation = "补充说明：此处只展示各部分之间的关系。";
    ctrl.update('<svg viewBox="0 0 300 100"><rect tone="neutral" width="120" height="42"/>' +
      '<text x="10" y="24">A</text><text x="10" y="86" muted>'+explanation+'</text></svg>');
    root.append(theme);
    const disclosure = root.querySelector(".dil-svg-explanation");
    result.figureNotes = [getComputedStyle(root.querySelector("svg text")).fill, !disclosure.hidden && !disclosure.open];
    disclosure.querySelector("summary").click();
    result.figureNotes.push(disclosure.open && disclosure.textContent.includes(explanation));
    const labeledBox = tone => '<svg viewBox="0 0 240 80"><g transform="translate(5 0)">' +
      '<rect width="120" height="60" tone="' + tone + '"/><text x="10" y="20">A</text>' +
      '<text x="10" y="42" muted>B</text><text x="60" y="42" fill="#123456">C</text>' +
      '<text x="180" y="20">D</text></g></svg>';
    const inks = () => Array.from(root.querySelectorAll("svg g[transform] text"), t => t.style.fill);
    ctrl.update(labeledBox("green"));
    result.figureNotes.push(root.querySelector(".dil-svg-explanation").hidden);
    result.labelInks = [inks()];
    ctrl.update(labeledBox("purple"));
    result.labelInks.push(inks());
    result.tones = [];
    try {
      for (const color of ["white", "black"]) {
        document.body.style.backgroundColor = color;
        ctrl.update(paletteSvg);
        root.append(theme);
        const inline = paints(root.querySelector("svg"));
        root.querySelector(".dil-svg-zoom").click();
        const dialog = document.querySelector("dialog.diagram-viewer[open]");
        const enlarged = paints(dialog.querySelector("svg"));
        dialog.close();
        result.tones.push([inline, inline.every((v, i) => v === enlarged[i])]);
        ctrl.update("<text>下一张图</text>");
      }
    } finally {
      document.body.style.backgroundColor = background;
      theme.remove();
    }
    // Built-in open arrowheads, missing-marker self-healing, custom-marker precedence, and clean theme default.
    ctrl.update(
      '<svg viewBox="0 0 560 120" width="100%" caption="内置箭头与缺失引用自愈">' +
      '  <rect x="20" y="28" width="150" height="54" rx="8" fill="var(--svg-neutral-fill)" stroke="var(--svg-neutral-stroke)"/>' +
      '  <text x="95" y="55" text-anchor="middle" dominant-baseline="central" font-size="17" fill="var(--ink)">Key</text>' +
      '  <text x="95" y="76" text-anchor="middle" dominant-baseline="central" font-size="13" fill="var(--ink)">user:1001</text>' +
      '  <g font-size="13" fill="var(--soft)"><text x="4" y="55">16–19</text></g>' +
      '  <rect x="220" y="92" width="200" height="16" rx="8" fill="var(--surface-subtle)"/>' +
      '  <rect x="220" y="92" width="90" height="16" rx="8" fill="var(--svg-neutral-fill)"/>' +
      '  <path d="M170 55 H220" stroke="var(--svg-line)" marker-end="url(#dil-arrow)"/>' +
      '  <path d="M340 55 H420" stroke="var(--svg-line)" marker-end="url(#missing-from-other-svg)"/>' +
      '</svg>' +
      '<svg viewBox="0 0 240 80" width="100%">' +
      '  <defs><marker id="dil-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 Z" fill="#dc2626" data-custom="1"/></marker></defs>' +
      '  <line x1="20" y1="40" x2="200" y2="40" stroke="var(--svg-line)" marker-end="url(#dil-arrow)"/>' +
      '</svg>'
    );
    await new Promise(resolve => requestAnimationFrame(resolve));
    const svgWraps = [...root.querySelectorAll(".dil-svg-wrap")];
    const [svg1, svg2] = svgWraps.map(w => w.querySelector("svg"));
    const [p1, p2] = svg1.querySelectorAll(":scope > path");
    const m1 = p1.getAttribute("marker-end")?.match(/^url\(#([^)]+)\)$/)?.[1];
    const m2 = p2.getAttribute("marker-end")?.match(/^url\(#([^)]+)\)$/)?.[1];
    const [t1, t2] = svg1.querySelectorAll(":scope > text");
    const gutterLabel = svg1.querySelector("g > text");
    const expandedVbX = Number(svg1.getAttribute("viewBox")?.split(/\s+/)[0]);
    const overlayBar = svg1.querySelectorAll(":scope > rect")[2];
    const customLine = svg2.querySelector("line");
    const customRef = customLine.getAttribute("marker-end")?.match(/^url\(#([^)]+)\)$/)?.[1];
    const customTarget = customRef ? svg2.querySelector(`[id="${CSS.escape(customRef)}"]`) : null;
    result.svgPreset = {
      theme: svgWraps[0].dataset.theme,
      builtinResolved: Boolean(m1 && svg1.querySelector(`[id="${CSS.escape(m1)}"]`)),
      healedMissing: Boolean(m2 && m2 === m1),
      balancedClipped: Boolean(t1.getAttribute("transform")?.startsWith("translate(0 -") && t1.getAttribute("transform") === t2.getAttribute("transform")),
      gutterCleared: Boolean(gutterLabel?.dataset.dilMoved === "left-gutter" && expandedVbX < 0),
      barClarified: Boolean(overlayBar?.style.fill === "var(--svg-neutral-accent)"),
      customWins: Boolean(customTarget && customTarget.querySelector("path")?.getAttribute("fill") === "#dc2626"),
      captionText: svgWraps[0].querySelector(".dil-svg-caption")?.textContent,
    };
    const repeated = '{@body const [pos,setPos]=DIL.useState(0)}' +
      '<button onClick={() => setPos(1)}>切换</button>' +
      '<svg viewBox="0 0 360 120" strokeLinecap="butt">' +
      '<g stroke="red">{#each [1,2] as n, i}<line x1={20+i*60} x2={55+i*60} y1="25" y2="25"/>{/each}</g>' +
      '<path d="M20 30 V60 H120" markerEnd="url(#dil-arrow)"/>' +
      '<g stroke="blue" fill="none" strokeWidth="3"><path d="M20 70 H100" markerEnd="url(#dil-arrow)"/></g>' +
      '<rect x="180" y="16" width="60" height="32" tone="neutral"/>' +
      '<rect x="260" y="16" width="60" height="32" tone="blue" focus/>' +
      '<text x={20+pos*60} y="100" textAnchor="middle">{pos}</text>' +
      '<text x="210" y="100" heading>主标题</text>' +
      '<text x="290" y="100" muted>辅助</text></svg>';
    ctrl.update(repeated, {streaming:true});
    const advance = root.querySelector("button");
    advance.click();
    ctrl.update(repeated + '<text>阶段 {pos}</text>');
    const scene = root.querySelector("svg");
    const edge = scene.querySelector(":scope > path");
    const styled = getComputedStyle(scene.querySelector("g > path"));
    const [plainRect, focusRect] = scene.querySelectorAll("rect");
    const [, headingText, mutedText] = scene.querySelectorAll("text");
    result.repeated = {
      cap: getComputedStyle(scene).strokeLinecap,
      width: getComputedStyle(scene.querySelector("line")).strokeWidth,
      borders: [getComputedStyle(plainRect).strokeWidth, getComputedStyle(focusRect).strokeWidth],
      typeHierarchy: [
        headingText.getAttribute("font-size"),
        headingText.getAttribute("font-weight"),
        getComputedStyle(mutedText).fontWeight,
      ],
      coords: [...scene.querySelectorAll("line")].map(line => line.getAttribute("x1")),
      arrow: [edge.getAttribute("stroke"), edge.getAttribute("fill")],
      inherited: [styled.stroke, styled.strokeWidth],
      label: [scene.querySelector("text").getAttribute("x"), root.querySelector(".dil-text").textContent],
      retained: root.querySelector("button") === advance,
    };
    host.style.width = "400px";
    ctrl.update('<svg viewBox="0 0 400 120" width="400" height="120"><g fontSize="14">' +
      '<rect width="180" height="90" fill="var(--svg-orange-fill)" stroke="var(--svg-orange-stroke)"/>' +
      '<text x="20" y="45">Label</text>' +
      '<rect x="200" width="180" height="90" fill="var(--svg-unknown-fill)" stroke="var(--svg-unknown-stroke)"/>' +
      '</g></svg>');
    const figure = root.querySelector("svg");
    for (const [name, value] of Object.entries({
      "--svg-orange-fill":"#fff1e6", "--svg-orange-stroke":"#ea781c",
      "--svg-neutral-fill":"#edf0f3", "--svg-neutral-stroke":"#6e7787",
    })) figure.style.setProperty(name, value);
    await new Promise(resolve => requestAnimationFrame(resolve));
    await new Promise(resolve => requestAnimationFrame(resolve));
    result.palette = [...figure.querySelectorAll("rect")].map(rect => getComputedStyle(rect).fill);
    result.enlarged = parseFloat(getComputedStyle(figure.querySelector("text")).fontSize) > 14;
    ctrl.update('<svg viewBox="0 0 960 240"><g font-size="17" text-anchor="middle" dominant-baseline="central">' +
      '<rect x="380" y="60" width="200" height="110"/>' +
      '<text x="480" y="32" font-size="23">Heading</text>' +
      '<text x="480" y="92">Label</text><text x="480" y="138">012345678901234567890123</text>' +
      '</g></svg>');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const [heading, normal, long] = root.querySelectorAll("svg text");
    const pixels = el => parseFloat(getComputedStyle(el).fontSize) * el.getScreenCTM().a;
    const frame = root.querySelector("svg rect").getBoundingClientRect();
    const last = long.getBoundingClientRect();
    result.readable = pixels(heading) >= 10 && pixels(normal) >= 12 &&
      root.querySelector("svg").clientWidth <= host.clientWidth &&
      last.left > frame.left && last.right < frame.right && last.top > normal.getBoundingClientRect().bottom;
    host.style.width = "240px";
    const nodeLabel = value => '<svg viewBox="0 0 240 100" width="240" height="100">' +
      '<rect x="20" y="10" width="200" height="80"/>' +
      '<text x="120" y="50" textAnchor="middle" dominantBaseline="central" fontSize="18">' +
      value + '</text></svg>';
    ctrl.update(nodeLabel("状态说明：processing items"));
    await new Promise(resolve => requestAnimationFrame(resolve));
    await new Promise(resolve => requestAnimationFrame(resolve));
    result.wrapped = root.querySelectorAll("text tspan").length;
    ctrl.update(nodeLabel("结束"));
    await new Promise(resolve => requestAnimationFrame(resolve));
    result.afterWrap = root.querySelector("text").textContent;
    host.style.removeProperty("width");
    const source = '{@body const [choice,choose]=DIL.useState("a")}' +
      '<box border radius padding={12} gap={10}><segmented-control value={choice} onChange={choose}>' +
      '<button value="a">A</button><button value="b">B</button></segmented-control>' +
      '<checkbox label="确认"/><text><strong>选择</strong>：`{choice}`</text>' +
      '<card>\n    <b>说明</b>\n    <br />\n    结果 `{JSON.stringify(choice)}`\n</card>' +
      '<svg viewBox="0 0 320 120"><text x="12" y="35">{choice}</text>' +
      '<rect x="0" y="0" width="90" height="50" fill="white"/>' +
      '<text x="20" y="75">label one</text><text x="60" y="76">label two</text></svg>';
    ctrl.update(source, {streaming:true});
    root.querySelectorAll(".dil-segmented-btn")[1].click();
    ctrl.update(source + "</box>");
    await new Promise(resolve => requestAnimationFrame(resolve));
    const boxes = [...root.querySelectorAll("svg > text")].map(el=>el.getBoundingClientRect()).filter(b=>b.width);
    const outerBox = root.querySelector(".dil-box");
    result.bindings = {
      label:root.querySelector(".dil-checkbox-label").textContent,
      code:[...root.querySelectorAll(".dil-md code")].map(el=>el.textContent),
      emphasis:root.querySelectorAll(".dil-md strong").length,
      note:root.querySelector(".dil-svg-notes")?.textContent,
      separated:boxes.length === 2 && (boxes[0].bottom <= boxes[1].top || boxes[1].bottom <= boxes[0].top),
      boxStyle:[outerBox.style.borderRadius, outerBox.style.padding, outerBox.style.gap],
    };
    const { createDilBlock } = await import("/static/dil/components.js?v=dil-29");
    const blockRenderer = createDilBlock();
    document.body.append(blockRenderer.element);
    blockRenderer.update({
      start: 0,
      phase: "final",
      streaming: false,
      dilRuntime: runtime,
      source:
        '{@body const [enabled, setEnabled] = DIL.useState(false)}\n' +
        '{@body const [stepIdx, setStepIdx] = DIL.useState(1)}\n' +
        '{@body const [viewMode, setViewMode] = DIL.useState("standard")}\n' +
        '<card border variant="flat" padding="lg" gap="md">' +
        '  <row justify="between" align="center"><title size="md">默认设计语言</title><badge color="success">推荐默认</badge></row>' +
        '  <switch label="开启自动缓存" description="命中时跳过上游请求" checked={enabled} onChange={setEnabled} color="success" />' +
        '  <text>{enabled ? "开关已开" : "开关已关"}</text>' +
        '  <radio-group label="选择展示模式" value={viewMode} onChange={setViewMode} options={[{label:"标准模式",value:"standard"},{label:"紧凑模式",value:"compact"},{label:"详细模式",value:"detail"}]} />' +
        '  <caption id="mode-out">当前选择: {viewMode}</caption>' +
        '  <steps current={stepIdx} onChange={setStepIdx} color="info">' +
        '    <step title="安装依赖" description="运行 pip install" meta="1 min" />' +
        '    <step title="配置密钥" meta="2 min"><badge color="info">进行中</badge></step>' +
        '    <step title="验证失败项" status="error" description="端口被占用" />' +
        '    <step title="上线发布" />' +
        '  </steps>' +
        '  <steps direction="horizontal" current={1}>' +
        '    <step title="准备" />' +
        '    <step title="运行" />' +
        '  </steps>' +
        '  <WebApp title="沙箱测试" height={200}>' +
        '    <div id="box">Init</div>' +
        '    <script>document.getElementById("box").textContent = "Ready";</script>' +
        '  </WebApp>' +
        '  <grid columns={2} gap={12}>' +
        '    <card tone="neutral"><title size="xl">Aa</title><text size="sm" color="secondary">简洁排版</text><title size="md">清晰的信息层级</title></card>' +
        '    <card tone="info"><icon name="git-branch" size="xl" color="info"/><text size="sm" color="info">模块化</text><title size="md" color="info">卡片与分组布局</title></card>' +
        '    <card tone="success"><icon name="mouse-pointer-click" size="xl" color="success"/><text size="sm" color="success">交互优先</text><title size="md" color="success">即时反馈</title></card>' +
        '    <card tone="purple"><icon name="alert-triangle" size="xl" color="purple"/><text size="sm" color="purple">适度装饰</text><title size="md" color="purple">克制的视觉效果</title></card>' +
        '  </grid>' +
        '</card>',
    });
    const styledRoot = blockRenderer.element.shadowRoot;
    for (let i = 0; i < 40 && !styledRoot.querySelector('.dil-icon[data-name="git-branch"]'); i++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    for (let i = 0; i < 60 && !styledRoot.querySelector('.dil-webapp iframe[sandbox="allow-scripts"]'); i++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const webAppFrame = styledRoot.querySelector('.dil-webapp iframe[sandbox="allow-scripts"]');
    const webAppTitle = styledRoot.querySelector('.dil-webapp-title')?.textContent;
    const sw = styledRoot.querySelector(".dil-switch");
    const swInput = styledRoot.querySelector(".dil-switch-input");
    const beforeSw = swInput.getAttribute("aria-checked");
    sw.click();
    const afterSw = swInput.getAttribute("aria-checked");
    const swText = styledRoot.querySelector(".dil-card > .dil-text")?.textContent;
    const [vSteps, hSteps] = styledRoot.querySelectorAll(".dil-steps");
    const stepStatusesBefore = [...vSteps.querySelectorAll(".dil-step")].map(s => s.dataset.status);
    const stepMeta = vSteps.querySelectorAll(".dil-step-meta")[0]?.textContent;
    const stepBodyBadge = vSteps.querySelectorAll(".dil-step-body")[1]?.textContent;
    vSteps.querySelectorAll(".dil-step-head")[3].click();
    const stepStatusesAfter = [...vSteps.querySelectorAll(".dil-step")].map(s => s.dataset.status);
    const radioItems = styledRoot.querySelectorAll(".dil-radio-item");
    const radioBefore = styledRoot.querySelector(".dil-caption")?.textContent;
    radioItems[1].click();
    const radioAfter = styledRoot.querySelector(".dil-caption")?.textContent;
    const radioChecked = radioItems[1].classList.contains("is-checked") && !radioItems[0].classList.contains("is-checked");
    const headerRow = styledRoot.querySelector(".dil-row");
    const purpleCard = styledRoot.querySelector('.dil-card[data-tone="purple"]');
    const badgeEl = styledRoot.querySelector(".dil-row > .dil-badge");
    const gitIcon = styledRoot.querySelector('.dil-icon[data-name="git-branch"]');
    const aliasIcon = styledRoot.querySelector('.dil-icon[data-name="alert-triangle"]');
    const outerCard = styledRoot.querySelector(".dil-card");
    result.cardGrid = {
      tones: [...styledRoot.querySelectorAll(".dil-card[data-tone]")].map(c => c.dataset.tone),
      rowFullWidth: headerRow.style.width === "100%" && headerRow.style.justifyContent === "space-between",
      badgeCentered: getComputedStyle(badgeEl).alignSelf === "center",
      flatBorderKept: getComputedStyle(outerCard).borderTopColor !== "rgba(0, 0, 0, 0)" && outerCard.style.padding === "10px" && outerCard.style.gap === "10px",
      purpleBg: getComputedStyle(purpleCard).backgroundColor === "rgb(247, 243, 252)",
      purpleBorderless: getComputedStyle(purpleCard).borderTopColor === "rgba(0, 0, 0, 0)",
      fullLucideLoaded: getComputedStyle(gitIcon).getPropertyValue("--icon").includes("data:image/svg+xml"),
      aliasResolved: getComputedStyle(aliasIcon).getPropertyValue("--icon").includes("data:image/svg+xml"),
      switchToggled: beforeSw === "false" && afterSw === "true" && sw.classList.contains("is-checked") && swText === "开关已开",
      stepsValid: JSON.stringify(stepStatusesBefore) === JSON.stringify(["done", "active", "error", "pending"]) &&
        JSON.stringify(stepStatusesAfter) === JSON.stringify(["done", "done", "error", "active"]) &&
        stepMeta === "1 min" && stepBodyBadge === "进行中" &&
        hSteps.dataset.direction === "horizontal" &&
        vSteps.classList.contains("is-interactive"),
      radioValid: radioItems.length === 3 && radioBefore === "当前选择: standard" &&
        radioAfter === "当前选择: compact" && radioChecked,
      webAppValid: Boolean(webAppFrame && webAppFrame.getAttribute("srcdoc")?.includes('textContent = "Ready"')) &&
        webAppTitle === "沙箱测试",
    };
    blockRenderer.destroy();
    blockRenderer.element.remove();
    ctrl.destroy();
    runtime.destroy();
    host.remove();
    return result;
  });
  assert.deepEqual(checks, {
    labelInks: [["var(--svg-green-ink)", "", "", ""], ["var(--svg-purple-ink)", "", "", ""]],
    figureNotes: ["rgb(17, 24, 39)", true, true, true],
    tones: [
      [["rgb(232, 241, 255)", "rgb(59, 130, 246)", "rgb(17, 24, 39)", "rgb(37, 99, 235)",
        "rgb(37, 99, 235)", "rgb(37, 99, 235)"], true],
      [["rgb(27, 44, 71)", "rgb(59, 130, 246)", "rgb(243, 244, 246)", "rgb(96, 165, 250)",
        "rgb(96, 165, 250)", "rgb(96, 165, 250)"], true],
    ],
    palette: ["rgb(255, 241, 230)", "rgb(237, 240, 243)"], enlarged: true, readable: true,
    wrapped: 2, afterWrap: "结束",
    repeated: {cap:"butt", width:"1.5px", borders:["1.45px","1.8px"], typeHierarchy:["18","600","400"],
      coords:["20","80"], arrow:["var(--svg-arrow)","none"],
      inherited:["rgb(0, 0, 255)","3px"], label:["80","阶段 1"], retained:true},
    bindings: {label:"确认", code:["b",'"b"'], emphasis:2, note:"b", separated:true, boxStyle:["12px","12px","10px"]},
    cardGrid: {tones:["neutral","info","success","purple"], rowFullWidth:true, badgeCentered:true, flatBorderKept:true, purpleBg:true, purpleBorderless:true, fullLucideLoaded:true, aliasResolved:true, switchToggled:true, stepsValid:true, radioValid:true, webAppValid:true},
    focus: true, controls: ["中文测试", "73", true], references: true,
    seriesCount: 1, reused: true, recovered: true, disposed: true,
    duplicate: [true,true,"one","two","1","9","2"], reset: ["","",0,"0"], numeric: "3",
    textWeights: ["500", "400"],
    cardSpacing: ["10px", 40],
    svgPreset: {
      theme: "clean",
      builtinResolved: true,
      healedMissing: true,
      balancedClipped: true,
      gutterCleared: true,
      barClarified: true,
      customWins: true,
      captionText: "内置箭头与缺失引用自愈",
    },
  });

  // ---- Test 2: Live Streaming Compilation + Mid-Stream State Preservation (100%) + Early AsyncImage Fetch ----
  const imageRequestsDuringStream = [];
  const streamPage = await page.context().browser().newPage();
  streamPage.setDefaultTimeout(8000);
  streamPage.on("pageerror", e => errors.push("streamPageError:" + e.message));

  let streamDone = false;
  const streamChunk1 =
    `{@body const [val, setVal] = DIL.useState(20)}\n` +
    `<box border radius="lg" padding={3} gap={2}>\n` +
    `  <title>流式实时交互</title>\n` +
    `  <slider min={0} max={100} value={val} onChange={setVal} showValue />\n` +
    `  <AsyncImage query="Redis architecture diagram" type="web" title="架构图" />\n`;
  const streamChunk2 =
    `{@body const high = val >= 80}\n` +
    `  {#if high}<badge color="success">高水位 {val}</badge>{:else}<badge color="info">正常 {val}</badge>{/if}\n` +
    `</box>\n`;
  const streamMessages = [
    { id: 10, role: "user", content: "流式测试" },
    { id: 11, role: "assistant", content: streamChunk1 + streamChunk2 },
  ];
  const streamEnv = await setupMockPage(streamPage, {
    messages: streamMessages,
    errors,
    onImageSearch(body) {
      imageRequestsDuringStream.push({ query: body.query, beforeDone: !streamDone });
    },
  });

  await streamPage.fill("#message-input", "流式测试");
  await streamPage.click("#send-button");
  await streamPage.waitForFunction(() => typeof window.pushText === "function");
  const composer = streamPage.locator("#message-input");
  await composer.fill("下一条消息");
  await composer.press("Enter");
  assert.equal(await composer.inputValue(), "下一条消息\n");
  assert.equal(await streamPage.getAttribute("#send-button", "aria-label"), "停止生成");
  await streamPage.selectOption("#quick-thinking", "high");
  await streamPage.click("#open-settings");
  await streamPage.locator("#settings[open]").waitFor();
  await streamPage.keyboard.press("Escape");

  // Push chunk 1: @body + <slider> + <AsyncImage> while outer <box> is still UNCLOSED!
  await streamPage.evaluate(chunk => window.pushText(chunk), streamChunk1);

  const sHost = streamPage.locator(".message-assistant .render-dil .dil-card-host").first();
  await sHost.locator("input[type='range']").waitFor();
  await sHost.locator(".dil-image-frame img").waitFor();

  // Verify AsyncImage fetched BEFORE stream finished!
  assert.ok(
    imageRequestsDuringStream.some(r => r.query === "Redis architecture diagram" && r.beforeDone),
    "AsyncImage MUST fire during streaming before stream ends"
  );

  // Tag the live slider DOM element and drag it to 88 MID-STREAM!
  await sHost.locator("input[type='range']").evaluate(el => {
    el.__marker = "original-slider";
    el.value = "88";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

  // Now push chunk 2 (adding derived state + {#if} below) and finish stream!
  await streamPage.evaluate(chunk => window.pushText(chunk), streamChunk2);
  await sHost.locator(".dil-badge", { hasText: "高水位 88" }).waitFor();

  streamDone = true;
  streamEnv.save();
  await streamPage.evaluate(() => window.stop(true));
  await streamPage.waitForFunction(() => !document.querySelector(".message-assistant.is-streaming"));
  assert.equal(await composer.inputValue(), "下一条消息\n");

  // Assert 100% state preservation + exact DOM element reuse + custom slider fill pct!
  const preserved = await sHost.locator("input[type='range']").evaluate(el => ({
    value: el.value,
    pct: el.style.getPropertyValue("--dil-slider-pct"),
    reused: el.__marker === "original-slider",
  }));
  assert.equal(preserved.value, "88", "slider state MUST survive streaming updates and final commit");
  assert.equal(preserved.pct, "88%", "slider progress fill CSS var MUST match current value");
  assert.equal(preserved.reused, true, "slider DOM node MUST be reused across streaming updates");
  assert.equal(await sHost.locator(".dil-badge").textContent(), "高水位 88");

  const metrics = await streamPage.evaluate(() => window.__dilMetrics?.());
  assert.ok(metrics, "telemetry snapshot must exist");
  assert.ok(metrics.statePreservationAttempts > 0);
  assert.equal(metrics.statePreservationRate, 1);

  await streamPage.close();

  // Script-free WebApp content must survive the preview -> final -> replay path.
  const staticPage = await page.context().browser().newPage();
  staticPage.setDefaultTimeout(6000);
  staticPage.on("pageerror", e => errors.push(e.message));
  const opening = '<WebApp title="静态说明"><style>main{color:#123456}</style><main>静态正文</main>';
  const closing = '</WebApp>\n\n后续正文';
  const staticEnv = await setupMockPage(staticPage, {errors, messages: [
    {id:1, role:"user", content:"展示说明"},
    {id:2, role:"assistant", reply_to:1, content:opening + closing},
  ]});
  await staticPage.fill("#message-input", "展示说明");
  await staticPage.click("#send-button");
  await staticPage.waitForFunction(() => window.pushText);
  await staticPage.evaluate(chunk => pushText(chunk), opening);
  await staticPage.frameLocator(".dil-webapp iframe[data-preview]").getByText("静态正文").waitFor();
  staticEnv.save();
  await staticPage.evaluate(chunk => { pushText(chunk); window.stop(true); }, closing);
  await staticPage.locator(".is-streaming").waitFor({state:"detached"});
  for (const replay of [false, true]) {
    if (replay) await staticEnv.reopen();
    const main = staticPage.frameLocator('.dil-webapp iframe[title="静态页面"][sandbox="allow-scripts"]').locator("main");
    assert.equal(await main.textContent(), "静态正文");
    assert.equal(await main.evaluate(el => getComputedStyle(el).color), "rgb(18, 52, 86)");
    await staticPage.getByText("后续正文").waitFor();
    assert.equal(await staticPage.locator(".app-card.failed").count(), 0);
  }
  await staticPage.close();

  const switchPage = await page.context().browser().newPage();
  await setupMockPage(switchPage, { errors });
  const open = async title => {
    await switchPage.locator(".session-open").filter({ hasText: title }).evaluate(button => button.click());
    await switchPage.waitForFunction(name => document.querySelector("#current-title").textContent === name &&
      !document.querySelector("#message-input").disabled, title);
  };
  const input = switchPage.locator("#message-input");
  const send = async text => {
    await input.fill(text);
    await switchPage.click("#send-button");
    await switchPage.locator("#send-button.is-stop").waitFor();
  };
  await open("DIL 测试");
  await send("第一条");
  await input.fill("第一份草稿");
  await open("另一会话");
  assert.equal(await switchPage.locator("#send-button.is-stop").count(), 0);
  await send("第二条");
  await switchPage.evaluate(() => {
    window.streams.get("s").push("后台进度");
    window.streams.get("other").push("当前进度");
  });
  const live = switchPage.locator(".message-assistant.is-streaming .message-content");
  await live.filter({ hasText: "当前进度" }).waitFor();
  await open("DIL 测试");
  await live.filter({ hasText: "后台进度" }).waitFor();
  assert.equal(await input.inputValue(), "第一份草稿");
  await switchPage.evaluate(() => {
    window.streams.get("other").finish(true);
    window.streams.get("s").push("继续");
  });
  await live.filter({ hasText: "后台进度继续" }).waitFor();
  await switchPage.locator(".session-open").filter({ hasText: "另一会话" })
    .locator(".session-meta").filter({ hasText: "正在生成" }).waitFor({ state: "detached" });
  assert.equal(await switchPage.getAttribute("#send-button", "aria-label"), "停止生成");
  await switchPage.evaluate(() => window.streams.get("s").finish(true));
  await live.waitFor({ state: "detached" });
  await switchPage.close();
  assert.deepEqual(errors, []);
  console.log("test_dil.cjs: ALL E2E PASSED", JSON.stringify(metrics));
};

module.exports.setupMockPage = setupMockPage;

if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
