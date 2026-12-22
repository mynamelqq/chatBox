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
  for (const [layout,n] of Object.entries({single:1,row:3,grid:4,hero:3,masonry:4,carousel:5})) {
    await send("~~~image-render\n"+JSON.stringify({layout, items:Array.from({length:n},(_,i)=>({
      ...params,query:"view"+i,title:"景色"+i
    }))})+"\n~~~\n");
    await page.locator('[data-layout="'+layout+'"] img').first().waitFor();
  }
  const rects = layout => page.locator('[data-layout="'+layout+'"] .image-tile').evaluateAll(
    tiles => tiles.map(tile => tile.getBoundingClientRect().toJSON()));
  for (const width of [1200,390]) {
    await page.setViewportSize({width,height:800});
    const [a,b,c] = await rects("row");
    assert(a.x < b.x && b.x < c.x && a.y === c.y);
    assert((await rects("single"))[0].width > a.width*2);
    const grid = await rects("grid");
    assert(grid[0].y === grid[1].y && grid[2].y > grid[0].y);
    const hero = await rects("hero");
    const available = await page.locator(".render-image:has([data-layout=hero])").evaluate(el => el.clientWidth);
    for (const layout of ["single","row","grid","masonry","carousel"]) {
      const gallery = page.locator('[data-layout="'+layout+'"]');
      assert.equal(await gallery.evaluate(el => el.clientWidth), Math.min(520, available));
    }
    assert((await rects("carousel"))[0].width <= 224);
    assert((await rects("list"))[0].width <= 96);
    assert(Math.abs(hero[1].right - hero[0].left - Math.min(520, available)) < 1);
    assert(Math.abs(hero[0].width - 2*hero[1].width) < 1);
    assert(Math.abs(hero[0].height - 1.5*hero[0].width) < 1);
    assert(hero[0].y === hero[1].y && hero[1].x === hero[2].x);
    assert(hero[2].y > hero[1].bottom && hero[2].bottom < hero[0].bottom);
    const masonry = await rects("masonry");
    assert(masonry[0].height > masonry[1].height);
    assert(await page.locator('[data-layout="carousel"]').evaluate(el=>el.scrollWidth > el.clientWidth));
  }
  await page.evaluate(()=>stop(true));
  await page.getByText("后续文字").waitFor();
  assert.deepEqual(calls.slice(0,2), [params, {...params,type:"web"}]);
  assert.equal(calls.length,6);
  assert.deepEqual(errors, []);
};
