const assert = require("node:assert/strict");

module.exports = async function testComposition(page) {
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  const chart = '~~~chart-render\n{"type":"bar","stacked":true,"unit":"MB","labels":["A","B"],"series":[{"data":[1,2]},{"data":[3,4]}]}\n~~~\n';
  const named = chart.replace('{"type"', '{"id":"memory-usage","type"');
  const svg = '~~~svg-render\n<svg id="key" viewBox="0 0 100 50"><title>图例</title><circle cx="25" cy="25" r="12"/></svg>\n~~~\n';
  const card = `~~~html-render
<section data-ui="grid" data-min-width="200">
  <div data-ui="column">
    <div data-control="number" data-key="total" data-max="4096" data-value="1024">堆内存</div>
    <div data-control="slider" data-key="p" data-value="35">占比</div>
    <span data-calc="round(total*p/100)"></span>
    <span data-calc="total-round(total*p/100)"></span>
    <div data-control="stepper" data-key="stage" data-max="1">步骤</div>
    <div data-ui="row" data-show="stage=1">第二步</div>
    <div data-control="reset">恢复默认值</div>
  </div>
  <div data-visual-ref="memory-usage"></div>
</section>
<div data-visual-ref="key"></div>
<div data-visual-ref="chart-1">已经引用</div>
<div data-visual-ref="image-2">暂无配图</div>
~~~
`;
  const save = await require("./chat_fixture.cjs")(page,[{id:1,role:"user",content:"内存"},
    {id:2,role:"assistant",content:chart+named+svg+card,reply_to:1}],errors);
  await page.fill("#message-input","内存");
  await page.press("#message-input","Enter");
  await page.waitForFunction(()=>window.pushText);
  await page.evaluate(t=>pushText(t),named+svg+card);
  const canvas = page.locator(".layout-card .chart-stage canvas");
  await canvas.first().waitFor();
  await page.getByText("已经引用").waitFor();
  assert.equal(await page.locator(".layout-card .svg-card").count(),1);
  const outputs = page.locator(".layout-card [data-calc]");
  assert.deepEqual(await outputs.allTextContents(),["358","666"]);
  await page.getByRole("slider",{name:"占比"}).fill("50");
  await page.evaluate(()=>pushText("后续文字"));
  await page.getByText("后续文字").waitFor();
  assert.deepEqual(await outputs.allTextContents(),["512","512"]);
  assert.equal(await page.getByText("第二步").isVisible(),false);
  await page.getByRole("button",{name:"+",exact:true}).click();
  assert.equal(await page.getByText("第二步").isVisible(),true);
  await page.getByRole("button",{name:"恢复默认值"}).click();
  assert.equal(await page.getByText("第二步").isVisible(),false);
  assert.deepEqual(await outputs.allTextContents(),["358","666"]);
  const cols = ()=>page.locator(".layout-card [data-ui=grid]").evaluate(el=>
    new Set([...el.children].map(child=>child.getBoundingClientRect().left)).size);
  assert.equal(await cols(),2);
  await page.setViewportSize({width:375,height:800});
  assert.equal(await cols(),1);
  save();
  await require("./chat_fixture.cjs").reopen(page);
  await canvas.first().waitFor();
  assert.equal(await page.locator(".layout-card .render-chart").count(),2);
  assert.equal(await page.locator('.render-chart[slot="memory-usage"]').evaluate(el=>el.blockStart),chart.length);
  await page.getByText("暂无配图").waitFor();
  assert.deepEqual(errors,[]);
};
