const assert = require("node:assert/strict");
const fixture = require("./chat_fixture.cjs");

module.exports = async function testMessageImages(page) {
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const image = {
    media_type: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  };
  const save = await fixture(page, [
    {id: 1, role: "user", content: "文字", images: [image, {...image, name: "第二张"}]},
    {id: 2, role: "assistant", content: "收到"},
    {id: 3, role: "user", content: "", images: [image]},
    {id: 4, role: "assistant", content: "收到"},
  ], errors);
  save();
  await fixture.reopen(page);
  const user = page.locator(".message-user").first();
  const text = user.locator(".message-content");
  const photos = user.locator(".message-images img");
  assert.equal(await text.innerHTML(), "文字");
  assert.equal(await page.locator(".message-user").last().locator(".message-content").isVisible(), false);
  for (const width of [1280, 360]) {
    await page.setViewportSize({width, height: 800});
    const [a, b] = await photos.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()));
    assert.ok(a.top === b.top && a.right < b.left && b.right <= width);
    assert.ok(b.bottom < (await text.boundingBox()).y);
    await photos.last().click();
    const preview = page.getByRole("dialog", {name: "第二张"});
    await preview.waitFor();
    const full = await preview.locator("img").boundingBox();
    assert.ok(full.width > b.width && full.width <= width);
    if (width === 1280) await page.keyboard.press("Escape");
    else await preview.getByRole("button").click();
    await preview.waitFor({state: "detached"});
  }
  await user.locator(".message-edit").click();
  await user.locator(".message-editor").waitFor();
  assert.equal(await photos.count(), 2);
  assert.deepEqual(errors, []);
};

if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
