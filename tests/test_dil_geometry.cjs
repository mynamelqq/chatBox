const assert = require("node:assert/strict");
const { setupMockPage } = require("./test_dil.cjs");

// Expected arrow tips in source units, in paint order. The ellipse tip
// is checked against its implicit equation instead of a rounded pixel.
const cases = [
  ["紧凑引用框", `<svg viewBox="0 0 560 120">
    <rect x="48" y="20" width="104" height="48" rx="6" tone="blue"/>
    <text x="100" y="38" center>obj</text>
    <text x="100" y="56" center muted>引用 →</text>
    </svg>`, []],
  ["双回路标注", `<svg viewBox="0 0 420 210">
    <path d="M72 182 V26 H200" arrow="blue"/>
    <path d="M156 182 V60" arrow="green"/>
    <text x="84" y="125">取书后回到在借</text>
    </svg>`, [[200,26],[156,60]]],
  ["预约回路", `<svg viewBox="0 0 320 200">
    <path d="M70 160 H270 V45 H70" arrow="purple"/>
    </svg>`, [[70,45]]],
  ["跨组站名", `<svg viewBox="0 0 460 180">
    <g><text x="200" y="75" center>站名</text></g>
    <g><text x="222" y="79" center>换乘</text></g>
    <text x="427" y="146">下一站换乘</text>
    </svg>`, []],
  ["折线旁标注", `<svg viewBox="0 0 420 180">
    <path d="M30 120 H100 V70 H375" fill="none" arrow="#dil-arrow-green"/>
    <text x="220" y="70" center>两项完成</text>
    </svg>`, [[375,70]]],
  ["库存判断", `<svg viewBox="0 0 460 180">
    <defs><marker id="decision" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
      <path d="M0,0 L8,4 L0,8 Z" fill="var(--ink)"/>
    </marker></defs>
    <path d="M340 43 L255 90 L340 137 L425 90 Z" tone="blue"/>
    <text x="340" y="90" center>库存充足？</text>
    <path d="M255 90 H125" stroke="var(--ink)" marker-end="url(#decision)"/>
    <text x="203" y="75" center>否</text>
    <rect x="20" y="65" width="155" height="50" rx="8" tone="amber"/>
    <text x="97" y="90" center>提示缺货</text>
    </svg>`, [[177,90]]],
  ["订单异步处理", `<svg viewBox="0 0 520 144">
    <rect x="12" y="40" width="134" height="64" rx="9" tone="blue"/>
    <text x="79" y="65" center>订单服务</text>
    <text x="79" y="76" center muted size="14">创建订单</text>
    <rect x="202" y="40" width="120" height="64" rx="9" tone="amber"/>
    <text x="262" y="72" center>消息队列</text>
    <rect x="396" y="40" width="136" height="64" rx="9" tone="green"/>
    <text x="464" y="72" center>库存服务</text>
    <line x1="79" y1="72" x2="262" y2="72" arrow/>
    <path d="M322 72 H384" arrow/>
    </svg>`, [[200,72],[394,72]]],
  ["缓存旁路", `<svg viewBox="0 0 548 144">
    <rect x="12" y="40" width="134" height="64" rx="9" tone="blue"/>
    <text x="79" y="65" center>查询服务</text>
    <text x="79" y="76" center muted size="14">读取记录</text>
    <rect x="202" y="40" width="120" height="64" rx="9" tone="amber"/>
    <text x="262" y="72" center>本地缓存</text>
    <rect x="396" y="40" width="136" height="64" rx="9" tone="green"/>
    <text x="464" y="72" center>主数据库</text>
    <path d="M146 72 H394" arrow/>
    </svg>`, [[394,72]]],
  ["审批退回", `<svg viewBox="0 0 460 160">
    <rect x="20" y="24" width="150" height="60" rx="10" tone="blue"/>
    <text x="95" y="54" center>提交申请</text>
    <rect x="290" y="24" width="150" height="60" rx="10" tone="green"/>
    <text x="365" y="54" center>人工审核</text>
    <line x1="170" y1="54" x2="290" y2="54" arrow/>
    <polyline points="365,54 365,128 95,128 95,54" arrow="amber"/>
    <text x="230" y="113" center>退回补充</text>
    </svg>`, [[288,54],[95,86]]],
  ["网关分发", `<svg viewBox="0 0 480 240">
<rect x="16" y="90" width="132" height="60" rx="8" tone="blue"/>
    <text x="82" y="120" center>网关</text>
<rect x="306" y="12" width="158" height="54" rx="9" tone="teal"/>
    <text x="385" y="39" center>商品服务</text>
    <path d="M148 120 C200 120 240 39 304 39" stroke="var(--svg-arrow)" fill="none" arrow/>
<rect x="306" y="92" width="158" height="54" rx="9" tone="teal"/>
    <text x="385" y="119" center>物流服务</text>
    <path d="M148 120 C200 120 240 119 304 119" stroke="var(--svg-arrow)" fill="none" arrow/>
<rect x="306" y="172" width="158" height="54" rx="9" tone="teal"/>
    <text x="385" y="199" center>支付服务</text>
    <path d="M148 120 C200 120 240 199 304 199" stroke="var(--svg-arrow)" fill="none" arrow/>
    </svg>`, [[304,39],[304,119],[304,199]]],
  ["传感器上报", `<svg viewBox="-20 -10 380 180">
    <circle cx="42" cy="42" r="41" tone="blue"/>
    <text x="42" y="42" center>探头</text>
    <ellipse cx="260" cy="110" rx="72" ry="42" tone="green"/>
    <text x="260" y="110" center>采集站</text>
    <line x1="42" y1="42" x2="260" y2="110" arrow/>
    </svg>`, [null]],
  ["垂直越级上报", `<svg viewBox="0 0 260 350">
    <rect x="56" y="12" width="148" height="64" rx="8" tone="purple"/>
    <text x="130" y="44" center>监控</text>
    <rect x="56" y="142" width="148" height="64" rx="8" tone="purple"/>
    <text x="130" y="174" center>常规处理</text>
    <rect x="56" y="272" width="148" height="64" rx="8" tone="purple"/>
    <text x="130" y="304" center>应急响应</text>
    <path d="M130 44 V304" arrow/>
    </svg>`, [[130,270]]],
  ["逆向同步", `<svg viewBox="0 0 440 116">
    <g>
    <rect x="16" y="20" width="132" height="76" rx="9" tone="green"/>
    <text x="82" y="58" center>本地副本</text>
    </g>
    <g>
    <rect x="292" y="20" width="132" height="76" rx="9" tone="blue"/>
    <text x="358" y="58" center>远端版本</text>
    </g>
    <path d="M358 58 H82" arrow="blue"/>
    </svg>`, [[150,58]]],
  ["三行状态", `<svg viewBox="0 0 460 150">
    <g text-anchor="middle" dominant-baseline="central">
    <rect x="10" y="15" width="168" height="120" tone="blue"/>
    <text x="94" y="58">备份任务</text>
    <text x="94" y="70" size="14">已完成 80%</text>
    <text x="94" y="82" size="14">剩余 2 分钟</text>
    <rect x="300" y="46" width="140" height="58" tone="green"/>
    <text x="370" y="75">归档</text>
    </g>
    <line x1="178" y1="75" x2="306" y2="75" arrow/>
    </svg>`, [[298,75]]],
  ["浅底分区斜向引用", `<svg viewBox="0 0 560 280">
    <text x="20" y="24" heading>线程栈与共享对象</text>
    <rect x="20" y="44" width="180" height="196" rx="10" tone="blue" soft/>
    <text x="110" y="68" center muted size="13">线程私有区</text>
    <rect x="40" y="86" width="140" height="44" rx="6" fill="var(--surface)" stroke="var(--svg-neutral-stroke)"/>
    <text x="110" y="108" center>frame: main</text>
    <rect x="40" y="130" width="140" height="52" rx="6" tone="blue" focus/>
    <text x="110" y="156" center>ref: obj</text>
    <rect x="276" y="44" width="264" height="196" rx="10" tone="neutral" soft/>
    <text x="408" y="68" center muted size="13">共享堆区</text>
    <rect x="330" y="106" width="156" height="72" rx="8" tone="teal" focus/>
    <text x="408" y="132" center>SharedObj</text>
    <text x="408" y="154" center muted size="13">x = 42</text>
    <line x1="180" y1="156" x2="322" y2="142" arrow="blue"/>
    </svg>`, [[328.01,141.41]]],
  ["多层索引对齐", `<svg viewBox="0 0 680 340">
    <text x="20" y="26" heading>多层索引查找路径</text>
    <text x="24" y="86" muted size="13">L1</text>
    <text x="24" y="176" muted size="13">L0</text>
    <rect x="64" y="64" width="88" height="40" rx="6" tone="neutral" soft/>
    <text x="108" y="84" center muted size="13">10</text>
    <rect x="320" y="64" width="88" height="40" rx="6" tone="blue" soft/>
    <text x="364" y="84" center size="13">30</text>
    <rect x="64" y="152" width="88" height="48" rx="6" tone="neutral"/>
    <text x="108" y="176" center>10</text>
    <rect x="192" y="152" width="88" height="48" rx="6" tone="neutral"/>
    <text x="236" y="176" center>20</text>
    <rect x="320" y="152" width="88" height="48" rx="6" tone="blue" focus/>
    <text x="364" y="176" center>30</text>
    <rect x="448" y="152" width="88" height="48" rx="6" tone="neutral"/>
    <text x="492" y="176" center>40</text>
    <rect x="576" y="152" width="88" height="48" rx="6" tone="neutral"/>
    <text x="620" y="176" center>50</text>
    <path d="M152 84 H314" arrow="blue"/>
    <path d="M364 104 V146" arrow="blue"/>
    <path d="M152 176 H186" arrow="muted"/>
    <path d="M280 176 H314" arrow="muted"/>
    <path d="M408 176 H442" arrow="muted"/>
    <path d="M536 176 H570" arrow="muted"/>
    </svg>`, [[318,84],[364,150],[190,176],[318,176],[446,176],[574,176]]],
  ["网格状态迁移", `<svg viewBox="0 0 560 320">
    <text x="20" y="24" heading>分区迁移前后对照</text>
    <text x="20" y="72" muted size="13">前</text>
    <rect x="64" y="52" width="52" height="36" rx="5" tone="blue" focus/>
    <text x="90" y="70" center>E1</text>
    <rect x="128" y="52" width="52" height="36" rx="5" tone="neutral"/>
    <text x="154" y="70" center>O1</text>
    <rect x="192" y="52" width="52" height="36" rx="5" tone="neutral" soft/>
    <text x="218" y="70" center muted>F</text>
    <text x="20" y="176" muted size="13">后</text>
    <rect x="64" y="156" width="52" height="36" rx="5" tone="neutral" soft/>
    <text x="90" y="174" center muted>F</text>
    <rect x="128" y="156" width="52" height="36" rx="5" tone="neutral"/>
    <text x="154" y="174" center>O1</text>
    <rect x="192" y="156" width="52" height="36" rx="5" tone="teal" focus/>
    <text x="218" y="174" center>S1</text>
    <path d="M90 88 V122 H218 V148" arrow="teal"/>
    </svg>`, [[218,154]]],
];

