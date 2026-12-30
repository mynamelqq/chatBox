const assert = require("node:assert/strict");
const mockChat = require("./chat_fixture.cjs");

module.exports = async function testStreamLists(page) {
  page.setDefaultTimeout(6000);
  const messages = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const save = await mockChat(page, messages, errors);
  await page.fill("#message-input", "列表");
  await page.press("#message-input", "Enter");
  await page.waitForFunction(() => window.pushText);
  const reply = page.locator(".message-assistant");
  const conversation = page.locator(".conversation");
  const top = () => conversation.evaluate(el => el.scrollTop);
  let source = "";
  async function send(part) {
    source += part;
    await page.evaluate(text => pushText(text), part);
    await page.waitForFunction(text =>
      document.querySelector(".message-assistant")?.dataset.renderedContent === text, source);
  }

  await send(Array.from({length: 32}, (_, i) => (i + 1) + ". 内容").join("\n") + "\n\n");
  const initial = await top();
  assert.ok(initial > 0);
  for (const part of ["3", "3", ".", " "]) {
    await send(part);
    assert.equal(await top(), initial);
  }
  await send("父项");
  const parent = await top();
  assert.ok(parent > initial);
  await send("\n    -");
  assert.equal(await reply.locator("h2").count(), 0);
  assert.equal(await top(), parent);
  await send(" 子项");
  assert.equal(await reply.locator("ol > li > ul > li").count(), 1);
  assert.ok(await top() > parent);

  await conversation.evaluate(el => {
    el.dispatchEvent(new WheelEvent("wheel", {deltaY: -100}));
    el.scrollTop -= 100;
  });
  const reading = await top();
  await send("\n34. 末项\n\n2026");
  assert.equal(await top(), reading);
  messages.push({id:1, role:"user", content:"列表"},
    {id:2, role:"assistant", reply_to:1, content:source});
  save();
  await page.evaluate(() => stop(true));
  await page.waitForSelector(".message-assistant:not(.is-streaming)");
  const content = reply.locator(".message-content");
  const final = await content.innerText();
  assert.match(final, /2026$/);
  await mockChat.reopen(page);
  assert.equal(await content.innerText(), final);
  assert.equal(await reply.locator("ol > li").count(), 34);
  assert.deepEqual(errors, []);
};

if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
