const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

function modUrl(rel) {
  return pathToFileURL(path.join(__dirname, "..", rel)).href;
}

// Lightweight headless DOM container for verifying exact node identity reuse in Node.
function createMockNode(kind, props = {}) {
  const node = {
    kind,
    props: { ...props },
    text: "",
    parentNode: null,
    childNodes: [],
    appendChild(child) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      const idx = this.childNodes.indexOf(ref);
      if (idx < 0) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    },
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
      this.parentNode = null;
    },
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] || null;
    },
  };
  return node;
}

function createMockAdapter() {
  return {
    create(vnode, patchChildren) {
      const el = createMockNode(vnode.vtype === "element" ? vnode.tag : vnode.vtype, vnode.props || {});
      el.vnode = vnode;
      if (vnode.vtype === "markdown" || vnode.vtype === "text") {
        el.text = vnode.text;
      } else if (vnode.children) {
        patchChildren(el, vnode.children);
      }
      return el;
    },
    update(el, vnode, patchChildren) {
      el.vnode = vnode;
      el.props = { ...(vnode.props || {}) };
      if (vnode.vtype === "markdown" || vnode.vtype === "text") {
        el.text = vnode.text;
      } else if (vnode.children) {
        patchChildren(el, vnode.children);
      }
      return el;
    },
  };
}

function findNode(root, predicate) {
  if (predicate(root)) return root;
  for (const child of root.childNodes || []) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
  return null;
}

