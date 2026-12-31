const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

function modUrl(rel) {
  return pathToFileURL(path.join(__dirname, "..", rel)).href;
}

async function main() {
  const catalogMod = await import(modUrl("web/dil/catalog.js"));
  const exprMod = await import(modUrl("web/dil/expr.js"));
  const parserMod = await import(modUrl("web/dil/parser.js"));
  {
    const {parse} = await import(modUrl("web/html/parse.js"));
    const limits = require("../web/render/catalog.json").app.limits;
    const source = '<html><body><main>' + 'x'.repeat(100000) + '<p>item</p>'.repeat(2876) +
      '<script>void 0</script></main></body></html>';
    assert.equal(parse(source, limits)[0].children[0].children[0].children.length, 2878);
    assert.ok(parse(source.replace('</main></body></html>', ''), limits, true, true, true).length);
    assert.throws(() => parse('<html><body>' + '<p>item</p>'.repeat(4000) +
      '<script>void 0</script></body></html>', limits));
  }
  {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async url => new Response(require("node:fs").readFileSync(url));
    const {splitMessageBlocks} = await import(modUrl("web/render/protocol.js"))
      .finally(() => { globalThis.fetch = originalFetch; });
    for (const src of ["<box>ok</box></box>", "{#if true}ok{/if}\n{/if}",
                       "<svg><g></g></g>{#if true}<rect/>{/if}{/if}</svg>"]) {
      const message = src + "\n\n正文";
      let cache = null;
      for (let n = 1; n <= message.length; n++) {
        const part = message.slice(0,n);
        const result = splitMessageBlocks(part,true,cache);
        assert.deepEqual(result.blocks, splitMessageBlocks(part,true).blocks);
        cache = result.cache;
      }
      const [block, prose] = splitMessageBlocks(message,false).blocks;
      assert.equal(block.source,src);
      assert.equal(prose.source.trim(),"正文");
      const {diagnostics} = parserMod.parseDil(block.source);
      assert.ok(diagnostics.length && diagnostics.every(d=>d.severity==="warning"));
    }
    assert.ok(parserMod.parseDil("<box><row></box></row>").diagnostics.some(d=>d.severity==="error"));
    assert.equal(splitMessageBlocks("{/if}",false).blocks[0].kind,"prose");
  }

  // 1. Catalog 4-layer schema verification
  const catalog = await catalogMod.loadDilCatalog();
  assert.equal(catalog.protocol, "DIL");
  assert.equal(catalog.version, "2.0");
  assert.ok(catalog.components && catalog.capabilities && catalog.runtime && catalog.security);
  const tags = catalogMod.getAllowedDilTags(catalog);
  for (const required of ["box", "row", "grid", "segmented-control", "slider", "checkbox", "button", "svg", "AsyncImage", "Chart", "scope"]) {
    assert.ok(tags.has(required), `missing tag ${required}`);
  }

  // 2. L2 Security Red-Team Tests (Zero eval / Zero new Function)
  const blockedExpressions = [
    "window.alert(1)",
    "globalThis.fetch('https://evil.com')",
    "document.cookie",
    "eval('1+1')",
    "Function('return 1')()",
    "({}).constructor.constructor('return 1')()",
    "({}).__proto__",
    "arr['constructor']",
    "arr['__proto__']",
    "new Date()",
    "async () => 1",
    "Promise.resolve(1)",
    "/^(a+)+$/.test('aaaaaaaaaaaaaaaaaaaaaaaaaaaa!')",
    "(() => { while(true) {} })()",
    "(() => { for(let i=0;i<10;i++){} })()",
    "this.x",
    "({ get x() { return 1; } }).x",
    "x = 123",
  ];
  for (const bad of blockedExpressions) {
    let rejected = false;
    try {
      const compiled = exprMod.compileExpression(bad);
      exprMod.evaluateAst(compiled.ast, [{ arr: [1, 2], x: 1 }]);
    } catch (err) {
      assert.equal(err.name, "DilDiagnosticError", `expected DilDiagnosticError for: ${bad}`);
      rejected = true;
    }
    assert.ok(rejected, `security expression must be rejected: ${bad}`);
  }

  // Getter side effect on host-supplied object must also be blocked at runtime
  {
    let getterCalled = false;
    const trap = {};
    Object.defineProperty(trap, "secret", {
      enumerable: true,
      get() { getterCalled = true; return "leaked"; },
    });
    assert.throws(() => {
      exprMod.evaluateExpression("trap.secret", [{ trap }]);
    }, err => err.code === "SECURITY_GETTER_BLOCKED");
    assert.throws(() => exprMod.evaluateExpression("JSON.stringify(trap)", [{trap}]),
      err => err.code === "SECURITY_GETTER_BLOCKED");
    assert.equal(getterCalled, false, "getter must never execute");
  }

  {
    const calc = code => exprMod.evaluateExpression(code, []);
    assert.equal(calc("Math.hypot(3,4)"), 5);
    assert.equal(calc("Math.max(2,7,-1)"), 7);
    assert.equal(calc("String.fromCharCode(65, 66)"), "AB");
    assert.equal(calc('[0,1].map(i => String.fromCharCode(65+i)).join("")'), "AB");
    assert.throws(() => calc("String.fromCharCode.constructor"), err => err.code.startsWith("SECURITY_"));
    assert.throws(() => exprMod.evaluateExpression("String.fromCharCode(65,66)", [],
      { limits: { maxStringLength: 1 } }), err => err.code === "STRING_LIMIT_EXCEEDED");
    assert.equal(calc("[1,2,3].reduce((a,b)=>a+b)"), 6);
    assert.equal(calc("[1,2,3].slice(1).join()"), "2,3");
    assert.equal(calc("JSON.stringify(Array.from([1,2], x=>x*2))"), "[2,4]");
    assert.equal(calc("Array.from([3,4]).concat([5]).join()"), "3,4,5");
    assert.equal(calc("String.fromCodePoint(128512).codePointAt(0)"), 128512);
    assert.equal(calc('" ababa ".trimStart().trimEnd().lastIndexOf("a")'), 4);
    assert.equal(calc('"abc".at(-1) + "abc".charAt(0) + "abc".charCodeAt(1)'), "ca98");
    assert.equal(calc("Number.isSafeInteger(Number.MAX_SAFE_INTEGER)"), true);
    assert.equal(calc("(123).toExponential(1)"), "1.2e+2");
    assert.equal(calc("Math.log1p(Math.expm1(1))"), 1);
    assert.equal(calc('Object.hasOwn({x:1},"x") && Object.is(NaN,NaN)'), true);
    assert.equal(calc("Array.of(1,2,1).lastIndexOf(1)"), 2);
    assert.equal(calc("[1,2].flatMap(x=>[x,x*2]).join()"), "1,2,2,4");
    assert.equal(calc("[[1,[2]],3].flat(2).join()"), "1,2,3");
    const items = [10, 2, 1];
    assert.deepEqual(exprMod.evaluateExpression("items.toSorted((a,b)=>a-b).toReversed()", [{items}]), [10,2,1]);
    assert.deepEqual(items, [10,2,1]);
    assert.deepEqual(calc("[3,1,2].toSorted()"), [1,2,3]);
    assert.throws(() => calc("[[1],[2]].toSorted()"), err => err.code === "SORT_COMPARATOR_REQUIRED");
    for (const code of ["[1,2].flatMap(x=>[x,x])", "[[1,2],[3,4]].flat()", "Array.of(1,2,3)"]) {
      assert.throws(() => exprMod.evaluateExpression(code, [], {limits:{maxArrayItems:2}}),
        err => err.code === "ARRAY_LIMIT_EXCEEDED");
    }
    assert.throws(() => exprMod.evaluateExpression("items.toSorted((a,b)=>a-b)", [{items}],
      {limits:{maxStepsPerEval:8}}), err => err.code === "STEP_LIMIT_EXCEEDED");
    assert.throws(() => calc('Object.hasOwn({},"constructor")'), err => err.code === "SECURITY_FORBIDDEN_KEY");
    assert.throws(() => calc("[1,2].sort()"), err => err.code === "NOT_CALLABLE");
  }

  // Side-effect host function blocked during render evaluation, allowed in event invoker
  {
    let count = 3;
    const setCount = exprMod.markHostFn(v => { count = v; }, { sideEffect: true, name: "setCount" });
    assert.throws(() => {
      exprMod.evaluateExpression("setCount(99)", [{ setCount }], { allowSideEffects: false });
    }, err => err.code === "SIDE_EFFECT_IN_RENDER");
    assert.equal(count, 3);

    const handler = exprMod.evaluateExpression("() => { setCount(count + 7); }", [{ setCount, count }]);
    const invoke = exprMod.createEventInvoker(handler);
    invoke();
    assert.equal(count, 10);
  }

  // Step budget and call depth limits
  {
    const compiled = exprMod.compileExpression("[1,2,3,4,5,6,7,8,9,10].map(a => [1,2,3,4,5,6,7,8,9,10].map(b => a * b))");
    assert.throws(() => {
      exprMod.evaluateAst(compiled.ast, [{}], { limits: { maxStepsPerEval: 50 } });
    }, err => err.code === "STEP_LIMIT_EXCEEDED");
  }

  // 3. Valid L2 expressions & @body parsing
  {
    const decls = exprMod.compileBodyStatement('const [mode, setMode] = DIL.useState("listpack"); const convert = count > 512 || longValue;');
    assert.equal(decls.length, 2);
    assert.equal(decls[0].kind, "state");
    assert.equal(decls[0].name, "mode");
    assert.equal(decls[0].setterName, "setMode");
    assert.equal(decls[1].kind, "derived");
    assert.equal(decls[1].name, "convert");
    assert.deepEqual(decls[1].deps.sort(), ["count", "longValue"]);

    // Explicit stable key
    const keyed = exprMod.compileBodyStatement('const [n, setN] = DIL.useState(10, "myKey")');
    assert.equal(keyed[0].explicitKey, "myKey");

    // Rich expression evaluation (arrays, Math, template strings, ternary)
    const val = exprMod.evaluateExpression(
      '`${items.filter(x => x > 2).map(x => Math.round(x * 1.5)).join(",")}`',
      [{ items: [1, 2, 3, 4] }]
    );
    assert.equal(val, "5,6");
  }

  // 4. Two-phase parser: full Redis Hash simulator + streaming slices
  const redisDil = `{@body const [mode,setMode] = DIL.useState("listpack")}
{@body const [count,setCount] = DIL.useState(3)}
{@body const [longValue,setLongValue] = DIL.useState(false)}
{@body const convert = count > 512 || longValue}
{@body const actualMode = convert ? "hashtable" : mode}

<box border radius="2xl" padding={3} gap={3}>
  <title size="xl">Redis Hash 内存结构模拟器</title>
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
  <slider min={1} max={600} step={1} value={count} onChange={setCount} />
  <checkbox checked={longValue} onChange={setLongValue} lineThrough={false}>
    存在超过 64 字节的 Field 或 Value
  </checkbox>
  {#if actualMode === "hashtable"}
    <box background="surface-secondary" radius="lg" padding={3} gap={2}>
      {#each ["name → Tom","age → 25"] as item,i}
        <row align="center" gap={2}>
          <text size="xs">桶 {i}: {item}</text>
        </row>
      {/each}
    </box>
  {:else}
    <svg viewBox="0 0 300 100" width="100%">
      <rect x="10" y="10" width="280" height="80" rx="8" fill="#DBEAFE" />
      <text x="150" y="55" text-anchor="middle">Listpack ({count})</text>
    </svg>
  {/if}
  <button block onClick={() => { setCount(3); setLongValue(false); setMode("listpack"); }}>
    重置模拟器
  </button>
</box>`;

  const committed = parserMod.parseDil(redisDil, { mode: "committed" });
  assert.equal(committed.diagnostics.length, 0, JSON.stringify(committed.diagnostics));
  const bodyNodes = committed.children.filter(n => n.type === "body");
  assert.equal(bodyNodes.length, 5);
  const rootBox = committed.children.find(n => n.type === "element" && n.tag === "box");
  assert.ok(rootBox);
  const ifNode = rootBox.children.find(n => n.type === "if");
  assert.ok(ifNode && ifNode.elseChildren);
  const svgNode = ifNode.elseChildren.find(n => n.type === "element" && n.tag === "svg");
  assert.ok(svgNode && svgNode.isSvg);
  const svgText = svgNode.children.find(n => n.type === "element" && n.tag === "text");
  assert.ok(svgText && svgText.isSvg, "SVG <text> must be marked isSvg: true");

  // Streaming slices must never crash and final streaming AST must structurally match committed AST
  for (let len = 1; len <= redisDil.length; len += 17) {
    const partial = parserMod.parseDil(redisDil.slice(0, len), { mode: "streaming" });
    assert.ok(Array.isArray(partial.children));
  }
  const fullStreaming = parserMod.parseDil(redisDil, { mode: "streaming" });
  assert.equal(fullStreaming.incompleteTail, false);
  assert.equal(fullStreaming.nodeCount, committed.nodeCount);

  // Unclosed tag in committed mode emits diagnostic
  const broken = parserMod.parseDil("<box><title>未闭合", { mode: "committed" });
  assert.ok(broken.diagnostics.some(d => d.code === "UNCLOSED_CONTAINER"));

  // 5. Fence-less splitDilRegions anti-false-positive tests
  const mixedMarkdown = [
    "# 比较与泛型",
    "",
    "当 `a < b` 且 a < b && c > d 时，泛型 `List<String>` 与普通文本 List<String> 以及 <div>原生HTML</div> 都不能触发 DIL。",
    "",
    "数学公式 $$x < y$$ 与 \\(a < b\\) 同样不受影响，普通 JSON {a: 1} 也不受影响。",
    "",
    "<box border radius=\"lg\" padding={3}>",
    "  <title>真正的 DIL 组件</title>",
    "  <text>内容</text>",
    "</box>",
    "",
    "后面的普通总结段落。",
  ].join("\n");

  const regions = parserMod.splitDilRegions(mixedMarkdown, false);
  assert.equal(regions.length, 3, `expected prose-dil-prose, got ${JSON.stringify(regions.map(r => r.kind))}`);
  assert.equal(regions[0].kind, "prose");
  assert.ok(regions[0].source.includes("List<String>") && regions[0].source.includes("<div>"));
  assert.equal(regions[1].kind, "dil");
  assert.equal(regions[1].phase, "final");
  assert.ok(regions[1].source.startsWith("<box") && regions[1].source.endsWith("</box>"));
  assert.equal(regions[2].kind, "prose");
  assert.ok(regions[2].source.includes("后面的普通总结段落"));

  // Consecutive @body + <box> merge into one DIL region
  const merged = parserMod.splitDilRegions("开头\n\n{@body const [a,setA] = DIL.useState(1)}\n\n<box><text>{a}</text></box>\n\n结尾", false);
  assert.deepEqual(merged.map(r => r.kind), ["prose", "dil", "prose"]);

  // Nested fenced code blocks inside <grid><card> MUST stay inside the DIL container!
  const nestedFenceDil = [
    '<grid columns="2">',
    "<card>",
    "<badge>String</badge>",
    "",
    "用 **String**",
    "",
    "```text",
    "验证码、缓存、计数器、锁",
    "```",
    "</card>",
    "<card>",
    "<badge>Hash</badge>",
    "",
    "```jsx",
    "<box>代码样例不解析</box>",
    "```",
    "</card>",
    "</grid>",
  ].join("\n");
  const nestedConsumed = parserMod.consumeTopLevelDilConstruct(nestedFenceDil, 0, false);
  assert.equal(nestedConsumed.status, "ok");
  assert.equal(nestedConsumed.end, nestedFenceDil.length);
  const nestedAst = parserMod.parseDil(nestedFenceDil, { mode: "committed" });
  assert.equal(nestedAst.diagnostics.length, 0, JSON.stringify(nestedAst.diagnostics));
  const gridEl = nestedAst.children.find(n => n.type === "element" && n.tag === "grid");
  assert.ok(gridEl);
  assert.equal(gridEl.children.filter(n => n.type === "element" && n.tag === "card").length, 2);

  // 6. Raw <WebApp> HTML/CSS/JS parsing & top-level consumption (must preserve JS braces, <, blank lines)
  const webAppDil = [
    '<WebApp title="演示应用" height={260}>',
    '<style>.box { padding: 8px; }</style>',
    '<div class="box"><button id="b">点我</button><span id="out">0</span></div>',
    '',
    '<script>',
    'let n = 0;',
    'document.getElementById("b").addEventListener("click", () => {',
    '  if (n < 5) { n++; document.getElementById("out").textContent = String(n); }',
    '});',
    '</script>',
    '</WebApp>',
  ].join("\n");
  const webAppConsumed = parserMod.consumeTopLevelDilConstruct(webAppDil, 0, false);
  assert.equal(webAppConsumed.status, "ok");
  assert.equal(webAppConsumed.end, webAppDil.length);
  const webAppAst = parserMod.parseDil(webAppDil, { mode: "committed" });
  assert.equal(webAppAst.diagnostics.length, 0, JSON.stringify(webAppAst.diagnostics));
  const webAppEl = webAppAst.children.find(n => n.type === "element" && n.tag === "WebApp");
  assert.ok(webAppEl && webAppEl.children.length === 1 && webAppEl.children[0].raw === true);
  assert.ok(webAppEl.children[0].value.includes("if (n < 5)"));
  const webAppStreaming = parserMod.parseDil(webAppDil.slice(0, 80), { mode: "streaming" });
  const webAppPartial = webAppStreaming.children.find(n => n.type === "element" && n.tag === "WebApp");
  assert.ok(webAppPartial && webAppPartial.implicitClose === true);

  // 7. UTF-16 <-> Unicode codepoint offset roundtrip (CJK + Emoji surrogate pairs)
  const emojiText = "你好 🚀✨ <box>内容🎉</box>";
  const boxUtf16 = emojiText.indexOf("<box>");
  const boxCp = parserMod.utf16ToCodePoint(emojiText, boxUtf16);
  assert.equal(boxCp, Array.from(emojiText.slice(0, boxUtf16)).length);
  assert.equal(parserMod.codePointToUtf16(emojiText, boxCp), boxUtf16);

  console.log("test_dil_p0.cjs: ALL PASSED");
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
