const assert = require("node:assert/strict");
const { setupMockPage } = require("./test_dil.cjs");

const sample = `## 请求耗时

<card>
  <title>加载过程</title>
  <svg viewBox="0 0 440 84" caption="连接、传输和解析依次完成">
    <rect x="10" y="14" width="90" height="22" rx="4" fill="var(--svg-blue-stroke)"/>
    <rect x="103" y="14" width="230" height="22" rx="4" fill="var(--svg-teal-stroke)"/>
    <rect x="336" y="14" width="94" height="22" rx="4" fill="var(--svg-amber-stroke)"/>
    <g text-anchor="middle"><text x="55" y="63">连接</text><text x="218" y="63">传输</text><text x="383" y="63">解析</text></g>
  </svg>
  <grid columns={2}><metric label="平均耗时" value="42 ms"/><metric label="成功率" value="99.8%"/></grid>
</card>

| 线路 | 耗时 | 成功率 | 状态 |
| --- | --- | --- | :---: |
| 线路 A | 9 ms | 100% | 正常 |
| 线路 B | 125 ms | 99.6% | 正常 |

<grid columns={2}><grid-item colSpan={2}><text>全部线路</text></grid-item><text>东区</text><text>西区</text></grid>`;

async function openSample(page, content = sample, messages = []) {
  messages.push(
    {id:1, role:"user", content:"测试"},
    {id:2, role:"assistant", content},
  );
  const env = await setupMockPage(page, {messages});
  env.save();
  await env.reopen();
  await page.locator(".dil-mount").first().waitFor();
  if (content.includes("<callout")) await page.locator(".dil-callout").first().waitFor();
  return page.locator(".message-assistant .message-content").first();
}

