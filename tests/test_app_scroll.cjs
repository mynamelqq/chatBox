const assert = require("node:assert/strict");

module.exports = async function testAppScroll(page) {
  const browser = page.context().browser();
  const errors = [];
  for (const deviceScaleFactor of [1, 1.25, 1.5, 2]) {
    const tab = await browser.newPage({deviceScaleFactor, viewport:{width:1100,height:780}});
    tab.setDefaultTimeout(7000);
    tab.on("pageerror", error=>errors.push(error.message));
    try {
      const start = '~~~app-render\n<html><body><main><h3>房贷计算器</h3>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr"><label>首付比例</label>' +
        '<input type="range" style="width:100%"></div><section style="height:850px">贷款方案</section>';
      const body = '<section style="height:500px">月供</section>';
      const end = '<footer>明细</footer></main><script>void 0</script></body></html>\n~~~';
      const messages = [{id:1,role:"user",content:"计算"},{id:2,role:"assistant",reply_to:1,content:start+body+end}];
      const save = await require("./chat_fixture.cjs")(tab,messages,errors);
      await tab.fill("#message-input","计算");
      await tab.press("#message-input","Enter");
      await tab.waitForFunction(()=>window.pushText);
      const send = text => tab.evaluate(t=>pushText(t),text);
      const pos = ()=>tab.locator(".conversation").evaluate(el=>el.scrollTop);
      const assertFits = async selector => {
        const frame = tab.frameLocator(selector);
        await frame.locator("main").waitFor();
        await frame.locator("body").evaluate(async el=>{
          const root = document.documentElement;
          for (let i=0; i<80; i++) {
            if (root.scrollHeight <= root.clientHeight+1 &&
                el.getBoundingClientRect().bottom <= innerHeight+1) return;
            await new Promise(r=>setTimeout(r,40));
          }
          throw Error("Clipped frame: "+JSON.stringify([innerHeight,root.scrollHeight,root.clientHeight]));
        });
        assert.ok(await frame.locator("body").evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1));
      };
      await send(start);
      await tab.frameLocator("iframe[data-preview]").getByText("贷款方案").waitFor();
      await assertFits("iframe[data-preview]");
      const top = await pos();
      await send(body);
      await tab.frameLocator("iframe[data-preview]").getByText("月供").waitFor();
      await assertFits("iframe[data-preview]");
      assert.equal(await pos(),top);
      await send(end);
      save();
      await tab.evaluate(()=>stop(true));
      await tab.waitForSelector(".message-assistant:not(.is-streaming)");
      await tab.waitForSelector("iframe[data-preview]",{state:"detached"});
      await assertFits("iframe");
      assert.equal(await pos(),top);
      await tab.setViewportSize({width:390,height:780});
      await tab.frameLocator("iframe").locator("main").evaluate(el=>el.style.paddingBottom="350px");
      await assertFits("iframe");
      assert.equal(await tab.frameLocator("iframe").locator("body").evaluate(()=>scrollY),0);
    } finally { await tab.close(); }
  }
  assert.deepEqual(errors,[]);
};

if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
