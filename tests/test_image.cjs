const assert = require("node:assert/strict");

module.exports = async function testImage(page) {
  page.setDefaultTimeout(6000);
  const errors = [], calls = [];
  page.on("pageerror", e => errors.push(e.message));
  await require("./chat_fixture.cjs")(page, [], errors);
  await page.route("**/api/images/search", route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({json:{images:["missing", "ok"].map(name => ({
      thumbnail:"https://images.example/" + name, source:"https://example.com/item", credit:"Example"
    }))}});
  });
  await page.route("https://images.example/missing", route => route.abort());
  await page.route("https://images.example/ok", route => route.fulfill({
    contentType:"image/svg+xml", body:'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="180"/>'
  }));
  await page.fill("#message-input","推荐圣诞礼物");
  await page.press("#message-input","Enter");
  await page.waitForFunction(()=>window.pushText);
  const send = text => page.evaluate(t => pushText(t), text);
  const params = {query:"Christmas gift box", type:"stock", count:5};
  await send('~~~image-render\n' + JSON.stringify({...params,title:"礼物",description:"<b>装饰</b>"}));
  await page.getByText("正在准备图片").waitFor();
  assert.equal(calls.length, 0);
  await send("\n~~~\n");
  await page.locator(".image-card img").waitFor();
  assert.equal(await page.locator(".image-card a").getAttribute("href"), "https://example.com/item");
  assert.equal(await page.locator(".image-card b").count(), 0);
  await send("后续文字\n~~~image-render\n" + JSON.stringify({...params,type:"web"}) + "\n~~~\n");
  await page.locator(".image-card img").nth(1).waitFor();
  await page.evaluate(()=>stop(true));
  await page.getByText("后续文字").waitFor();
  assert.deepEqual(calls, [params, {...params,type:"web"}]);
  assert.deepEqual(errors, []);
};