async function testDiagramGeometry(page) {
  await setupMockPage(page);
  const failures = await page.evaluate(async cases => {
    const { createDomAdapter } = await import("/static/dil/components.js");
    const { createTransactionalDilController } = await import("/static/dil/renderer.js");
    const { createDilRuntime } = await import("/static/dil/runtime.js");
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(await (await fetch("/static/dil/theme.css")).text());
    const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const failures = [];
    const mount = () => {
      const host = document.body.appendChild(document.createElement("div"));
      const root = host.attachShadow({mode:"open"});
      root.adoptedStyleSheets = [sheet];
      const runtime = createDilRuntime();
      const ctrl = createTransactionalDilController({
        runtime, blockId:"diagram", mountContainer:root, adapter:createDomAdapter({runtime}),
      });
      return {host,root,ctrl,close(){ ctrl.destroy(); runtime.destroy(); host.remove(); }};
    };
    for (const [name,source,tips] of cases) {
      const stream = mount(), replay = mount();
      const cut = source.lastIndexOf("arrow");
      stream.ctrl.update(source.slice(0,cut),{streaming:true});
      await settle();
      const first = stream.root.querySelector("svg");
      stream.ctrl.update(source,{streaming:true});
      stream.ctrl.update(source);
      replay.ctrl.update(source);
      for (const width of [740,320,460,740]) {
        stream.host.style.width = replay.host.style.width = width+"px";
        await settle();
        const svg = stream.root.querySelector("svg");
        const fail = msg => failures.push([name,width,msg]);
        if (!svg || first !== svg) { fail("stream remounted"); break; }
        const signature = el => [...el.querySelectorAll("text,[marker-end]")].map(node =>
          [node.textContent, node.style.translate, node.style.fontSize, node.getAttribute("d"),
            node.getAttribute("points"),node.getAttribute("x2"),node.getAttribute("y2")]);
        if (JSON.stringify(signature(svg)) !== JSON.stringify(signature(replay.root.querySelector("svg")))) fail("replay differs");
        if (svg.dataset.layoutWarning) fail(svg.dataset.layoutWarning);
        const canvas = svg.getBoundingClientRect();
        const labels = [...svg.querySelectorAll("text")].map(el=>el.getBoundingClientRect());
        if (labels.some(b=>!b.width)) fail("unexpected hidden label");
        for (const [i,b] of labels.entries()) {
          if (labels.slice(i+1).some(r=>r.left<b.right && r.right>b.left && r.top<b.bottom && r.bottom>b.top)) fail("overlap");
          if (b.left<canvas.left-1 || b.right>canvas.right+1 || b.top<canvas.top-1 || b.bottom>canvas.bottom+1) fail("clipped");
        }
        const edges = [...svg.querySelectorAll("[marker-end]")];
        const nodes = [...svg.querySelectorAll("rect,circle,ellipse")];
        if (edges.length !== tips.length) fail("missing arrow");
        for (const [i,edge] of edges.entries()) {
          if (edge.localName === "path" && getComputedStyle(edge).fill !== "none") fail("filled connector");
          const length = edge.getTotalLength(), p = edge.getPointAtLength(length);
          const expected = tips[i];
          if (expected ? Math.hypot(p.x-expected[0],p.y-expected[1]) > .35 :
            Math.abs(Math.hypot((p.x-260)/72,(p.y-110)/42)-1) > .05) fail("wrong tip");
          const matrix = edge.getScreenCTM();
          for (let d=1; d<length; d+=2) {
            const q = edge.getPointAtLength(d);
            const s = q.matrixTransform(matrix);
            const solidNodes = nodes.filter(node => {
              const b = node.getBBox();
              return !nodes.some(other => other !== node &&
                other.getBBox().x > b.x + 1 && other.getBBox().x + other.getBBox().width < b.x + b.width - 1 &&
                other.getBBox().y > b.y + 1 && other.getBBox().y + other.getBBox().height < b.y + b.height - 1);
            });
            if (solidNodes.some(node=>node.isPointInFill(q)) ||
                labels.some(b=>s.x>b.left && s.x<b.right && s.y>b.top && s.y<b.bottom)) {
              fail("edge crosses content"); break;
            }
          }
        }
      }
      stream.close();
      replay.close();
    }
    const grouped = mount();
    const note = "部分区域可以再次分配，其余区域保持不变。";
    const diagram = value => '<svg viewBox="0 0 220 100"><g><text x="22" y="88" muted>'+
      value+'</text></g></svg>';
    grouped.ctrl.update(diagram(note));
    await settle();
    const legend = grouped.root.querySelector(".dil-svg-notes");
    if (!legend || legend.hidden || legend.textContent !== note) failures.push("missing grouped note");
    grouped.ctrl.update(diagram("简短说明"));
    await settle();
    if (!legend?.hidden || !grouped.root.querySelector("svg text").getBoundingClientRect().width)
      failures.push("stale grouped note");
    grouped.close();
    // Narrow-screen dense wide diagram readability + viewBox margin trimming check
    const dense = mount();
    dense.host.style.width = "350px";
    dense.ctrl.update(cases.find(([n]) => n === "多层索引对齐")[1]);
    await settle();
    const denseSvg = dense.root.querySelector("svg");
    const denseSizes = [...denseSvg.querySelectorAll("text")]
      .map(t => parseFloat(getComputedStyle(t).fontSize) * t.getScreenCTM().a)
      .sort((a, b) => a - b);
    const denseMedian = (denseSizes[(denseSizes.length - 1) >> 1] + denseSizes[denseSizes.length >> 1]) / 2;
    if (!(denseMedian >= 11)) failures.push(["多层索引对齐", 350, `narrow median ${denseMedian.toFixed(1)} < 11`]);
    const vbParts = denseSvg.getAttribute("viewBox").split(/\s+/).map(Number);
    if (!(vbParts[3] < 300)) failures.push(["多层索引对齐", 350, `untrimmed excess bottom void h=${vbParts[3]}`]);
    dense.close();
    return failures;
  },cases);
  assert.deepEqual(failures,[]);
}
module.exports = testDiagramGeometry;
if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await testDiagramGeometry(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(e=>{ console.error(e); process.exitCode=1; });
}
