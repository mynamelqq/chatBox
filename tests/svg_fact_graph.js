async () => {
  const {parseDiagram} = await import("/static/svg/parse.js");
  const {layout} = await import("/static/svg/layout.js");
  const parse = body => parseDiagram("<diagram>"+body+"</diagram>");
  const expect = (ok, name) => { if (!ok) throw Error(name); };
  const nodes = '<node id="a" value="3"/><node id="b">B</node>';
  const same = '<link from="a" to="b" relation="same"/>';
  const g = parse(nodes + same);
  expect(g.instances.get("b").value===3, "inherit");
  expect(parse(nodes).instances.get("b").value==null, "isolation");
  const chain = parse('<item id="a" children="b">A</item><item id="b">B</item>' +
    '<item id="c">C</item><link from="b" to="c"/>');
  layout(chain.root,chain.links,640);
  const [a,b,c] = chain.root.children;
  expect(a.y<b.y && b.y<c.y, "rank mixed edges");
  const defs='<item id="p">P</item><item id="q">Q</item>';
  expect(parse(defs+'<item id="p" children="q"/>').links.length===1,"split declaration");
  const placed=parse('<column>'+defs+'<row refs="q p"/></column>');
  expect(placed.byObject.get("q").length===1,"single placement");
  for (const [body,kind] of [
    [defs+'<item id="p" children="q"/><link from="q" to="z"/>',"missing"],
    [nodes + '<link from="a" to="z"/>',"missing"],
    [nodes.replace('id="b"', 'id="b" value="4"') + same,"conflict"]
  ]) {
    let result;
    try { parse(body); } catch (e) { result=e.kind; }
    expect(result===kind,kind);
  }
  return true;
}
