const assert = require("node:assert/strict");
const mockChat = require("./chat_fixture.cjs");

module.exports = async function testWebSearch(page) {
  const errors = [], saved = [];
  page.setDefaultTimeout(6000);
  page.on("pageerror", error => errors.push(error.message));
  const save = await mockChat(page, saved, errors);
  assert.equal(await page.locator("#quick-web").isVisible(), false);
  const settings = { web_available: true, web_enabled: true, model: "demo", provider_format: "openai",
    active_profile_id: "default", thinking_level: "medium" };
  await page.route("**/api/settings", route => {
    if (route.request().method() === "PATCH") Object.assign(settings, route.request().postDataJSON());
    return route.fulfill({json:settings});
  });
  await page.route("**/api/profiles", route => route.fulfill({json:[{id:"default",model:"demo",name:"默认"}]}));
  await page.route("**/favicon.ico", route => route.fulfill({status:404}));
  await page.reload();
  const toggle = page.locator("#quick-web");
  await toggle.click();
  await page.waitForSelector('#quick-web[aria-pressed="false"]');
  assert.equal(settings.web_enabled, false);
  await toggle.click();
  await page.waitForSelector('#quick-web[aria-pressed="true"]');
  const question = "搜索资料";
  await page.fill("#message-input", question);
  await page.press("#message-input", "Enter");
  await page.waitForFunction(() => window.pushFrame);
  const web = { search: "ok", sources: [1,2,3,4].map(id => ({
    id, site:"example.org", searched:true, url:"https://example.org/" + id,
    title:"资料 " + id, description:"<script>无害文本</script>"
  })) };
  await page.evaluate(web => pushFrame({web}), {...web, sources:web.sources.slice(0,2)});
  const panel = page.locator(".web-results");
  await panel.locator("summary").click();
  await page.evaluate(web => {
    window.firstCard = document.querySelector(".web-card");
    pushFrame({web});
    pushText("示例 [[we");
  }, web);
  const answer = "示例 [[web:1]] 和 [[web:2]]。\n\n代码 `[[web:3]]` 和无效来源 [[web:99]]。";
  await page.evaluate(text => pushText(text), answer.slice("示例 [[we".length));
  await page.locator(".web-cite").nth(1).waitFor();
  assert.equal(await panel.count(),1);
  assert.equal(await panel.locator(".web-card").count(),4);
  assert.equal(await panel.locator("summary").innerText(),"已搜索 4 个网页");
  assert.ok(await page.evaluate(() => firstCard === document.querySelector(".web-card")));
  saved.push({id:1,role:"user",content:question},{id:2,role:"assistant",reply_to:1,content:answer,web});
  save();
  await page.evaluate(() => stop(true));
  await page.locator(".is-streaming").waitFor({state:"detached"});
  assert.equal(await panel.evaluate(el => el.open),true);
  assert.equal(await page.locator(".web-cite").count(),2);
  assert.equal(await page.locator(".message-content code").textContent(),"[[web:3]]");
  await page.locator('.message-assistant button[aria-label="复制消息"]').click();
  const copied = await page.evaluate(() => window.copied);
  assert.ok(copied.includes(web.sources[0].url));
  assert.ok(copied.includes("[[web:3]]"));
  assert.ok(!copied.includes("[[web:99]]"));
  const cite = page.locator(".web-cite").first();
  assert.equal(await cite.getAttribute("href"),web.sources[0].url);
  await cite.hover();
  await page.locator(".web-preview").waitFor();
  assert.equal(await page.locator(".web-preview span").innerText(),web.sources[0].description);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".web-preview").count(),0);
  await page.setViewportSize({width:375,height:750});
  settings.web_available = false;
  await mockChat.reopen(page);
  assert.equal(await toggle.isVisible(),false);
  assert.equal(await panel.evaluate(el => el.open),false);
  await panel.locator("summary").click();
  const cards = page.locator(".web-card");
  assert.equal(await cards.count(),4);
  assert.equal((await cards.nth(0).boundingBox()).y,(await cards.nth(1).boundingBox()).y);
  assert.ok((await cards.nth(2).boundingBox()).y > (await cards.nth(0).boundingBox()).y);
  assert.equal(await page.locator(".web-cite").count(),2);
  saved[1].web = {search:null,sources:[{...web.sources[0],searched:false}]};
  await mockChat.reopen(page);
  assert.equal(await panel.count(),0);
  assert.equal(await page.locator(".web-cite").count(),1);
  assert.deepEqual(errors,[]);
};

if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