async function measure(page, message, width) {
  await message.evaluate((el, w) => {
    el.style.cssText = `width:${w}px;max-width:none;flex:none`;
  }, width);
  await page.evaluate(() => document.fonts.ready.then(() =>
    new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  return {
    width: await message.evaluate(el => el.clientWidth),
    height: await message.locator(".dil-card").first().evaluate(el => el.offsetHeight),
    frames: await message.locator(".dil-card, .dil-svg-wrap, .dil-metric").evaluateAll(els =>
      els.filter(el => parseFloat(getComputedStyle(el).borderTopWidth)).length),
    columns: await message.locator(".dil-grid").evaluateAll(els =>
      els.map(el => getComputedStyle(el).gridTemplateColumns.split(" ").length)),
    align: await message.locator("tbody tr:first-child td").evaluateAll(els =>
      els.map(el => getComputedStyle(el).textAlign)),
  };
}
async function testVisualLayout(page) {
  const messages = [];
  const rows = Array.from({length: 16}, (_, i) =>
    `| ${i} | ${i} | ${i} | ${i} ${i ? "ms" : "s"} | ${i || "未知"} |`).join("\n");
  const message = await openSample(page, sample + `

<card padding="lg" gap="sm">
  <card border={true}><text size="xl">显式边框</text></card>
  <metric variant="soft" color="success" label="状态" value="在线"/>
  <callout title="说明" icon="info">保留图标</callout>
  <box padding={6} gap={7}><text>兼容</text></box>
</card>

<card variant="soft" border>
  <col>
    <row><icon name="folder"/><text>文件信息</text></row>
    <caption>文件属性</caption>
    <grid columns={2} minWidth={360}>
      <text>created_at</text><text color="muted">创建时间</text>
      <text>last_modified_timestamp</text><text color="muted">修改时间</text>
    </grid>
  </col>
</card>

| 数量 | 左对齐 | 居中 | 不同单位 | 混合 |
| --- | :--- | :---: | --- | --- |
${rows}`, messages);
  for (const width of [280, 320, 360, 640, 900]) {
    const stats = await measure(page, message, width);
    assert.equal(stats.width, width);
    assert.deepEqual(stats.columns, [width < 300 ? 1 : 2, width <= 360 ? 1 : 2, 2]);
    const cells = message.locator(".dil-grid").last();
    assert.ok(await cells.evaluate(grid => {
      const [key, value, nextKey, nextValue] = grid.children;
      return grid.scrollWidth <= grid.clientWidth &&
        key.offsetTop === value.offsetTop && nextKey.offsetTop === nextValue.offsetTop &&
        value.offsetLeft === nextValue.offsetLeft && value.offsetLeft > key.offsetLeft;
    }));
    assert.deepEqual(stats.align.slice(0, 4), ["start", "right", "right", "center"]);
    assert.deepEqual(stats.align.slice(4), ["right", "left", "center", "start", "start"]);
    assert.equal(await message.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
  }
  const style = (locator, prop) => locator.evaluate((el, key) => getComputedStyle(el)[key], prop);
  const first = message.locator(".dil-card").first();
  const second = message.locator(".dil-card").nth(1);
  const details = message.locator(".dil-card").last();
  assert.equal(await style(details, "borderTopWidth"), "1px");
  assert.equal(await style(details.locator(".dil-row .dil-text"), "fontWeight"), "600");
  assert.ok(await details.evaluate(card =>
    card.querySelector(".dil-caption").offsetLeft === card.querySelector(".dil-row .dil-text").offsetLeft));
  assert.equal(await style(first.locator(".dil-svg-wrap"), "borderTopWidth"), "0px");
  assert.equal(await style(first.locator(".dil-metric").first(), "borderTopWidth"), "0px");
  assert.equal(await style(second, "paddingTop"), "16px");
  assert.equal(await style(second, "gap"), "8px");
  assert.equal(await style(second.locator(".dil-card"), "borderTopWidth"), "1px");
  assert.equal(await style(second.locator(".dil-text").first(), "fontSize"), "18px");
  assert.notEqual(await style(second.locator(".dil-metric"), "backgroundColor"), "rgba(0, 0, 0, 0)");
  assert.equal(await second.locator(".dil-icon").isVisible(), true);
  assert.equal(await style(second.locator(".dil-box"), "paddingTop"), "24px");
  assert.equal(await style(second.locator(".dil-box"), "gap"), "7px");
  assert.equal(await style(message.locator(".table-long th").first(), "position"), "sticky");
  await message.getByRole("button", {name:"复制表格"}).first().click();
  assert.equal(await page.evaluate(() => window.copied),
    "线路\t耗时\t成功率\t状态\n线路 A\t9 ms\t100%\t正常\n线路 B\t125 ms\t99.6%\t正常");
  await message.getByRole("button", {name:"展开表格"}).first().click();
  assert.equal(await page.locator(".table-dialog tbody tr").count(), 2);
  await page.keyboard.press("Escape");
  await page.locator(".table-dialog").waitFor({state:"detached"});

  await page.fill("#message-input", "流式表格");
  await page.click("#send-button");
  await page.waitForFunction(() => typeof window.pushText === "function");
  const live = page.locator(".message-assistant").last();
  const start = "|项目|延迟|\n|---|---|\n|甲|10 ms|\n|乙|20 ms|\n";
  const end = "|丙|未知|\n";
  await page.evaluate(text => window.pushText(text), start);
  await live.locator("th.table-number").waitFor();
  assert.equal(await live.locator(".table-actions .stream-cursor").count(), 0);
  await page.evaluate(text => window.pushText(text), end);
  await live.locator("th.table-number").waitFor({state:"detached"});
  messages.push({id:3, role:"user", content:"流式表格"}, {id:4, role:"assistant", content:start + end});
  await page.evaluate(() => window.stop(true));
  await page.locator(".message-assistant.is-streaming").waitFor({state:"detached"});
  await live.getByRole("button", {name:"复制表格"}).click();
  assert.equal(await page.evaluate(() => window.copied), "项目\t延迟\n甲\t10 ms\n乙\t20 ms\n丙\t未知");
}
module.exports = Object.assign(testVisualLayout, { openSample, measure, sample });

if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await testVisualLayout(await browser.newPage({viewport:{width:1600, height:1100}})); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
