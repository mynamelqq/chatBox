const assert = require("node:assert/strict");

module.exports = async function testP0(page) {
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const prose = "#### 说明\n\n*斜体* ~~删除~~ [链接](https://example.org) [危险](javascript:alert(1))\n\n" +
    "> 引用\n\n---\n\n- [x] 完成\n- [ ] 待办\n\n" +
    "内联 $x^2$ 与 \\(a+b\\)\n\n$$\n\\frac{1}{2}\n$$\n\n\\[x=2\\]\n\n" +
    "|产品|数量|\n|---|---:|\n|甲|1|\n\n<script>alert(2)</script>\n\n";
  const code = "const value = '<b>';\n";
  const spec = type => ({type,title:"月销量",labels:["甲","乙","丙"], series:[{name:"销量",data:
    ({scatter:[[1,2]],sankey:[[0,1,4],[1,2,3]],gauge:[35],candlestick:Array(3).fill([2,3,1,4])})[type] || [20,35,50]}]});
  const fence = (kind, body) => "~~~"+kind+"\n"+body+"\n~~~\n";
  const content = prose + fence("js",code.trimEnd()) + fence("chart-render",JSON.stringify(spec("line"))) +
    fence("app-render",'<!doctype html><html><body><input type="text"><script>document.querySelector("input").value="初始";</script></body></html>') + fence("chart-render","{}");
  const save = await require("./chat_fixture.cjs")(page,[{id:1,role:"user",content:"测试"},{id:2,role:"assistant",content}],errors);
  save();
  async function reopen() {
    await page.reload();
    await page.waitForSelector(".message-assistant");
  }
  await reopen();
  const msg = page.locator(".message-assistant .message-content");
  await msg.locator(".hljs-keyword").waitFor();
  await msg.locator(".katex").first().waitFor();
  for (const selector of ["h4","em","s","blockquote","hr","a","input:checked","th:nth-child(2)",".hljs-keyword"]) {
    assert.equal(await msg.locator(selector).count(),1,selector);
  }
  assert.equal(await msg.locator("script,[href^='javascript:']").count(),0);
  assert.equal(await msg.locator(".katex").count(),4);
  assert.equal(await msg.locator(".katex-display").count(),2);
  await page.evaluate(async () => {
    const {renderProse} = await import("/static/render/markdown.js");
    const node = document.createElement("div");
    renderProse(node,"## 1. 什么是引用？\n\n### **12、其他情况**\n\n## 1.2 版本\n\n## 2. Example\n\n1. 普通步骤",()=>{});
    const sections = [...node.querySelectorAll("h2,h3")].map(h=>h.textContent);
    if (sections.join("|") !== "一、什么是引用？|12、其他情况|1.2 版本|2. Example" ||
        !node.querySelector("ol > li")) throw Error("section numbering");
    const phrases = "- 理解**“它”**时，“小猫”可能很重要；\n- 理解**“追”**时，“小猫”和“球”可能很重要；\n- 理解动作是否发生时，**“没有”**非常重要。";
    for (const source of [phrases, phrases.replaceAll("*","\\*")]) {
      renderProse(node,source,()=>{});
      if ([...node.querySelectorAll("li strong")].map(el=>el.textContent).join("") !== "“它”“追”“没有”" ||
          node.textContent.includes("*")) throw Error("quoted Chinese emphasis");
    }
    renderProse(node,"\x60**“示例”**\x60 和 \\*\\*普通文本\\*\\* 和 **“未结束”",()=>{});
    if (node.querySelector("strong") || node.querySelector("code")?.textContent !== "**“示例”**")
      throw Error("literal or incomplete emphasis");
    const left = "\\mathrm{Attention}(Q,K,V)";
    const right = "\\mathrm{softmax}\\left(\\frac{QK^\\top}{\\sqrt{d_k}}\\right)V";
    for (const [open,close] of [["\\[","\\]"],["$$","$$"]]) {
      const source = "公式如下\n"+open+"\n"+left+"\n=\n\n"+right+"\n"+close+"\n说明";
      renderProse(node,source,()=>{});
      if (node.querySelector("h1") || !node.querySelector(".katex-display annotation")?.textContent.includes("=") ||
          !node.textContent.trimEnd().endsWith("说明")) throw Error("multiline Attention display");
    }
    renderProse(node,"# [ "+left+"\n\n"+right+" ]\n\n标题\n=\n\n[链接](https://example.org)",()=>{});
    if (!node.querySelector(".katex-display") || node.querySelector("h1")?.textContent !== "标题" ||
        !node.querySelector("a")) throw Error("copied formula and ordinary Markdown");
  });
  await msg.frameLocator("iframe:not([data-staging])").locator("input").waitFor();
  await msg.locator(".chart-stage canvas").first().waitFor();
  await page.evaluate(()=>document.fonts.ready.then(()=>true));
  await require("./chat_fixture.cjs").scrollToTop(page);
  assert.equal(await msg.locator(".render-code code").textContent(),code);
  await msg.locator(".render-chart").last().locator(".repair-action").waitFor();
  assert.equal(await msg.locator(".render-tools, [download], .render-shell > header, .render-app pre").count(),0);
  await page.locator(".message-assistant .message-actions button").first().evaluate(b=>b.click());
  const copied = await page.evaluate(()=>window.copied);
  assert.ok(copied.includes(code) && !copied.includes("app-render") && !copied.includes("chart-render") && !copied.includes("<input"));
  const field = msg.frameLocator("iframe").locator("input");
  await field.fill("保留");
  await page.setViewportSize({width:375,height:800});
  assert.equal(await field.inputValue(),"保留");
  assert.ok(await msg.evaluate(el=>el.scrollWidth <= el.clientWidth+1));
  const types = require("../web/render/catalog.json").chart.types;
  await page.evaluate(async specs=>{
    const {parseChart} = await import("/static/render/chart.js");
    for (const data of [[[0,1,5],[1,0,3]],[[0,9,2]]]) {
      let rejected = false;
      try { parseChart(JSON.stringify({type:"sankey",labels:["甲","乙"],series:[{data}]})); }
      catch { rejected = true; }
      if (!rejected) throw Error("invalid sankey accepted");
    }
    const instance = echarts.getInstanceByDom(document.querySelector(".chart-stage"));
    for (const spec of specs) {
      instance.setOption(parseChart(JSON.stringify(spec)).option,true);
      if (!instance.getDataURL().startsWith("data:image/png")) throw Error(spec.type);
    }
  },types.map(spec));
  await page.route("**/catalog.json",r=>r.abort());
  await reopen();
  await msg.locator("h4").waitFor();
  assert.equal(await msg.locator("iframe").count(),0);
  assert.equal(await msg.locator(".render-code").count(),1);
  assert.equal(await msg.getByText("组件暂时不可用").count(),3);
  assert.deepEqual(errors,[]);
};

if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