async function main() {
  const { createDependencyGraph } = await import(modUrl("web/dil/graph.js"));
  const { compileBodyStatement } = await import(modUrl("web/dil/expr.js"));
  const { createDilRuntime } = await import(modUrl("web/dil/runtime.js"));
  const { createTransactionalDilController, evaluateAstToVNodes } = await import(modUrl("web/dil/renderer.js"));

  {
    const {fitNodeLabels,fitFigureLabels} = await import(modUrl("web/dil/labels.js"));
    const previous = globalThis.getComputedStyle;
    globalThis.getComputedStyle = el => ({fontSize:"16px", textAnchor:el.anchor,visibility:"visible"});
    const box = (left,top,width,height) => ({left,top,width,height,right:left+width,bottom:top+height});
    const rect = (...args) => ({localName:"rect",closest:()=>null,getBoundingClientRect:()=>box(...args)});
    const shapes = [rect(20,10,100,60)];
    const labels = [];
    const svg = {...rect(0,0,180,100),getScreenCTM:()=>({a:1}),
      querySelectorAll:q=>q==="text"?labels:shapes};
    try {
      // A centered second row can overhang the box on both sides. A true
      // gutter label may even share its left edge in a different row.
      const row = (anchor,y,width) => ({anchor,style:{},dataset:{},closest:()=>null,
        hasAttribute:()=>false,getBBox:()=>({x:21,y,width,height:16})});
      const title = row("middle",40,126), side = row("start",110,40);
      const frames = [24,48].map((x,i)=>({closest:()=>null,
        getBBox:()=>({x,y:28+i*70,width:120,height:56})}));
      const figure = {children:[],viewBox:{baseVal:{width:560,height:250}},
        getAttribute:()=> "0 0 560 250",setAttribute(){},
        querySelectorAll:q=>q==="text"?[title,side]:q==="rect"?frames:[]};
      fitFigureLabels(figure,{querySelector:()=>null});
      assert.equal(title.dataset.dilMoved,undefined);
      assert.equal(side.dataset.dilMoved,"left-gutter");
      for (const anchor of ["start","end"]) {
        const text = {anchor,style:{},dataset:{},closest:()=>null,querySelectorAll:()=>[],
          getBoundingClientRect() {
            const w = 104*(parseFloat(this.style.fontSize)||16)/16;
            return box(anchor==="start"?30:110-w,20,w,16);
          }};
        labels[0] = text;
        assert.deepEqual(fitNodeLabels(svg), []);
        assert.ok(parseFloat(text.style.fontSize) < 16);
      }
      labels[0].childElementCount = 2;
      labels[0].querySelectorAll = () => [rect(30,20,70,16),rect(30,30,70,16)];
      labels[0].getBoundingClientRect = () => box(30,20,80,54);
      shapes.push(rect(95,30,30,20));
      const issues = fitNodeLabels(svg);
      assert.ok(issues.includes("文字超出节点"));
      assert.ok(issues.includes("节点内文字重叠"));
      assert.ok(issues.includes("图元可能超出容器"));
    } finally { globalThis.getComputedStyle = previous; }
  }

  {
    const { parseDil } = await import(modUrl("web/dil/parser.js"));
    const runtime = createDilRuntime();
    const {loadDilCatalog, SVG_SHORTHANDS} = await import(modUrl("web/dil/catalog.js"));
    assert.deepEqual((await loadDilCatalog()).svgShorthands, SVG_SHORTHANDS);
    const drawNodes = source => {
      const ast = parseDil(`<svg>${source}</svg>`);
      assert.deepEqual(ast.diagnostics, []);
      return evaluateAstToVNodes(ast.children,runtime).vnodes[0].children;
    };
    const brief = drawNodes('<rect tone="blue"/><text center muted>ok</text><path d="M2 3H8" arrow/>');
    const verbose = drawNodes('<rect fill="var(--svg-blue-fill)" stroke="var(--svg-blue-stroke)"/>' +
      '<text text-anchor="middle" dominant-baseline="central" fill="var(--muted)">ok</text>' +
      '<path d="M2 3H8" marker-end="url(#dil-arrow)"/>');
    assert.deepEqual(brief,verbose);
    const divided = x => drawNodes('<rect width="100" height="30"/><g center size="11">' +
      '<text x="22" y="15">A</text><text x="'+x+'" y="15">B</text></g><path d="M50 0V30"/>')[1];
    assert.deepEqual(divided(73).children.map(c=>c.props.x), [25,75]);
    assert.deepEqual(divided(92).children.map(c=>c.props.x), ["22","92"]);
    assert.deepEqual(
      drawNodes('<g center size="11"><text size={12}>A</text><text size="11" fontSize="14" textAnchor="end">B</text></g>'),
      drawNodes('<g text-anchor="middle" dominant-baseline="central" font-size="11"><text font-size={12}>A</text><text fontSize="14" textAnchor="end">B</text></g>')
    );
    const [group] = drawNodes('<g tone="neutral" style={{opacity:0.4,position:"fixed"}}><rect/><rect tone="blue"/><text>X</text></g>');
    assert.equal(group.props.opacity,0.4);
    assert.equal(group.props.style,undefined);
    assert.equal(group.children[0].props.fill,"var(--svg-neutral-fill)");
    assert.equal(group.children[1].props.fill,"var(--svg-blue-fill)");
    assert.equal(group.children[2].props.fill,undefined);
    // New visual hierarchy shorthands: soft, focus, heading, and group inheritance
    const [softZone, focusNode, titleLabel, softGroup] = drawNodes(
      '<rect tone="blue" soft/><rect focus/><text heading>标题</text>' +
      '<g tone="teal" soft><rect/><rect focus stroke-width="2"/><text>标签</text></g>'
    );
    assert.equal(softZone.props.fill, "var(--svg-blue-soft)");
    assert.equal(softZone.props.stroke, "var(--svg-blue-stroke)");
    assert.equal(softZone.props["stroke-opacity"], "0.45");
    assert.equal(softZone.props["stroke-width"], "1.1");
    assert.equal(focusNode.props.fill, "var(--svg-blue-fill)");
    assert.equal(focusNode.props.stroke, "var(--svg-blue-accent)");
    assert.equal(focusNode.props["stroke-width"], "1.8");
    assert.equal(titleLabel.props["font-size"], "18");
    assert.equal(titleLabel.props["font-weight"], "600");
    assert.equal(softGroup.children[0].props.fill, "var(--svg-teal-soft)");
    assert.equal(softGroup.children[1].props.stroke, "var(--svg-teal-accent)");
    assert.equal(softGroup.children[1].props["stroke-width"], "2");
    assert.equal(softGroup.children[2].props.fill, undefined);
    // Safe SVG presentation style="..." extraction & quoted reactive SVG expressions
    {
      const styled = drawNodes('<text style="font-weight:600;font-size:12px;fill:#065f46;position:fixed">E</text>');
      assert.equal(styled[0].props["font-weight"], "600");
      assert.equal(styled[0].props["font-size"], "12");
      assert.equal(styled[0].props.fill, "#065f46");
      assert.equal(styled[0].props.position, undefined);
      assert.equal(styled[0].props.style, undefined);

      const qHost = createMockNode("root");
      const qCtrl = createTransactionalDilController({
        runtime, blockId: "quoted-svg-expr", mountContainer: qHost, adapter: createMockAdapter(),
      });
      const qSrc = '{@body const [live, setLive] = DIL.useState(true)}' +
        '<button onClick={() => setLive(!live)}>toggle</button>' +
        '<svg viewBox="0 0 200 80">' +
        '<rect x="10" y="10" width="80" height="40" fill="{live ? \'#E7F6EE\' : \'#F4F4F5\'}" stroke="{live ? \'#16A34A\' : \'#A1A1AA\'}"/>' +
        '<path d="M90 30 H170" arrow="{live ? \'green\' : \'muted\'}"/>' +
        '</svg>';
      qCtrl.update(qSrc);
      const qRect = findNode(qHost, n => n.kind === "rect");
      const qPath = findNode(qHost, n => n.kind === "path");
      assert.equal(qRect.props.fill, "#E7F6EE");
      assert.equal(qRect.props.stroke, "#16A34A");
      assert.equal(qPath.props["marker-end"], "url(#dil-arrow-green)");
      findNode(qHost, n => n.kind === "button").props.onClick();
      assert.equal(qRect.props.fill, "#F4F4F5");
      assert.equal(qPath.props["marker-end"], "url(#dil-arrow-muted)");
      qCtrl.destroy();
    }
    const layers = (x) => drawNodes('<g transition="smooth" opacity="1"><text x="5" y="10">A</text></g>' +
      '<g transition="smooth" style={{opacity:0.25}}><text x="'+x+'" y="10">B</text></g>');
    assert.equal(layers(5)[1].props.opacity,0);
    assert.equal(layers(40)[1].props.opacity,0.25);
    const {isSafeSvgAttr} = await import("../web/svg/validate.js");
    assert.equal(isSafeSvgAttr("g","style",Object.create(null)),false);
    assert.equal(isSafeSvgAttr("rect","width",Object.create(null)),false);
    assert.deepEqual(drawNodes('<line arrow="#dil-arrow-blue"/><path arrow="#external"/>')
      .map(n => n.props["marker-end"]), ["url(#dil-arrow-blue)", undefined]);
    const arrows = drawNodes('<path d="M1 2H5V8H9" arrow="blue"/><line arrow="green"/>' +
      '<polyline arrow="amber"/><path arrow="url(#bad)"/><line arrow="blue" marker-end="url(#own)"/>');
    assert.deepEqual(arrows.map(n => n.props["marker-end"]), [
      "url(#dil-arrow-blue)", "url(#dil-arrow-green)", "url(#dil-arrow-amber)", undefined, "url(#own)"
    ]);
    const overrides = drawNodes('<rect fill="red" tone="green"/><text center textAnchor="end" muted fill="blue"/>' +
      '<line arrow markerEnd="url(#custom)"/><rect tone="url(#bad)"/><path arrow={false}/>');
    assert.deepEqual(overrides.map(n=>({...n.props})), [
      {fill:"red",stroke:"var(--svg-green-stroke)"},
      {textAnchor:"end",fill:"blue","dominant-baseline":"central"},
      {markerEnd:"url(#custom)"},{},{}
    ]);
    const loop = drawNodes('{#each [0,1,2] as i}{#if i===0}<circle tone="rose"/>' +
      '{:else if i===1}<text center muted={i===1}>middle</text>{:else}<line arrow/>{/if}{/each}');
    assert.deepEqual(loop.map(n=>n.tag),["circle","text","line"]);
    assert.equal(loop[1].props.fill,"var(--muted)");
    const host = createMockNode("root");
    const scene = createTransactionalDilController({
      runtime, blockId:"short", mountContainer:host, adapter:createMockAdapter(),
    });
    const toggle = '{@body const [active,setActive]=DIL.useState(false)}' +
      '<button onClick={()=>setActive(!active)}>toggle</button><svg>' +
      '<rect tone={active?"green":"blue"}/><path d="M1 1H9" arrow={active}/>' +
      '<text center muted={!active}>state</text></svg>';
    scene.update(toggle,{streaming:true});
    const button = findNode(host,n=>n.kind==="button");
    const rect = findNode(host,n=>n.kind==="rect");
    const pathNode = findNode(host,n=>n.kind==="path");
    const label = findNode(host,n=>n.kind==="text");
    assert.equal(label.props.fill,"var(--muted)");
    button.props.onClick();
    scene.update(toggle);
    assert.equal(findNode(host,n=>n.kind==="rect"),rect);
    assert.equal(rect.props.fill,"var(--svg-green-fill)");
    assert.equal(pathNode.props["marker-end"],"url(#dil-arrow)");
    assert.equal(label.props.fill,undefined);
    button.props.onClick();
    assert.equal(pathNode.props["marker-end"],undefined);
    assert.equal(rect.props.fill,"var(--svg-blue-fill)");
    scene.destroy();
    const draw = (d, attrs = "", extra = "", maxNodes = 100) => {
      const src = `<svg><g><path d="${d}" markerEnd="url(#dil-arrow)" ${attrs}/></g>${extra}</svg>`;
      const {vnodes, producedNodes} = evaluateAstToVNodes(parseDil(src).children, runtime,
        {limits: {...runtime.limits, maxNodes}});
      assert.ok(producedNodes <= maxNodes);
      return vnodes[0].children[0].children;
    };
    const links = "M10 10 H90 M10 35 H90";
    const paths = draw(links);
    assert.deepEqual(paths.map(p => p.props.d), ["M10 10 H90", "M10 35 H90"]);
    assert.notEqual(paths[0].key, paths[1].key);
    assert.equal(paths[0].key, draw("M10 10 H90")[0].key);
    assert.equal(draw("M1,2v20M50 3l5,6").length, 2);
    assert.equal(draw("M1 2H50 M20 2V30").length, 1);
    assert.equal(draw("M1 2H50 M50 2V30").length, 1);
    assert.equal(draw("M1 2H50Z M40 5H50").length, 1);
    assert.equal(draw("M1 2H50 m40 5H50").length, 1);
    assert.equal(draw(links, 'id="route"').length, 1);
    assert.equal(draw(links, "", '<defs><marker id="dil-arrow"/></defs>').length, 1);
    assert.equal(draw(links, "", "", 3).length, 1);
    const branches = ["M60 40 C80 40 90 15 110 15", "M60 50 H110", "M60 60 C80 60 90 95 110 95"];
    const fan = (extra = "", lines = branches) => {
      const src = `<svg><defs><marker id="dil-arrow" orient="auto"/></defs><g>
        <rect x="0" y="20" width="60" height="60"/>
        ${[0,40,80].map(y => `<rect x="120" y="${y}" width="60" height="30"/>`).join("")}
        ${extra}
        ${lines.map(d => `<path d="${d}" stroke="gray" fill="none" marker-end="url(#dil-arrow)"/>`).join("")}
      </g></svg>`;
      return evaluateAstToVNodes(parseDil(src).children, runtime).vnodes[0].children
        .find(n => n.tag === "g").children.filter(n => n.tag === "path").map(n => n.props);
    };
    const routed = fan();
    assert.deepEqual(routed.filter(p => p["marker-end"]).map(p => p.d),
      ["M90 15 H110", "M90 55 H110", "M90 95 H110"]);
    assert.equal(routed.find(p => !p["marker-end"]).d, "M60 50 H90 M90 15 V95");
    assert.deepEqual(fan('<rect x="75" y="30" width="20" height="15"/>').map(p => p.d), branches);
    assert.deepEqual(fan("", branches.slice(0, 1)).map(p => p.d), branches.slice(0, 1));
    // Only a unique, static, geometrically supported pair can be adjusted.
    const target = '<rect x="240" y="20" width="100" height="60"/><text x="290" y="50" center>B</text>';
    const line = (extra="", attrs="", x="290") => {
      const src = '<svg viewBox="0 0 360 100"><rect x="20" y="20" width="100" height="60"/>' +
        '<text x="70" y="50" center>A</text>'+target+extra+
        '<line arrow x1="70" y1="50" x2='+ (x.startsWith("{") ? x : '"'+x+'"') +' y2="50" '+attrs+'/></svg>';
      const ast = parseDil(src);
      assert.deepEqual(ast.diagnostics, []);
      const edge = evaluateAstToVNodes(ast.children,runtime).vnodes[0].children.at(-1);
      return [+edge.props.x1,+edge.props.x2];
    };
    assert.deepEqual(line(),[120,238]);
    assert.deepEqual(line(target),[70,290]);
    assert.deepEqual(line("",'transform="translate(3 0)"'),[70,290]);
    assert.deepEqual(line("",'marker-start="url(#dil-arrow)"'),[70,290]);
    assert.deepEqual(line("","","{290}"),[70,290]);
    assert.deepEqual(line("",'',"180"),[70,180]);
    assert.deepEqual(line('<defs><marker id="dil-arrow"/></defs>'),[70,290]);
    // Diagonal snap, dangling pointer snap, static opacity tolerance, container exclusion & orthogonal corner rounding
    {
      const diagSrc = '<svg viewBox="0 0 400 260">' +
        '<rect x="12" y="12" width="180" height="100" tone="blue" soft opacity="0.9"/>' +
        '<rect x="32" y="32" width="120" height="54" tone="blue"/><text x="92" y="59" center>A</text>' +
        '<rect x="240" y="150" width="120" height="60" tone="teal"/><text x="300" y="180" center>B</text>' +
        '<line arrow x1="120" y1="70" x2="232" y2="152"/>' +
        '<path arrow="blue" d="M92 86 V180 H232"/>' +
        '</svg>';
      const diagNodes = evaluateAstToVNodes(parseDil(diagSrc).children, runtime).vnodes[0].children;
      const diagLine = diagNodes.find(n => n.tag === "line");
      const roundedPath = diagNodes.find(n => n.tag === "path");
      // Diagonal line snaps cleanly off source bottom/right border and stops ~2px before target border
      assert.ok(+diagLine.props.x1 >= 120 && +diagLine.props.y1 >= 85 && +diagLine.props.x2 <= 240);
      // Orthogonal bend gets rounded with Q curve and dangling tip snaps from 232 -> 238
      assert.ok(roundedPath.props.d.includes(" Q"), `expected rounded Q elbow, got ${roundedPath.props.d}`);
      assert.ok(roundedPath.props.d.endsWith("238 180"), `expected snapped tip 238 180, got ${roundedPath.props.d}`);
    }
    runtime.destroy();
  }

  // 1. Dependency Graph: topological order, invalidation propagation, cycle detection
  {
    const g = createDependencyGraph();
    const d1 = compileBodyStatement("const [a, setA] = DIL.useState(2); const b = a * 3; const c = b + 1; const z = 99;");
    const r1 = g.sync(d1);
    assert.ok(r1.order.indexOf("a") < r1.order.indexOf("b"));
    assert.ok(r1.order.indexOf("b") < r1.order.indexOf("c"));

    // Updating `b` invalidates `b` and `c`, NOT `a` or `z`.
    const d2 = compileBodyStatement("const [a, setA] = DIL.useState(2); const b = a * 4; const c = b + 1; const z = 99;");
    const r2 = g.sync(d2);
    assert.ok(r2.invalidated.has("b") && r2.invalidated.has("c"));
    assert.ok(!r2.invalidated.has("a") && !r2.invalidated.has("z"));

    // Cycle detection rejects circular definitions cleanly
    const cyclic = compileBodyStatement("const a = b + 1; const b = a + 1;");
    assert.throws(() => g.sync(cyclic), err => err.code === "CIRCULAR_DEPENDENCY");
    const duplicate = compileBodyStatement('const [x,setX] = DIL.useState(0,"slot"); const [y,setY] = DIL.useState(1,"slot");');
    assert.throws(() => g.sync(duplicate), err => err.code === "DUPLICATE_STATE_KEY");
  }

  // 2. Streaming State Preservation (100%) + DOM Identity Reuse + Functional Updater
  {
    const runtime = createDilRuntime();
    const container = createMockNode("root");
    const adapter = createMockAdapter();
    const diagnostics = [];
    const ctrl = createTransactionalDilController({
      blockId: "b0",
      mountContainer: container,
      runtime,
      adapter,
      onDiagnostic: d => { if (d) diagnostics.push(d); },
    });

    // Chunk 1 (streaming): slider appears while <box> is still unclosed!
    const chunk1 = `{@body const [count, setCount] = DIL.useState(3)}
<box border>
  <title>计数演示</title>
  <slider min={1} max={600} value={count} onChange={setCount} />`;
    const res1 = ctrl.update(chunk1, { phase: "drawing", streaming: true });
    assert.equal(runtime.telemetry.snapshot().statePreservationRate, null);
    assert.equal(res1.committed, true);

    const sliderBefore = findNode(container, n => n.kind === "slider");
    assert.ok(sliderBefore, "slider must render during streaming");
    assert.equal(sliderBefore.props.value, 3);

    // User drags slider to 550 mid-stream!
    sliderBefore.props.onChange(550);
    assert.equal(sliderBefore.props.value, 550);

    // Chunk 2 (streaming): adds derived `convert`, {#if}, and increment button using functional updater!
    const chunk2 = chunk1 + `
{@body const convert = count > 512}
  {#if convert}
    <badge color="success">Hashtable ({count})</badge>
  {:else}
    <badge color="info">Listpack ({count})</badge>
  {/if}
  <button onClick={() => setCount(c => c + 10)}>+10</button>
</box>`;
    const res2 = ctrl.update(chunk2, { phase: "drawing", streaming: true });
    assert.equal(res2.committed, true);

    // Final commit (Committed AST reconciliation)
    const res3 = ctrl.update(chunk2, { phase: "final", streaming: false });
    assert.equal(res3.committed, true);
    assert.equal(diagnostics.length, 0);

    const sliderAfter = findNode(container, n => n.kind === "slider");
    assert.strictEqual(sliderAfter, sliderBefore, "slider DOM node MUST be reused across streaming updates");
    assert.equal(sliderAfter.props.value, 550, "user state MUST be preserved (100%) across streaming updates");

    const badge = findNode(container, n => n.kind === "badge");
    assert.ok(badge && badge.childNodes[0].text.includes("Hashtable (550)"));

    // Functional state updater `c => c + 10`
    const btn = findNode(container, n => n.kind === "button");
    btn.props.onClick();
    assert.equal(sliderAfter.props.value, 560);
    assert.ok(badge.childNodes[0].text.includes("Hashtable (560)"));

    const snap = runtime.telemetry.snapshot();
    assert.ok(snap.statePreservationAttempts >= 2);
    assert.equal(snap.statePreservationRate, 1);
    assert.ok(snap.domReuseRate > 0.5, `expected high domReuseRate, got ${snap.domReuseRate}`);
    assert.ok(snap.firstVisualPaintMs !== null);
    assert.ok(snap.firstInteractivePaintMs !== null);
    ctrl.destroy();
    runtime.destroy();
  }

  // 3. Scoped Isolation: two <scope> blocks with same variable name `count` never collide
  {
    const runtime = createDilRuntime();
    const container = createMockNode("root");
    const adapter = createMockAdapter();
    const ctrl = createTransactionalDilController({
      blockId: "b_scope",
      mountContainer: container,
      runtime,
      adapter,
    });

    const scopedSource = `<row>
  <scope id="left">
    {@body const [count, setCount] = DIL.useState(10)}
    <button key="incL" onClick={() => setCount(count + 1)}>{count}</button>
  </scope>
  <scope id="right">
    {@body const [count, setCount] = DIL.useState(200)}
    <button key="incR" onClick={() => setCount(count + 5)}>{count}</button>
  </scope>
</row>`;
    assert.equal(ctrl.update(scopedSource, { phase: "final", streaming: false }).committed, true);

    const btnL = findNode(container, n => n.vnode?.props?.key === "incL");
    const btnR = findNode(container, n => n.vnode?.props?.key === "incR");
    assert.equal(btnL.childNodes[0].text.trim(), "10");
    assert.equal(btnR.childNodes[0].text.trim(), "200");

    btnL.props.onClick();
    assert.equal(btnL.childNodes[0].text.trim(), "11");
    assert.equal(btnR.childNodes[0].text.trim(), "200", "right scope must remain isolated");

    btnR.props.onClick();
    assert.equal(btnL.childNodes[0].text.trim(), "11", "left scope must remain isolated");
    assert.equal(btnR.childNodes[0].text.trim(), "205");
    const { createActionRegistry } = await import(modUrl("web/dil/actions.js"));
    const actions = createActionRegistry();
    runtime.ensureScope("nested", "left");
    const ctx = { runtime, scopeId: "nested" };
    await actions.dispatch("resetScope", { scopeId: "nested" }, ctx);
    assert.equal(btnL.childNodes[0].text.trim(), "11");
    await actions.dispatch("resetScope", null, ctx);
    assert.equal(btnL.childNodes[0].text.trim(), "10");
    assert.equal(btnR.childNodes[0].text.trim(), "205");
    ctrl.destroy();
    runtime.destroy();
  }

  // 4. Multi-island shared root scope + Transaction Abort keeps previous DOM intact
  {
    const runtime = createDilRuntime();
    const c1 = createMockNode("root1");
    const c2 = createMockNode("root2");
    const adapter = createMockAdapter();

    const ctrl1 = createTransactionalDilController({ blockId: "i1", mountContainer: c1, runtime, adapter });
    const ctrl2 = createTransactionalDilController({ blockId: "i2", mountContainer: c2, runtime, adapter });

    ctrl1.update(`{@body const [x, setX] = DIL.useState(42)}\n<button onClick={() => setX(99)}>Go</button>`, { phase: "final" });
    ctrl2.update(`<box><text>Shared: {x}</text></box>`, { phase: "final" });

    assert.ok(findNode(c2, n => n.kind === "text").childNodes[0].text.includes("Shared: 42"));
    findNode(c1, n => n.kind === "button").props.onClick();
    assert.ok(findNode(c2, n => n.kind === "text").childNodes[0].text.includes("Shared: 99"), "cross-island shared root state updates reactively");

    // Now feed a cyclic/broken streaming chunk into ctrl2: transaction MUST abort and preserve old DOM!
    const badChunk = `{@body const a = b + 1}\n{@body const b = a + 1}\n<box><text>Broken</text></box>`;
    const aborted = ctrl2.update(badChunk, { phase: "drawing", streaming: true });
    assert.equal(aborted.aborted, true);
    assert.ok(findNode(c2, n => n.kind === "text").childNodes[0].text.includes("Shared: 99"), "previous DOM preserved after aborted transaction");

    const duplicate = ctrl2.update('{@body const [x, setX] = DIL.useState(0)}<text>{x}</text>', { phase: "final" });
    assert.equal(duplicate.committed, false, "duplicate root declarations across islands must fail");
    const isolated = ctrl2.update('<scope id="independent">' +
      '{@body const [x, setX] = DIL.useState(7)}<text>{x}</text></scope>', { phase: "final" });
    assert.equal(isolated.committed, true, "independent declarations may reuse names inside a scope");
    assert.equal(findNode(c2, n => n.kind === "text").childNodes[0].text.trim(), "7");
    assert.equal(runtime.getStateSnapshot("root").x.value, 99);

    ctrl1.destroy();
    ctrl2.destroy();
    runtime.destroy();
  }

  {
    const runtime = createDilRuntime();
    const mountContainer = createMockNode("root");
    const commits = [], diagnostics = [];
    const ctrl = createTransactionalDilController({
      blockId: "stream", runtime, mountContainer, adapter: createMockAdapter(),
      onCommit: (_, final) => commits.push(final), onDiagnostic: d => diagnostics.push(d),
    });
    const source = '<scope id="outer">{@body const base = 5}<scope>' +
      '{@body const [n,setN] = DIL.useState(base)}<button onClick={() => setN(n+1)}>{n}</button></scope></scope>';
    ctrl.update(source, { phase: "final", streaming: true });
    const button = findNode(mountContainer, n => n.kind === "button");
    button.props.onClick();
    ctrl.update(source, { phase: "final", streaming: false });
    assert.equal(commits.at(-1), true);
    assert.equal(button.childNodes[0].text, "6");
    assert.equal(findNode(mountContainer, n => n.kind === "button"), button);
    const redundant = source.replace("</scope></scope>", "{/if}{/each}</text></scope></scope>");
    for (const streaming of [true, false]) {
      const result = ctrl.update(redundant, {streaming});
      assert.ok(result.committed);
      assert.deepEqual(result.diagnostics.map(d => [d.severity, redundant.slice(d.start,d.end)]),
        [["warning","{/if}"],["warning","{/each}"],["warning","</text>"]]);
      assert.equal(findNode(mountContainer, n => n.kind === "button"), button);
      assert.equal(button.childNodes[0].text, "6");
      assert.equal(diagnostics.at(-1), null);
    }
    assert.ok(ctrl.update("{#if true}<box>{/if}</box>{/if}", {streaming:true}).aborted);
    const invalid = '{@body const [temp,setTemp] = DIL.useState(1)}' +
      '<scope id="broken">{@body const [fail,setFail] = DIL.useState(missing())}</scope>';
    assert.ok(ctrl.update(invalid, { streaming: true }).aborted);
    assert.equal(runtime.buildScopeFrame().has("temp"), false);
    button.props.onClick();
    assert.equal(button.childNodes[0].text, "7");
    assert.ok(ctrl.update(source + "<text>{missing()}</text>", { streaming: true }).aborted);
    button.props.onClick();
    assert.equal(button.childNodes[0].text, "8");
    ctrl.update("<box>{missing()}</box>");
    assert.equal(diagnostics.at(-1)?.phase, "runtime");
    button.props.onClick();
    assert.equal(button.childNodes[0].text, "9", "last usable UI should survive a failed final frame");
    const tooDeep = "<box>".repeat(runtime.limits.maxDepth + 2);
    assert.ok(ctrl.update(tooDeep).aborted);
    assert.equal(diagnostics.at(-1)?.code, "MAX_DEPTH_EXCEEDED");
    assert.equal(findNode(mountContainer, n => n.kind === "button"), button);
    assert.ok(ctrl.update(source).committed);
    assert.equal(diagnostics.at(-1), null);
    assert.equal(button.childNodes[0].text, "9");
    ctrl.update("{@body const [newVal,setNew] = DIL.useState(1)}");
    ctrl.destroy();
    assert.equal(runtime.buildScopeFrame().has("newVal"), false);
    runtime.destroy();
  }
  {
    const { consumeTopLevelDilConstruct } = await import(modUrl("web/dil/parser.js"));
    const { parseDil } = await import(modUrl("web/dil/parser.js"));
    const partial = parseDil("<text>before<", { mode: "streaming" });
    assert.equal(parseDil("中文", {limits:{maxBytes:5}}).diagnostics[0]?.code, "MAX_BYTES_EXCEEDED");
    assert.equal(partial.children[0].children[0].value, "before");
    const formula = "\\(\\frac{x}{2}\\) and $x^{3}$";
    assert.equal(parseDil("<text>" + formula + "</text>").children[0].children[0].value, formula);
    const src = '<box>{true ? "</box>" : "<box>"}</box>';
    assert.equal(consumeTopLevelDilConstruct(src, 0, false).end, src.length);
    const conditional = '{#if true}<text>{"{/if}"}</text>{/if}';
    assert.equal(consumeTopLevelDilConstruct(conditional, 0, false).end, conditional.length);
    for (const fragment of ['<Chart type="line" series={', '{@body const x = ']) {
      assert.equal(consumeTopLevelDilConstruct(fragment, 0, false).status, "incomplete");
    }
    assert.equal(consumeTopLevelDilConstruct("<Char", 0, false).status, "invalid");
    const { createResourceScheduler } = await import(modUrl("web/dil/resources.js"));
    const scheduler = createResourceScheduler({
      limits: { maxConcurrentResources: 1 }, fetcher: async (_, params) => params.query,
    });
    scheduler.request("image", { query: "first" });
    const one = scheduler.request("image", { query: "shared" });
    const two = scheduler.request("image", { query: "shared" });
    one.cancel();
    assert.equal(scheduler.getStats().queued, 1);
    assert.equal((await two.promise).data, "shared");
    const last = scheduler.request("image", { query: "last" });
    scheduler.disposeAll();
    assert.equal((await last.promise).status, "cancelled");
  }
  // Fake RAF and visibility to test timing without sleeps or browser dependencies.
  {
    const {transitionBinding} = await import(modUrl("web/dil/animation.js"));
    const {evaluateExpression,withFrameBudget} = await import(modUrl("web/dil/expr.js"));
    const queue = new Map();
    let serial=0, visibility, commits=0, error=null;
    globalThis.requestAnimationFrame=fn=>{ queue.set(++serial,fn);return serial; };
    globalThis.cancelAnimationFrame=id=>queue.delete(id);
    globalThis.IntersectionObserver=class {
      constructor(cb){visibility=isIntersecting=>cb([{isIntersecting}]);}
      observe(){visibility(true);}
      disconnect(){}
    };
    function draw(now){
      assert.equal(queue.size,1,"one shared animation frame");
      const [id,fn]=queue.entries().next().value;
      queue.delete(id);
      fn(now);
      assert.equal(error,null);
    }
    const runtime=createDilRuntime();
    const mount=createMockNode("mount");
    const adapter=createMockAdapter();
    adapter.bindMotion=(el,node)=>{
      for (const b of node.motion||[]) b.write=v=>{if(b.name) el.props[b.name]=v;else el.text=v;};
    };
    const ctrl=createTransactionalDilController({
      blockId:"clock",mountContainer:mount,runtime,adapter,
      onCommit:()=>commits++,onDiagnostic:e=>error=e
    });
    const src=[
      '{@body const timer = DIL.useTimeline({duration:1000,loop:true})}',
      '{@body const x = DIL.lerp(0,100,timer.progress)}',
      '<text>{x ? "进度："+x : ""}</text>',
      '<progress value={x}/><metric value={x}/>',
      '<box style={{opacity:timer.progress}}/>',
      '<svg viewBox="0 0 100 80"><circle cx={x} cy="20" r="5"/><text>{x}</text></svg>',
      '<button onClick={()=>timer.pause()}>Stop</button>'
    ].join("\n");
    assert.ok(ctrl.update(src,{phase:"drawing",streaming:true}).committed);
    const ball=findNode(mount,n=>n.vnode?.tag==="circle");
    const label=findNode(mount,n=>n.vnode?.vtype==="text");
    const first=commits;
    draw(0); draw(10); draw(100);
    assert.equal(ball.props.cx,10);
    assert.equal(label.text,"10");
    const status = findNode(mount,n=>n.vnode?.vtype==="markdown");
    assert.equal(status.text,"进度：10");
    for (const tag of ["progress","metric"]) {
      assert.equal(findNode(mount,n=>n.vnode?.tag===tag).props.value,10);
    }
    assert.equal(findNode(mount,n=>n.vnode?.tag==="box").props.style.opacity,0.1);
    assert.equal(commits,first,"ticks must not re-render the block");
    assert.ok(ctrl.update(src+"<caption>done</caption>",{phase:"final"}).committed);
    assert.equal(findNode(mount,n=>n.vnode?.tag==="circle"),ball);
    assert.equal(ball.props.cx,10);
    draw(200);
    assert.equal(ball.props.cx,20);
    visibility(false); visibility(true);
    draw(9000);
    assert.equal(ball.props.cx,20,"hidden time is excluded");
    findNode(mount,n=>n.vnode?.tag==="button").props.onClick();
    assert.equal(queue.size,0);
    const frame=[runtime.buildScopeFrame()];
    assert.throws(()=>evaluateExpression("timer.play()",frame),/副作用/);
    evaluateExpression("timer.seek(0.75)",frame,{allowSideEffects:true});
    assert.equal(ball.props.cx,75);
    assert.equal(status.text,"进度：75");
    evaluateExpression("timer.play()",frame,{allowSideEffects:true});
    draw(9100);draw(9200);
    assert.equal(ball.props.cx,85);
    assert.equal(evaluateExpression('DIL.mixColor("#000000","#ffffff",0.5)',frame),"#808080");
    assert.equal(evaluateExpression("DIL.keyframes([0,10,0],0.25)",frame),5);
    assert.equal(evaluateExpression("DIL.range(99999).length",frame),256);
    assert.throws(()=>withFrameBudget(2,()=>evaluateExpression("1+2",frame)),/预算/);
    const tween=transitionBinding("transform","translate(0 0)","translate(20 40)","fast");
    tween.clock.advance(0);tween.clock.advance(80);
    assert.equal(tween.read(),"translate(10 20)");
    assert.equal(transitionBinding("d","M0 0L1 2","M2 2H3","slow"),null);
    const oversized = '{@body const t=DIL.useTime()}<svg viewBox="0 0 400 50">{#each DIL.range(193) as i}<circle cx={i+t} cy="10" r="1"/>{/each}</svg>';
    assert.equal(ctrl.update(oversized,{phase:"final"}).committed,false);
    assert.equal(error.code,"ANIMATION_LIMIT");
    error=null;
    draw(9300);
    assert.equal(ball.props.cx,95,"a rejected animation must preserve the last valid one");
    ctrl.destroy();runtime.destroy();
    assert.equal(queue.size,0);
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.IntersectionObserver;
  }
  console.log("test_dil_p1.cjs: ALL PASSED");
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
