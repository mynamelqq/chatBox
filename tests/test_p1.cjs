const assert = require("node:assert/strict");

module.exports = async function testP1(page) {
  page.setDefaultTimeout(9000);
  const errors = [], files = [];
  page.on("pageerror", e=>errors.push(e.message));
  page.on("request", r=>files.push(new URL(r.url()).pathname));
  const fence = (k,s)=>"~~~"+k+"-render\n"+s+"\n~~~\n";
  const scene = fence("three",JSON.stringify(require("../web/render/catalog.json").three.example));
  const item = name=>"<section><h3>"+name+"</h3><p>"+name+"详情</p></section>";
  const layout = fence("html",["tabs","accordion"].map(k=>'<div data-ui="'+k+'">'+item("甲")+item("乙")+'</div>').join(""));
  const prefix = "📊 示例\n"+layout;
  const content = prefix + fence("chart","{") + scene;
  const messages = [{id:1,role:"user",content:"测试"},{id:2,role:"assistant",content,reply_to:1}];
  const save = await require("./chat_fixture.cjs")(page,messages,errors);
  assert(!files.some(f=>/katex|highlight|three.min|echarts.min|icons.json/.test(f)));
  save();
  await require("./chat_fixture.cjs").reopen(page);
  const frame = page.frameLocator(".render-three iframe");
  await frame.locator("main").waitFor();
  const canvas = frame.locator("canvas");
  assert.equal(await frame.locator("strong").textContent(),"圆锥与球");
  if (await canvas.count()) {
    const before = await canvas.screenshot();
    const rect = await canvas.boundingBox();
    await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
    await page.mouse.down();
    await page.mouse.move(rect.x+rect.width*.7,rect.y+rect.height*.7,{steps:6});
    await page.mouse.up();
    assert.notDeepEqual(await canvas.screenshot(),before,"rotation must repaint the scene");
    await frame.locator("input").fill("1.5");
    await frame.getByRole("button",{name:"正视"}).click();
    const front = await canvas.screenshot();
    await frame.getByRole("button",{name:"俯视"}).click();
    assert.notDeepEqual(await canvas.screenshot(),front);
    await frame.getByRole("button",{name:"复位"}).click();
    assert.equal(await frame.locator("input").inputValue(),"1");
    assert.ok(await canvas.evaluate(el=>el.width>0 && el.height>=350));
  } else assert.match(await frame.locator("main").textContent(), /WebGL/);
  await require("./chat_fixture.cjs").scrollToTop(page);
  await page.getByRole("tab",{name:"乙"}).click();
  await page.getByRole("tabpanel",{name:"乙"}).waitFor();
  await page.locator("summary").first().click();
  assert.equal(await page.locator("details[open]").count(),1);
  const repair = page.getByText("修复组件",{exact:true});
  await repair.click();
  await page.waitForFunction(()=>requests.length === 1);
  const request = await page.evaluate(()=>requests[0]);
  assert.equal(request.repair.kind,"chart");
  assert.equal(request.repair.start,Array.from(prefix).length);
  assert.equal(request.retry_of_message_id,2);
  const fixed = fence("chart",JSON.stringify(require("../web/render/catalog.json").chart.example));
  messages.push({id:3,role:"assistant",content:prefix+fixed+scene,reply_to:1});
  await page.evaluate(text=>{pushText(text);stop(true)},fixed);
  await page.locator(".render-chart canvas").first().waitFor();
  assert.equal(await page.locator(".message-assistant").count(),2);
  assert.equal(await page.locator(".repair-action").count(),1);
  messages.splice(1,2,{id:4,role:"assistant",content:fixed.repeat(18),reply_to:1});
  await require("./chat_fixture.cjs").reopen(page);
  await page.locator(".render-chart canvas").first().waitFor();
  assert.ok(await page.locator(".render-chart.deferred").count()>0);
  const top = page.locator(".render-chart").first();
  await top.scrollIntoViewIfNeeded();
  await top.locator("canvas").first().waitFor();
  assert.deepEqual(errors,[]);
};

if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
