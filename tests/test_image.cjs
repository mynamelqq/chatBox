const assert = require("node:assert/strict");

module.exports = async function testImage(page) {
  page.setDefaultTimeout(6000);
  const errors = [], calls = [];
  page.on("pageerror", e => errors.push(e.message));
  await require("./chat_fixture.cjs")(page, [], errors);
  await page.route("**/api/images/search", route => {
    const params = route.request().postDataJSON();
    calls.push(params);
    if (params.query === "panel") return route.fulfill({json:{images:[{
      original:"https://images.example/full", thumbnail:"https://images.example/ok",
      source:"https://example.com/help",credit:"example.com"
    }]}});
    return route.fulfill({json:{images:["missing", "ok"].map(name => ({
      thumbnail:"https://images.example/" + name, source:"https://example.com/item", credit:"Example"
    }))}});
  });
  await page.route("https://images.example/missing", route => route.abort());
  await page.route("https://images.example/full", route => route.fulfill({
    contentType:"image/svg+xml", body:'<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="540"/>'
  }));
  await page.route("https://images.example/ok", route => route.fulfill({
    contentType:"image/svg+xml", body:'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="180"/>'
  }));
  await page.fill("#message-input","推荐圣诞礼物");
  await page.press("#message-input","Enter");
  await page.waitForFunction(()=>window.pushText);
  const send = text => page.evaluate(t => pushText(t), text);
  const params = {query:"Christmas gift box", type:"stock", count:5};
  await send('~~~image-render\n' + JSON.stringify({...params,title:"礼物",description:"<b>装饰</b>"}));
  await page.locator(".render-image .component-status.is-busy").waitFor();
  assert.equal(calls.length, 0);
  await send("\n~~~\n");
  await page.locator(".image-card img").waitFor();
  assert.equal(await page.locator(".image-card a").getAttribute("href"), "https://example.com/item");
  assert.equal(await page.locator(".image-card b").count(), 0);
  const formatted = {...params,title:"**示例**",description:
    "**第一行**与 `a_b`\n第二行 <img src=x> [链接](https://example.com) ![alt](x)"};
  await send("~~~image-render\n"+JSON.stringify(formatted)+"\n~~~\n");
  const tile = page.locator(".image-card").nth(1);
  await tile.locator("img").waitFor();
  assert.equal(await tile.locator("img").getAttribute("alt"),"示例");
  assert.equal(await tile.locator("p strong").innerText(),"第一行");
  assert.equal(await tile.locator("p br").count(),1);
  assert.equal(await tile.locator("p code").innerText(),"a_b");
  assert.equal(await tile.locator("p :is(img,a)").count(),0);
  assert.equal(await tile.locator("p strong").evaluate(node=>getComputedStyle(node).display),"inline");
  await send("后续文字\n~~~image-render\n" + JSON.stringify({...params,type:"web"}) + "\n~~~\n");
  await page.locator(".image-card img").nth(2).waitFor();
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
  await send('~~~image-render\n{"layout":"single","query":"panel","type":"web"}\n~~~\n');
  const wide = page.locator('[data-layout="single"] [data-type="web"]');
  await wide.locator("img").waitFor();
  assert.equal(await wide.locator("img").getAttribute("src"),"https://images.example/full");
  assert.equal(await wide.locator("a").getAttribute("href"),"https://example.com/help");
  for (const width of [390,1280]) {
    await page.setViewportSize({width,height:850});
    const [actual,expected,fit] = await wide.evaluate(el=>[el.clientWidth,el.closest(".render-image").clientWidth,
      getComputedStyle(el.querySelector("img")).objectFit]);
    assert.equal(actual,expected);
    assert.equal(fit,"contain");
  }
  await wide.locator("button.image-zoom").click();
  await page.locator("dialog img").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog img").waitFor({state:"detached"});
  const extra = Array.from({length:12}, (_,i) => ({query:"extra"+i, type:"web", count:12}));
  await send("~~~image-render\n"+JSON.stringify({layout:"grid",items:extra})+"\n~~~\n");
  await page.locator('[data-layout="grid"]').last().locator("img").nth(11).waitFor();
  assert.equal(calls.filter(call => call.count === 12).length,extra.length);
  const layouts = await page.evaluate(async()=>{
    const {prepareGallery} = await import("/static/render/image.js");
    const pick = description => prepareGallery(JSON.stringify({layout:"row",type:"stock",
      items:["first","second","third","fourth"].map(query=>({query,description}))}), new Map()).layout;
    return [pick("简短图注"),pick("这种选择适合桌面空间不大、又经常出差的人。")];
  });
  assert.deepEqual(layouts,["row","list"]);
  // Reuse a shortlist even after several distinct image groups.
  const groups = await page.evaluate(async () => {
    const {prepareGallery} = await import("/static/render/image.js");
    const searches = new Map();
    const group = (layout, ids) => prepareGallery(JSON.stringify({layout,
      items:ids.map(id => ({type:"web", query:"subject " + id, title:String(id)}))
    }), searches).entries.map(entry => entry.request);
    const main = group("list", [1,2,3,4,5]);
    const contrast = group("row", [6,7,8,9,10]);
    const mix = group("row", [1,3,5]);
    return [searches.size, contrast.every(Boolean), mix.every((request,i) => request === main[2*i])];
  });
  assert.deepEqual(groups,[10,true,true]);
  // The same query can appear in a shortlist or a visual recap without a new search.
  const reused = Array.from({length:4}, (_, i) => ({
    query:"panel", type:"web", title:"选项"+i, subtitle:"特点", description:"适用条件与建议"
  }));
  for (const layout of ["list","row"]) {
    await send("~~~image-render\n"+JSON.stringify({layout,items:reused})+"\n~~~\n");
    const group = page.locator('[data-layout="'+layout+'"]').last();
    await group.locator("img").nth(3).waitFor();
    assert.equal(await group.locator("p").first().innerText(),"适用条件与建议");
    for (const width of [1280,390]) {
      await page.setViewportSize({width,height:810});
      assert.ok(await group.evaluate(el=>el.scrollWidth<=el.clientWidth));
      const cells = await group.locator(".image-tile").evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().y));
      assert.equal(new Set(cells).size,layout === "list" ? 4 : width === 390 ? 2 : 1);
    }
  }
  await page.evaluate(()=>stop(true));
  await page.getByText("后续文字").waitFor();
  assert.deepEqual(calls.slice(0,2), [params, {...params,type:"web"}]);
  assert.equal(calls.length,8+extra.length);
  assert.deepEqual(errors, []);
};
