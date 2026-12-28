// Optional dev-only browser test: node tests/test_svg.cjs (Playwright + Chromium).
// No real server, upstream credentials or chat data are needed.
const assert = require("node:assert/strict");

module.exports = async function testSvg(page, inspect = async () => {}) {
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const start = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 235"><title>数据传递路径</title>' +
    '<defs><marker id="tip" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0 0L7 3L0 6Z" fill="#54514a"/></marker></defs>' +
    '<g><rect x="190" y="18" width="220" height="60" rx="8" fill="#f3f1e9" stroke="#54514a"/>' +
    '<text x="300" y="55" text-anchor="middle" font-size="21">AI Flux</text></g>';
  const rest = '<path d="M300 78V150" stroke="#54514a" stroke-width="2" marker-end="url(#tip)"/>' +
    '<rect x="190" y="152" width="220" height="60" rx="8" fill="#345d91"/>' +
    '<text x="300" y="189" text-anchor="middle" font-size="20" fill="#fafafa">模型</text></svg>';
  const fence = "```";
  const open = fence + "svg-render\n";
  const close = "\n" + fence + "\n";
  const chunks = ["节点按顺序出现。\n" + open.slice(0, 6), open.slice(6) + start + rest.slice(0, 13),
    rest.slice(13) + close, "*数据经由", " AI Flux 传递。*\n图后正文\n", open + start + rest + close, fence + "svg\n" + start + rest + close];
  const messages = [{id: 1, role: "user", content: "展示数据路径"}, {id: 2, role: "assistant", content: chunks.join("")}];
  const save = await require("./chat_fixture.cjs")(page, messages, errors);
  await page.evaluate(async () => {
    const {compileDiagram} = await import("/static/svg/diagram.js");
    const {parseDiagram} = await import("/static/svg/parse.js");
    const render = (xml,opts={}) => compileDiagram("<diagram>"+xml+"</diagram>",{inline:true,...opts});
    const arrowCount = svg => svg.querySelectorAll('g[data-kind="link"] path[transform]').length;
    const views=new Map();
    const nestedFacts='<row><item id="root" label="Root"><item id="a" label="A"/><item id="b" label="B"/></item></row>'+
      '<link from="a" to="b"/><diagram path="root a"/><diagram path="a b"/>';
    const highlightedFacts=render(nestedFacts);
    if (arrowCount(highlightedFacts)!==3 || highlightedFacts.querySelectorAll('path[stroke-width="3.4"]').length!==2)
      throw Error("Nested relationship facts lost");
    for (const invalid of [nestedFacts.replace('path="a b"','path="b a"'),
      nestedFacts.replace('label="Root"','label="Root" children="b a"')]) {
      let rejected=false;
      try { render(invalid); } catch { rejected=true; }
      if (!rejected) throw Error("Contradictory nested declarations accepted");
    }
    let inventory;
    const observed=render('<column><row connect="next" sum="5"><item id="u" value="2">U</item>'+
      '<item id="v" label="V" value="3"/></row><strip units="3" spans="1 2" values="X,Y"/>'+
      '<strip spans="2 2" values="M,N"/></column>',{onAudit:a=>inventory=a.coverage});
    if (!observed.textContent.includes("2") || !observed.textContent.includes("3") ||
        inventory.numbers.length!==2 || inventory.checkedTotals!==1 || inventory.edges.length!==1 ||
        inventory.ranges[1].checked || inventory.ranges[1].fields[1].start!==2 ||
        !inventory.checks.includes("sum")) throw Error("Fact inventory or display diverged");
    let numericMismatch=false;
    try { render('<item id="p" value="4">5</item>'); } catch { numericMismatch=true; }
    if (!numericMismatch) throw Error("Contradictory number displayed");
    render('<item id="a">A</item><item id="b">B</item><item id="c">C</item><link from="a" to="b"/>',
      {onAudit:a=>inventory=a.coverage});
    if (inventory.unlinked.join()!=="C" || inventory.edges.length!==1) throw Error("Unlinked object audit failed");
    const measurements='<row sum="3 m"><item label="A" value="1 m"/><item label="B" value="2 m"/></row>';
    render(measurements,{onAudit:a=>inventory=a.coverage});
    if (inventory.numbers[0].unit!=="m" || !inventory.checks.includes("sum")) throw Error("Quantity audit failed");
    render('<item id="x" label="X" value="left/right"/>',{onAudit:a=>inventory=a.coverage});
    if (inventory.literals!==1 || inventory.numbers.length) throw Error("Literal reported as checked data");
    for (const xml of [measurements.replace("1 m","1 s"),measurements.replace("2 m","unknown"),
                       measurements.replace("3 m","N"),measurements.replace("3 m","3 s")]) {
      let rejected=false;
      try {render(xml);} catch { rejected=true; }
      if (!rejected) throw Error("Invalid quantity comparison accepted");
    }
    const family='<item id="p">P</item><item id="q" parent="p" next="r">Q</item><item id="r" parent="p">R</item>';
    if (arrowCount(render(family))!==3) throw Error("Inverse relationships incomplete");
    if (arrowCount(render('<row connect="both"><item id="one" next="two">One</item><item id="two">Two</item></row>'))!==2)
      throw Error("Successor suppressed reverse adjacency");
    const peers=render('<row><strip values="A,B" spans="1 1"/><strip values="C,D" spans="1 1"/></row>',{width:640});
    if (+peers.getAttribute("viewBox").split(/\s+/)[2]>700) throw Error("Parallel ranges exceeded available space");
    const fields='<column units="6"><strip values="A,B,C" spans="2 3 1"/><strip values="D,E" spans="4 2"/></column>';
    if (parseDiagram('<diagram>'+fields+'</diagram>').intervals[2].offset!==5) throw Error("Shared totals lost");
    if (parseDiagram('<diagram><strip values="A|B" spans="3 2"/></diagram>').intervals.length!==2)
      throw Error("Length-constrained field separator failed");
    if (parseDiagram('<diagram><strip values="A|B"/></diagram>').root.children[0].children.length!==1)
      throw Error("Unconstrained data was split");
    if (arrowCount(render('<item id="src">Source</item><strip values="1 2 3" spans="1 1 1"/>'+
        '<link from="src" to="1 2 3"/>'))!==1) throw Error("Lost reference to complete strip");
    const refsOnly='<item id="a">A</item><item id="b">B</item><item id="c">C</item>';
    if (arrowCount(render(refsOnly+'<link from="a b" to="c"/>'))!==2)
      throw Error("Multiple sources were not resolved");
    for (const ambiguous of [refsOnly+'<link from="a b" to="b c"/>','<strip values="A B" spans="1 2 3"/>']) {
      let accepted=true;
      try { render(ambiguous); } catch { accepted=false; }
      if (accepted) throw Error("Ambiguous relationships or lengths were invented");
    }
    const equal='<node id="x" value="1"/><node id="y">Y</node><node id="z" value="2"/>'+
      '<link from="x" to="y" relation="same"/><link from="y" to="z" relation="same"/>';
    for (const xml of [equal,fields.replace('4 2','3 2'),fields.replace('2 3 1','3 3'),
      family.replace('id="p"','id="p" children="q"'), '<row connect="next">'+family.replace('next="r"','next="p"')+'</row>']) {
      let rejected=false;
      try { render(xml); } catch { rejected=true; }
      if (!rejected) throw Error("Contradictory facts accepted "+xml);
    }
    const history=new Map(), autoOptions={inline:true,views:history,onShare:s=>history.set("$previous",s.xml)};
    const plain=render('<collection><item id="p">1</item><item id="q">2</item><item id="r">3</item></collection>',autoOptions);
    if (plain.querySelectorAll("rect").length!==3) throw Error("Definitions not placed");
    const projected=render('<row refs="p q r" sum="6" order="asc" connect="next"/>',autoOptions);
    if (arrowCount(projected)!==2 || !compileDiagram('<diagram path="p q"/>',autoOptions).querySelector('path[stroke-width="3.4"]'))
      throw Error("Implicit graph reuse failed");
    if (arrowCount(render('<group id="a"><node>A</node></group><node id="b">B</node><node id="c">C</node>'+
        '<link from="a" to="b c"/>'))!==2) throw Error("Fan-out failed");
    const ranges=parseDiagram('<diagram><strip><item>A</item><cell offset="3" span="2">B</cell></strip></diagram>');
    if (ranges.intervals[0].span!==3 || ranges.intervals[1].units!==5) throw Error("Implicit units failed");
    const series='<row connect="next"><node id="p">P</node><node id="q">Q</node><node id="r">R</node></row>';
    render(series,autoOptions);
    if (arrowCount(render('<column refs="p q"/>',autoOptions))!==1) throw Error("Lost projected adjacency");
    render(series,autoOptions);
    if (arrowCount(render('<column refs="p r"/>',autoOptions))) throw Error("Invented projected adjacency");
    const edgesOnly=render('<row><item id="p">P</item><item id="q">Q</item></row><row refs="p q" connect="next"/>');
    if (edgesOnly.querySelectorAll("rect").length!==2 || arrowCount(edgesOnly)!==1) throw Error("Repeated adjacency duplicated objects");
    const byMembership=render('<group members="u v" title="Set"/><strip id="u"><cell span="2">A</cell></strip>'+
      '<strip id="v"><cell span="1">B</cell></strip>');
    if (byMembership.querySelectorAll("rect").length!==3) throw Error("Sibling membership copied or lost content");
    const embeddedNative=render('<svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="8"/></svg>');
    if (!embeddedNative.querySelector("circle")) throw Error("Embedded SVG failed");
    for (const invalid of [
      '<svg viewBox="0 0 40 40"><script>alert(1)</script></svg>',
      '<strip units="5"><cell offset="0">A</cell><cell offset="2" span="4">B</cell></strip>',
      '<row sum="3"><item>1</item><item>3</item></row>',
      '<column refs="missing other"/>'
    ]) {
      let rejected=false;
      try { render(invalid); } catch { rejected=true; }
      if (!rejected) throw Error("Invalid shorthand accepted "+invalid);
    }
    const graph='<diagram share="demo" layout="graph"><collection><item id="a" value="2" children="b c"/>'+
      '<item id="b" value="3"/><item id="c" value="5"/></collection></diagram>';
    const options={inline:true,views,onShare:s=>views.set(s.name,s.xml)};
    const initial=compileDiagram(graph,options);
    const walk=compileDiagram('<diagram view="demo" path="a c"/>',options);
    const projection=compileDiagram('<diagram view="demo"><row><use ref="a"/><use ref="c"/></row></diagram>',options);
    if (projection.querySelectorAll("rect").length!==2 || arrowCount(projection)!==1 ||
        arrowCount(compileDiagram('<diagram view="demo"/>',options))!==2)
      throw Error("A projection changed its parent or expanded a hidden branch");
    if (arrowCount(initial)!==2 || !walk.querySelector('path[stroke-width="3.4"]') ||
        initial.querySelector('path[stroke-width="3.4"]')) throw Error("View or highlight mutated its source");
    const sequence='<diagram share="list"><collection><item id="a" value="2"/><item id="b" value="3"/>'+
      '<item id="c" value="5"/></collection><row id="all" order="asc" sum="10" members="a b c" connect="next">'+
      '<use ref="a"/><use ref="b"/><use ref="c"/></row></diagram>';
    compileDiagram(sequence,options);
    const subset='<diagram view="list"><column><row subsetOf="all"><use ref="a"/><use ref="c"/></row>'+
      '<row id="all"><use ref="a"/><use ref="b"/><use ref="c"/></row></column></diagram>';
    compileDiagram(subset,options);
    for (const bad of [sequence.replace('sum="10"','sum="11"'),sequence.replace('asc','desc'),
        sequence.replace('a b c','a b d'),subset.replace('ref="a"/><use ref="c"','ref="c"/><use ref="a"'),
        '<diagram view="demo" path="c a"/>','<diagram view="absent"/>']) {
      let failed=false;
      try { compileDiagram(bad.replace('share="list"',''),options); } catch { failed=true; }
      if (!failed) throw Error("Invalid view or check accepted "+bad);
    }
    let published=false;
    compileDiagram(graph,{preview:true,onShare:()=>{published=true;}});
    if (published) throw Error("Preview published a partially generated graph");
    const auto=render('<collection><item id="p" children="q r">P</item><item id="q">Q</item>'+
      '<item id="r">R</item></collection><link from="q" to="r"/>');
    const rowY=[...auto.querySelectorAll('rect')].map(el=>+el.getAttribute('y'));
    const ranked=render('<item id="p" children="q r">P</item><item id="q">Q</item><item id="r">R</item>'+
      '<link from="p" to="r" relation="flow" label="detail"/><link from="q" to="r"/>');
    const [,q,r]=[...ranked.querySelectorAll("rect")];
    if (q.getAttribute("y")!==r.getAttribute("y") || +q.getAttribute("x")>=+r.getAttribute("x"))
      throw Error("Explicit links changed declared hierarchy");
    if (rowY[1]!==rowY[2] || rowY[1]<=rowY[0]) throw Error("Sibling traversal changed graph rank");
    const short=render('<column><row connect="none"><item id="one">A</item><item id="two">B</item></row>'+
      '<strip units="2"><cell><use ref="one"/></cell><cell><use ref="two"/></cell></strip></column>');
    if (short.querySelectorAll("rect").length!==4 || arrowCount(short)) throw Error("Inline definition reuse failed");
    const back=render('<row connect="both"><item id="a">A</item><item id="b">B</item></row>');
    if (arrowCount(back)!==2) throw Error("Inline item direction lost");
    const incompleteSpans='<strip units="5"><cell>X</cell><cell>Y</cell></strip>';
    let ambiguousSpan=false;
    try { render(incompleteSpans); } catch { ambiguousSpan=true; }
    if (!ambiguousSpan) throw Error("Guessed ambiguous spans");
    const wrapped=render('<column><row><strip units="8"><cell span="8">A</cell></strip></row>'+
      '<row><strip units="8"><cell span="1">Label</cell><cell span="7">B</cell></strip></row></column>');
    const bandWidths=[...wrapped.querySelectorAll("rect")].map(el=>+el.getAttribute("width"));
    if (Math.abs(bandWidths[0]-bandWidths[1]-bandWidths[2])>0.01) throw Error("Wrapper changed the unit scale");
    const mixed = '<row connect="both"><group><node>A</node></group><text/><node>B</node><cell>C</cell></row>';
    if (arrowCount(render(mixed)) !== 4) throw Error("Bidirectional sequence did not expand");
    const defs = '<collection><item id="p" children="a b">P</item><item id="a">A</item><item id="b">B</item></collection>';
    if (arrowCount(render(defs)) !== 2 || arrowCount(render(defs+'<link from="p" to="b" direction="none"/>')) !== 1)
      throw Error("Hierarchy expansion or explicit override failed");
    const repeated = '<collection><item id="x">X</item></collection>'+
      '<row><group><node id="a">A</node><use id="local" ref="x"/></group>'+
      '<group><use id="remote" ref="x"/></group></row>';
    const mapped = render(repeated+'<link from="a" to="x" relation="maps-to"/><label target="x">caption</label>');
    if (!mapped.querySelector('[data-from="a"][data-to="local"]') || arrowCount(mapped)!==1 ||
        !mapped.textContent.includes("caption")) throw Error("Scoped mapping or caption failed");
    const fixed = '<strip units="10"><cell id="u" span="2">U</cell><cell id="v" span="8" offset="2">Longer</cell></strip>';
    for (const width of [340,640]) {
      const fields = render(fixed,{width});
      const size = id => +fields.querySelector('[data-id="'+id+'"] rect').getAttribute("width");
      if (Math.abs(size("u")*4-size("v"))>0.001) throw Error("Exact spans lost their scale");
      const stacked = render('<column>'+fixed+'<strip units="10"><cell span="1">Wide label</cell>'+
        '<cell span="9">V</cell></strip></column>',{width});
      const widths = [...stacked.querySelectorAll("rect")].map(el=>+el.getAttribute("width"));
      if (Math.abs(widths[0]-2*widths[2])>0.001) throw Error("Adjacent strips use different scales");
    }
    const partialStrip = '<diagram><strip units="10"><cell span="2">X</cell></strip></diagram>';
    if (parseDiagram(partialStrip,{preview:true}).intervals[0].offset !== 0) throw Error("Partial interval preview");
    for (const xml of [fixed.replace('offset="2"','offset="3"'),fixed.replace('span="8"','span="7"'),
        fixed.replace('span="2"','span="0"'),fixed.replace('span="2"','span="2.5"'),
        '<node id="a" children="b">A</node><node id="b" children="a">B</node>',
        '<node id="a" children="b">A</node>', repeated+'<node id="z">Z</node><link from="z" to="x"/>']) {
      let failed = false;
      try { render(xml); } catch { failed=true; }
      if (!failed) throw Error("Accepted inconsistent structure: "+xml);
    }
    let audit;
    render('<row gap="4"><node id="a">A</node><node id="b">B</node></row>'+
      '<link from="a.right" to="b.left" relation="same" direction="forward"/>',{onAudit:r=>audit=r});
    if (audit.attempts<2 || audit.conflicts || !audit.clearance) throw Error("Failed to retry a short arrow");
    const marked = '<native viewBox="0 0 160 60"><defs><marker orient="auto" id="m" refX="2">'+
      '<path d="M0 0L3 1L0 2Z"/></marker></defs><line x1="20" y1="30" x2="120" y2="30" stroke="black" marker-end="url(#m)"/>'+
      '<rect x="10" y="20" width="20" height="20"/><ellipse cx="120" cy="30" rx="20" ry="10"/></native>';
    const clipped = render(marked).querySelector("line");
    const tight=render(marked.replace('refX="2"','refX="7" markerWidth="8"')
      .replace('x1="20"','stroke-width="3" x1="20"').replace('x2="120"','x2="60"')
      .replace('cx="120"','cx="58"')).querySelector("line");
    if (+tight.getAttribute("x2")>=38 || +tight.getAttribute("stroke-width")>=3)
      throw Error("Short marker failed to clear its target");
    const multiPath=render(marked.replace('<line x1="20" y1="30" x2="120" y2="30"',
      '<path d="M20 30L50 30 M60 30L120 30"')).querySelector('path[marker-end]').getAttribute("d");
    if ((multiPath.match(/M/g)||[]).length!==2 || /120 30$/.test(multiPath)) throw Error("Open subpath clipping failed");
    const wrappedPeers=render('<row connect="next"><group><node id="u">U</node></group>'+
      '<group><node id="v">V</node></group></row><link from="u" to="v"/>');
    if (arrowCount(wrappedPeers)!==1) throw Error("Explicit wrapped adjacency duplicated");
    if (+render(marked.replace('x2="120"','x2="100"')).querySelector("line").getAttribute("x2")>=100)
      throw Error("Marker protrudes beyond a boundary anchor");
    if (+clipped.getAttribute("x1")<=30 || +clipped.getAttribute("x2")>=100) throw Error("Occluded line ends");
    if (render(marked.replace("<ellipse",'<ellipse transform="translate(0 5)"')).querySelector("line").getAttribute("x2")!=="120")
      throw Error("Unresolved transformed target must remain unchanged");
    const refTest='<collection><item id="unseen">C</item><item id="unused">D</item></collection>'+
      '<node id="a">A</node><link from="unseen" to="a" label="x < 4 & y > 1"/>';
    const bound=render(refTest,{onAudit:r=>audit=r});
    if (audit.materialized.join()!=="unseen" || audit.unused.join()!=="unused" ||
        audit.resolved!==1 || arrowCount(bound)!==1 || !bound.textContent.includes("x < 4 & y > 1"))
      throw Error("Referenced-only materialization or attribute escaping failed");
    if (arrowCount(render(refTest,{preview:true}))) throw Error("Partial output guessed an unplaced instance");
    const positioned=render('<collection><item id="a">A</item></collection><column>'+
      '<row><node>B</node><use id="aa" ref="a"/></row><node id="bb" below="a">C</node></column>'+
      '<link from="aa" to="bb" relation="custom-edge"/>');
    const cx=id=>{const el=positioned.querySelector('[data-id="'+id+'"] rect');
      return +el.getAttribute("x") + el.getAttribute("width")/2;};
    if (cx("aa")!==cx("bb") || !positioned.querySelector('[data-relation="custom-edge"]'))
      throw Error("Scoped layout anchor or relationship metadata lost");
    const decorated=render('<strip gap="6" units="5"><cell span="2">X<br/>extra</cell>'+
      '<cell span="3">Y</cell></strip><label target="X">Title</label>',{onAudit:r=>audit=r});
    const [xRect,yRect]=decorated.querySelectorAll("rect");
    if (audit.bindings[0].ref!=="X" || Math.abs(+xRect.getAttribute("width")*3- +yRect.getAttribute("width")*2)>0.01 ||
        Math.abs(+yRect.getAttribute("x")- +xRect.getAttribute("x")- +xRect.getAttribute("width")-6)>0.01)
      throw Error("Decoration must not consume data units");
    for (const shape of ['<path d="M20 30 h100"/>','<polyline points="20 30 60 30 120 30"/>',
        '<path d="M20 30 L60 30 V32 H120"/>']) {
      const source=marked.replace(/<line [^>]+>/,'<g stroke="black" marker-end="url(#m)">'+shape+'</g>');
      const el=render(source).querySelector('g[marker-end] > *');
      const coords=(el.getAttribute("points")||el.getAttribute("d")).match(/[\d.]+/g).map(Number);
      if (!(coords[0]>30 && coords.at(-2)<100)) throw Error("Inherited marker clipping failed");
    }
    for (const bad of ['<node>X<br/>one</node><node>X<br/>two</node><label target="X">?</label>',
        '<node>A</node><link from="missing" to="A"/>','<node onload="1">a < 3</node>']) {
      let rejected=false;
      try { render(bad); } catch { rejected=true; }
      if (!rejected) throw Error("Normalization masked an invalid or ambiguous declaration");
    }
    const {validateSvg} = await import("/static/svg/validate.js");
    const themed = validateSvg('<svg viewBox="0 0 40 20"><text fill="var(--ink)" stroke="var(--edge)">X</text></svg>');
    if (themed.outerHTML.includes("var(")) throw Error("Unresolved theme paint");
    const {createDiagram} = await import("/static/svg/render.js");
    const {previewSource} = await import("/static/svg/protocol.js");
    const first = '<diagram title="局部引用"><column><strip><cell>A</cell><cell id="p">B</cell></strip>';
    const later = '<link from="p.bottom" to="t.top" direction="both"/>';
    const next = '<row><native viewBox="0 0 80 80"><circle cx="40" cy="40" r="30"/></native>' +
      '<group title="目标"><strip><cell id="t">值</cell><cell count="3"/></strip></group></row>';
    const source = first + later + next + '</column></diagram>';
    const partial = first + later + next.slice(0, next.indexOf(' r="30"'));
    const prefix = previewSource(partial);
    const frame = compileDiagram(prefix,{preview:true});
    if (frame.querySelectorAll("rect").length !== 2 || frame.querySelector("path"))
      throw Error("A pending reference must not block preview");
    const svg = compileDiagram(source);
    const withoutNote = compileDiagram('<diagram><node>A</node><label target="unused"> </label></diagram>');
    if (withoutNote.querySelector("path")) throw Error("Empty annotation produced a leader");
    if (!svg.querySelector("circle") || svg.querySelectorAll("path").length !== 4 ||
        svg.querySelectorAll("rect").length !== 6) throw Error("Missing native shape, cells or bidirectional arrows");
    // Reference-style diagram features: borderless text, stemless labels, vertical strips,
    // nested strip braces, full-width stretch, hierarchy typography, and straight projection routing.
    const hash = compileDiagram('<diagram title="哈希桶"><column align="start" gap="4">' +
      '<row gap="36"><cell id="b0" tone="neutral" width="76">[0]</cell><node id="k1">key1</node><node id="k5">key5</node></row>' +
      '<row gap="20"><cell id="b2" tone="neutral" width="76">[2]</cell><text tone="neutral">∅</text></row></column>' +
      '<label target="b0" side="top" leader="false">哈希桶</label>' +
      '<label target="k5" side="bottom" leader="false">哈希冲突链</label>' +
      '<link from="b0.right" to="k1.left"/><link from="k1.right" to="k5.left"/></diagram>');
    if (hash.querySelectorAll("rect").length !== 4) throw Error("Borderless text should not draw a rect");
    if (hash.querySelectorAll("path").length !== 4) throw Error("Stemless labels must not draw leader paths");
    const listpack = compileDiagram('<diagram><strip><cell tone="neutral">总字节数</cell>' +
      '<strip id="entries" tone="green"><cell>Entry 1</cell><cell>Entry 2</cell></strip>' +
      '<cell tone="green">EOF</cell></strip><brace target="entries">连续存储的元素</brace></diagram>');
    if (listpack.querySelectorAll("rect").length !== 4 || listpack.querySelectorAll("path").length !== 1)
      throw Error("Nested strip partial brace failed");
    const layered = compileDiagram('<diagram><group title="Redis Server" dashed="true" tone="neutral" align="stretch" gap="34">' +
      '<node id="db" tone="neutral" width="full">redisDb\nDB 0</node>' +
      '<row width="full" gap="24"><node id="ks" tone="blue">键空间\nKey → Value</node><node id="exp" tone="orange">过期\nTTL</node></row>' +
      '<row width="full" gap="48"><node id="key" tone="neutral" weight="1">Key\nSDS</node><node id="val" tone="green" weight="2.2">Value\nredisObject</node></row>' +
      '<node id="ds" tone="green" width="full">底层数据结构\nSDS / Dict / Listpack</node></group>' +
      '<link from="db.bottom" to="ks.top" direction="none"/><link from="db.bottom" to="exp.top" direction="none"/>' +
      '<link from="val.bottom" to="ds.top"/></diagram>');
    const rects = [...layered.querySelectorAll("rect")];
    if (Math.abs(Number(rects[1].getAttribute("width")) - Number(rects.at(-1).getAttribute("width"))) > 1)
      throw Error("Full-width stretched nodes must align in width");
    const layeredPaths = [...layered.querySelectorAll("path")];
    if ((layeredPaths[0].getAttribute("d").match(/M/g) || []).length !== 4)
      throw Error("A hierarchy fork should share one stem and one crossbar");
    const arrowShaft = layeredPaths.at(-2).getAttribute("d");
    const coords = arrowShaft.match(/-?[\d.]+/g).map(Number);
    if (coords.length !== 4 || Math.abs(coords[0] - coords[2]) > 0.5)
      throw Error("Narrow node to wider node below should drop straight down: " + arrowShaft);
    const skiplist = compileDiagram('<diagram><grid cols="4" gap="24">' +
      '<text>L1</text><node id="h1" tone="neutral">H</node><text/><node id="n30" tone="green">30</node>' +
      '<text>L0</text><node id="h0" tone="neutral">H</node><node id="n10" tone="neutral">10</node><node id="m30" tone="green">30</node></grid>' +
      '<link from="h1.right" to="n30.left"/><link from="h1.bottom" to="h0.top" direction="none" dashed="true"/></diagram>');
    const skipLine = skiplist.querySelector("path").getAttribute("d").match(/-?[\d.]+/g).map(Number);
    if (skipLine.length !== 4 || Math.abs(skipLine[1] - skipLine[3]) > 0.5)
      throw Error("Empty <text/> spacer blocked horizontal grid link: " + skiplist.querySelector("path").getAttribute("d"));
    const tracks = '<diagram><column align="tracks"><row><node id="early" identity="a">A</node>' +
      '<node id="far" identity="c">C</node></row><row><node id="a" identity="a">A step</node>' +
      '<node id="b">Longer B step</node><node id="c" identity="c">C step</node></row></column>' +
      '<link from="early.right" to="far.left"/><link from="far.bottom" to="c.top" relation="same"/></diagram>';
    function rectOf(svg,id) { return svg.querySelector('[data-id="'+id+'"] rect'); }
    function midpoint(rect,axis) {
      return +rect.getAttribute(axis) + +rect.getAttribute(axis === "x" ? "width" : "height")/2;
    }
    for (const width of [340,640]) {
      const graph = compileDiagram(tracks,{width,inline:true});
      const far = rectOf(graph,"far"), c = rectOf(graph,"c"), b = rectOf(graph,"b");
      if (midpoint(far,"x") !== midpoint(c,"x") || midpoint(rectOf(graph,"early"),"x") !== midpoint(rectOf(graph,"a"),"x") ||
          +b.getAttribute("x") + +b.getAttribute("width") >= +c.getAttribute("x") ||
          far.getAttribute("fill") !== c.getAttribute("fill"))
        throw Error("Sparse tracks must share centers and matching colors without spacer nodes");
      if (graph.querySelectorAll("path").length !== 3 || !graph.querySelector("path[stroke-dasharray]"))
        throw Error("Only explicit links are drawn, and correspondence must be arrowless");
    }
    const inferred = tracks.replace(' align="tracks"',"").replace(/ identity="[^"]+"/g,"");
    for (const width of [340,640]) {
      const graph = compileDiagram(inferred,{width,inline:true});
      if (midpoint(rectOf(graph,"far"),"x") !== midpoint(rectOf(graph,"c"),"x"))
        throw Error("Correspondence should align sparse rows without explicit identities or tracks");
    }
    const reversed = compileDiagram('<diagram><column><row><node id="r1">A</node><node id="r2">B</node></row>' +
      '<row><node id="r3">B</node><node id="r4">A</node></row></column>' +
      '<link from="r1" to="r4" relation="same"/><link from="r2" to="r3" relation="same"/></diagram>',{inline:true});
    if (midpoint(rectOf(reversed,"r3"),"x") >= midpoint(rectOf(reversed,"r4"),"x"))
      throw Error("Automatic alignment must not reorder contradictory lanes");
    const unmodifiedStrip = compileDiagram('<diagram><column><strip><cell id="f1">A</cell><cell id="f2">B</cell></strip>' +
      '<row><node id="v1">A long value</node><node id="v2">B long value</node></row></column>' +
      '<link from="f1" to="v1" relation="maps-to"/><link from="f2" to="v2" relation="maps-to"/></diagram>',{inline:true});
    const f1 = rectOf(unmodifiedStrip,"f1"), f2 = rectOf(unmodifiedStrip,"f2");
    if (+f1.getAttribute("x") + +f1.getAttribute("width") !== +f2.getAttribute("x"))
      throw Error("Inferred alignment must not pull contiguous fields apart");
    const lanes = compileDiagram('<diagram><row align="tracks"><column><node identity="stage" id="left">A</node>' +
      '</column><column><node>Intro</node><node identity="stage" id="right">B</node></column></row></diagram>',{inline:true});
    if (midpoint(rectOf(lanes,"left"),"y") !== midpoint(rectOf(lanes,"right"),"y"))
      throw Error("Columns must share vertical tracks");
    const groupedTracks = compileDiagram('<diagram><row align="tracks">' +
      '<group title="甲"><column><node identity="c" id="left">A</node></column></group>' +
      '<group><column><node>Intro</node><node identity="c" id="right">B</node></column></group>' +
      '</row></diagram>',{inline:true});
    if (midpoint(rectOf(groupedTracks,"left"),"y") !== midpoint(rectOf(groupedTracks,"right"),"y"))
      throw Error("Group headings must not offset shared tracks");
    const conflict = compileDiagram('<diagram><column align="tracks"><row><node identity="a">A</node><node identity="b">B</node></row>' +
      '<row><node identity="b" id="b">B</node><node identity="a" id="a">A</node></row></column></diagram>',{inline:true});
    if (midpoint(rectOf(conflict,"b"),"x") >= midpoint(rectOf(conflict,"a"),"x"))
      throw Error("Conflicting track orders must retain source order");
    // A/B/C express identical lane membership and forward edges, varying only the encoding.
    const levels = ["bd","abd","abcd"];
    const names = {a:"Alpha",b:"Beta",c:"Gamma",d:"Delta"};
    const instanceId = (ref,i) => ref+i;
    const definition = '<collection id="members">' + Object.entries(names)
      .map(([id,name]) => '<item id="'+id+'">'+name+'</item>').join("") + '</collection>';
    const fixture = variant => '<diagram title="分层结构示意">' + (variant === "C" ? definition : "") +
      '<column>' + levels.map((row,i) => '<row gap="24"'+(variant==="C" ? ' connect="next"' : '')+'>' +
      [...row].map(ref => variant === "C"
        ? '<use id="'+instanceId(ref,i)+'" ref="'+ref+'"/>'
        : '<node id="'+instanceId(ref,i)+'"'+(variant==="B" ? ' identity="'+ref+'"' : '')+'>'+names[ref]+'</node>').join("") +
      '</row>').join("") + '</column>' + (variant === "C" ? "" :
        levels.flatMap((row,i) => [...row].slice(1).map((ref,j) =>
          '<link from="'+instanceId(row[j],i)+'.right" to="'+instanceId(ref,i)+'.left"/>')).join("") +
        (variant === "B" ? '<link from="b0" to="b1" relation="same"/><link from="d1" to="d2" relation="same"/>' : "")
      ) + '</diagram>';
    for (const width of [340,640]) {
      for (const variant of ["A","B","C"]) {
        const graph = compileDiagram(fixture(variant),{width,inline:true});
        if (graph.querySelectorAll("rect").length !== 9) throw Error("Each declared instance must render once");
        const next = Array.from(graph.querySelectorAll('g[data-kind="link"]'))
          .filter(g => g.querySelector('path[transform]')).map(g => g.dataset.from+":"+g.dataset.to);
        if (next.join(",") !== "b0:d0,a1:b1,b1:d1,a2:b2,b2:c2,c2:d2")
          throw Error("Forward links must match declared lane membership and order");
        const aligned = midpoint(rectOf(graph,"b0"),"x") === midpoint(rectOf(graph,"b2"),"x") &&
          midpoint(rectOf(graph,"d0"),"x") === midpoint(rectOf(graph,"d2"),"x");
        if (aligned !== (variant !== "A")) throw Error("Shared instances or explicit correspondences must align");
      }
    }
    const compact = compileDiagram('<diagram><row connect="next"><use ref="a"/><use ref="b"/></row>'+
      '<collection><item id="a">A</item><item id="b">B</item></collection></diagram>');
    if (compact.querySelectorAll("path").length !== 2) throw Error("Anonymous instances and forward definitions must work");
    const duplicate = compileDiagram('<diagram>'+definition+'<row connect="next"><use id="aa" ref="a"/>'+
      '<use id="bb" ref="b"/><link from="aa" to="bb" direction="none"/></row></diagram>');
    if (duplicate.querySelectorAll("path").length !== 1) throw Error("An explicit link must override an implied link");
    const aliases = compileDiagram('<diagram>'+definition+'<row connect="next"><use ref="a"/>'+
      '<use ref="b"/><link from="a.right" to="b.left" direction="none"/></row>'+
      '<label target="b">单次实例</label></diagram>');
    if (!aliases.textContent.includes("单次实例") || aliases.querySelector("path[transform]"))
      throw Error("Unique definition aliases must resolve to visible instances");
    for (const invalid of [
      '<diagram>'+definition+'<row><use ref="a"/><use ref="a"/></row><label target="a">歧义</label></diagram>',
      '<diagram><row><use ref="missing"/></row></diagram>',
      '<diagram><collection><item id="a"><use ref="a"/></item></collection><use ref="a"/></diagram>',
      '<diagram><collection><item id="a">A</item><item id="a">B</item></collection><use ref="a"/></diagram>'
    ]) {
      let rejected = false;
      try { compileDiagram(invalid); } catch { rejected = true; }
      if (!rejected) throw Error("Invalid instance definition accepted");
    }
    const crowded = '<diagram><column gap="25"><row><node id="a">A</node><node id="b">B</node></row>' +
      '<group title="接收端"><row><node id="c">C</node><node id="d">D</node></row></group></column>' +
      '<link from="a.bottom" to="d.top" label="引用目标一"/><link from="b.bottom" to="c.top" label="引用目标二"/></diagram>';
    for (const width of [340, 640]) {
      const plot = compileDiagram(crowded, {width});
      if (!plot.textContent.includes("引用目标一") || !plot.textContent.includes("引用目标二") ||
          plot.querySelector('path[stroke-dasharray="3 3"]'))
        throw Error("Connector labels must remain readable without drawing fallback leaders through the diagram");
      document.body.append(plot);
      try {
        const labels = [...plot.querySelectorAll("text")].filter(el => el.textContent.includes("引用目标"));
        for (const path of plot.querySelectorAll("path:not([transform])")) {
          for (let distance = 0; distance <= path.getTotalLength(); distance += 2) {
            const {x,y} = path.getPointAtLength(distance);
            if (labels.some(el => {
              const b = el.getBBox();
              return x > b.x && x < b.x+b.width && y > b.y && y < b.y+b.height;
            })) throw Error("A connector crossed the painted area of a link label");
          }
        }
      } finally {
        plot.remove();
      }
    }
    // Tolerate HTML-style unclosed <link> tags and support side="right"|"left" labels.
    const unclosed = '<diagram><node id="a">A</node><node id="b">B</node><link from="a" to="b" label="go"></diagram>';
    if (compileDiagram(unclosed).querySelectorAll("path").length !== 2)
      throw Error("Unclosed <link> tag failed to compile");
    if (!previewSource(unclosed.slice(0, -10) + '<node id="c">C</node>'))
      throw Error("Unclosed <link> tag blocked streaming preview");
    const sideLabel = compileDiagram('<diagram><strip direction="vertical"><cell id="len">len</cell>' +
      '<cell id="buf">buf</cell></strip><label target="len" side="right" leader="false">长度</label></diagram>');
    const lenRect = sideLabel.querySelector("rect");
    const sideText = [...sideLabel.querySelectorAll("text")].find(t => t.textContent === "长度");
    if (Number(sideText.getAttribute("x")) <= Number(lenRect.getAttribute("x")) + Number(lenRect.getAttribute("width")))
      throw Error('side="right" label was not placed to the right of target');
    const brAndHoriz = compileDiagram('<diagram><group title="左"><node id="l">a<br/>b</node></group>' +
      '<group title="右"><node id="r">c</node></group><link from="l.right" to="r.left" label="关联"/></diagram>');
    const [gl, , gr] = brAndHoriz.querySelectorAll("rect");
    if (Number(gr.getAttribute("x")) <= Number(gl.getAttribute("x")) + Number(gl.getAttribute("width")))
      throw Error("Explicit .right -> .left link should place peer groups side by side");
    const nlLabel = compileDiagram('<diagram><node label="type\\n4 bit">类型</node></diagram>');
    if (nlLabel.textContent.includes("\\n") || nlLabel.querySelectorAll("text").length !== 3)
      throw Error("Escaped newline inside label attribute must split into separate text lines");
    const bareDashed = compileDiagram('<diagram><row><group title="n1"><strip values="a,b"/></group>' +
      '<node id="n2" label="end"/></row><link from="n1.right" to="n2.left" dashed label="next"/></diagram>');
    if (!bareDashed.querySelector('path[stroke-dasharray]'))
      throw Error("Bare boolean dashed attribute or title-based link target failed");
    const groupInner = compileDiagram('<diagram tone="blue"><group title="A" align="stretch">' +
      '<strip direction="vertical"><cell id="c1">one</cell><cell id="c2">two</cell></strip>' +
      '<label target="c1" side="top" leader="false">header note</label>' +
      '<brace target="c2">footer brace</brace></group><text>goes to</text>' +
      '<group title="B"><node id="n1">x</node><node id="n2">y</node></group>' +
      '<link from="c2.right" to="n1.left"/><link from="n1.right" to="n2.left"/></diagram>');
    const gRects = [...groupInner.querySelectorAll("rect")];
    if (groupInner.querySelectorAll('path[stroke-dasharray="3 3"]').length)
      throw Error("Stemless top label inside group must not draw a dashed leader line");
    if (Number(gRects.at(-1).getAttribute("x")) <= Number(gRects.at(-2).getAttribute("x")))
      throw Error("Explicit .right -> .left nodes inside a group should sit side by side");
    const rowSpan = compileDiagram('<diagram><row gap="16"><node id="a">A</node><text>+</text><node id="b">B</node></row>' +
      '<link from="a.right" to="b.left" label="同一个 key 额外记录过期时间"/></diagram>');
    const [, , rw] = rowSpan.getAttribute("viewBox").split(/\s+/).map(Number);
    if (rw > 460) throw Error("Row label gap inflated twice across separator text: " + rw);
    const gridGutter = compileDiagram('<diagram><grid cols="2" gap="16">' +
      '<group title="左"><node id="l1">1</node><node id="l2">2</node></group>' +
      '<group title="右"><node id="r1">a</node><node id="r2">b</node></group></grid>' +
      '<link from="l1.right" to="r1.left"/><link from="l1.right" to="r2.left"/><link from="l2.right" to="r1.left"/></diagram>');
    const [glRect, , , grRect] = gridGutter.querySelectorAll("rect");
    const gutter = Number(grRect.getAttribute("x")) - (Number(glRect.getAttribute("x")) + Number(glRect.getAttribute("width")));
    if (gutter < 40) throw Error("Grid cross-column multi-link gutter too narrow: " + gutter);
    for (const invalid of [
      '<node id="a"/><node id="a"/>', '<node id="a"/><link from="a" to="missing"/>',
      '<node>A</node><label target="missing">Caption</label>',
      '<node onclick="x"/>','<cell count="100000000"/>','<node below="b" id="b"/>',
      '<native viewBox="0 0 30 30"><script>alert(1)</script></native>'
    ]) {
      let rejected = false;
      try { compileDiagram("<diagram>"+invalid+"</diagram>"); } catch { rejected = true; }
      if (!rejected) throw Error("Unsafe or invalid diagram accepted: " + invalid);
    }
    const card = createDiagram(()=>{});
    card.update({phase:"drawing",source:partial});
    await new Promise(resolve=>setTimeout(resolve,250));
    const img = card.element.querySelector("img");
    if (!img) throw Error("Missing mixed diagram preview");
    card.update({phase:"incomplete",source:partial});
    if (card.element.querySelector("img") !== img || !card.element.textContent.includes("未完成"))
      throw Error("Interrupted preview lost");
    card.update({phase:"final",source});
    await new Promise(resolve=>setTimeout(resolve,250));
    if (!card.element.querySelector("img") || card.element.textContent.includes("未完成"))
      throw Error("Failed to resume interrupted diagram");
    card.destroy();
  });
  await page.evaluate(async () => {
    const {createDiagram} = await import("/static/svg/render.js");
    const card = createDiagram(() => {});
    const source = '<svg viewBox="0 0 680 300"><title>边界</title><rect x="10" y="100" width="660" height="80"/></svg>';
    card.update({phase:"final", source});
    const ratio = card.element.querySelector(".svg-stage").style.aspectRatio;
    if (ratio !== "680 / 122") throw Error("Unexpected cropped canvas: " + ratio);
    card.update({phase:"final", source:source.replace('y="100"', 'y="10%"')});
    if (card.element.querySelector(".svg-stage").style.aspectRatio !== "680 / 300")
      throw Error("Percentage-based layout must keep its original canvas");
    card.destroy();
  });
  await page.evaluate(async () => {
    const {validateSvg} = await import("/static/svg/validate.js");
    const invalid = [
      '<path fill="context-stroke url(https://example.invalid)"/>',
      '<use href="https://example.invalid/icon.svg#id"/>',
      '<g id="loop"><use href="#loop"/></g>',
      '<path id="a"/><use href="#a" onload="alert(1)"/>',
      '<path id="a"/><use href="#a"><script/></use>',
      '<g id="a">' + '<rect/>'.repeat(40) + '</g>' + '<use href="#a"/>'.repeat(40),
      '<g visibility="sometimes"/>', '<g style="display:none!important"/>',
      '<g style="fill:url(https://example.invalid/p)"/>',
      '<g style="stroke:url(#unknown)"/>', '<g style="onload:alert(1)"/>',
      '<g data-test="safe" aria-label="test" onclick="alert(1)"/>',
      '<g marker-end="url(https://example.invalid/a)"/>', '<g marker-start="url(#missing)"/>',
      '<marker id="tip"><g marker-end="url(#tip)"/></marker>',
      '<rect id="wrong"/><g marker-end="url(#wrong)"/>',
      '<script>alert(1)</script>', '<foreignObject/>', '<image href="https://example.invalid"/>',
      '<path onload="alert(1)"/>', '<rect fill="url(https://example.invalid)"/>', '<use href="#a"/>',
      '<circle cx="seventy" r="2" fill="red"/>',
      '<circle cx="seventy" fill="none" onload="alert(1)"/>',
      '<g stroke="black"><circle cx="seventy" fill="none"/></g>',
      '<rect fill="u&#114;l(data:text/html,xxx)"/>', '<g style="background:url(x)"/>',
      '<animate/>', '<style>@import "x"</style>', '<rect xml:base="https://example.invalid"/>',
      '<rect xmlns="http://www.w3.org/1999/xhtml"/>', '<path marker-end="url(#unknown)"/>',
      '<g>', '<g>'.repeat(40) + '</g>'.repeat(40), '<rect/>'.repeat(1600), ' '.repeat(160001),
    ].map(content => '<svg viewBox="0 0 50 50">' + content + '</svg>');
    invalid.push('<!DOCTYPE svg><svg viewBox="0 0 1 1"/>', '<?xml-stylesheet href="x"?><svg viewBox="0 0 1 1"/>');
    for (const source of invalid) {
      let rejected = false;
      try { validateSvg(source); } catch { rejected = true; }
      if (!rejected) throw Error("Unexpectedly accepted " + source.slice(0, 100));
    }
    validateSvg('<svg width="100" height="100"><rect width="60" height="40"/></svg>');
    for (const ending of ["</svg-render>", "</svg-render"]) {
      const repaired = validateSvg('<svg viewBox="0 0 100 50"><text>图例</text>\n' + ending);
      if (repaired.textContent.trim() !== "图例") throw Error("Incorrect SVG end tag normalization");
    }
    const math = '<svg viewBox="0 0 200 50"><text>\\(15^\\circ\\) / \\(a\\times b\\) / \\(\\frac{1}{2}\\)</text></svg>';
    if (validateSvg(math).textContent !== "15° / a× b / \\(\\frac{1}{2}\\)" ||
        !validateSvg(math,{inline:true}).textContent.includes("\\circ")) throw Error("SVG math label normalization");
    const nodes = validateSvg('<svg viewBox="0 0 340 150"><g data-node="focus"><rect x="10" y="4" width="120"/>' +
      '<text>标题</text><text>说明</text></g><g data-node="normal"><rect rx="0" fill="red"/><text font-size="18">测试</text></g>' +
      '<rect width="8" height="9"/></svg>');
    const [a,b,c] = nodes.querySelectorAll("rect");
    const [label,note,custom] = nodes.querySelectorAll("text");
    if (a.getAttribute("height") !== "52" || a.getAttribute("rx") !== "7" ||
        a.getAttribute("stroke") !== "#0d9488" || a.getAttribute("fill-opacity") !== "0.1" ||
        label.getAttribute("x") !== "70" || label.getAttribute("font-size") !== "13" ||
        note.getAttribute("font-size") !== "11" || custom.getAttribute("font-size") !== "18" ||
        b.getAttribute("width") !== "42" || b.getAttribute("height") !== "38" ||
        b.getAttribute("rx") !== "0" || b.hasAttribute("fill-opacity") || c.hasAttribute("rx"))
      throw Error("SVG node defaults or explicit overrides failed");
    const grouped = '<svg viewBox="0 0 340 160"><g data-node="region">' +
      '<rect x="10" y="10" width="140" height="130"/><text>输入</text>' +
      '<g data-node="normal"><rect x="20" y="54" width="120"/><text>数据</text></g></g></svg>';
    for (const inline of [false,true]) {
      const repeated = validateSvg('<svg viewBox="0 0 80 60"><defs><g id="part"><path id="stem" d="M0 0V8"/></g></defs>' +
        '<use href="#part" x="20" y="5" fill="red"/></svg>', {inline});
      if (repeated.querySelector("use,[href]") || repeated.querySelectorAll("[id]").length !== 2 ||
          !repeated.querySelector('g[transform="translate(20 5)"][fill="red"] path'))
        throw Error("Local SVG references should expand without duplicated IDs");
      const dynamic = validateSvg('<svg viewBox="0 0 80 60"><defs><marker id="end">' +
        '<path d="M0 0L8 4L0 8Z" fill="context-stroke"/></marker></defs>' +
        '<g display="inline"><path visibility="hidden" marker-end="url(#end)" d="M0 0L20 0"/></g></svg>', {inline});
      if (!dynamic.querySelector('marker path[fill="context-stroke"]') ||
          !dynamic.querySelector('g[display="inline"] path[visibility="hidden"]'))
        throw Error("SVG marker paint or initial visibility lost");
      const group = validateSvg(grouped,{inline});
      const [title, child] = group.querySelectorAll("text");
      if (title.getAttribute("y") !== "28" || child.getAttribute("y") !== "73" ||
          !group.querySelector("rect[stroke-dasharray]") || child.getAttribute("font-weight") !== "500")
        throw Error("diagram region layout");
    }
    const cleaned = validateSvg('<svg viewBox="0 0 100 50" aria-label="test" focusable="false">' +
      '<g class="label" data-source="model" style="fill: #333; font-size: 12px">' +
      '<text x="1" y="12">A & B &amp; C</text></g></svg>');
    if (cleaned.querySelector("[style],[class],[data-source]") || cleaned.hasAttribute("aria-label") ||
        cleaned.querySelector("g").getAttribute("fill") !== "#333" || cleaned.textContent !== "A & B & C")
      throw Error("SVG presentation normalization failed");
    const diagram = validateSvg('<svg role="img" viewBox="0 0 100 50"><title>示意图</title>' +
      '<defs><marker id="arrow" orient="auto-start-reverse"><path d="M0 0L5 5L0 10Z"/></marker></defs>' +
      '<g marker-start="url(#arrow)" marker-end="url(#arrow)"><path d="M10 20H90"/></g></svg>');
    if (diagram.querySelector("g").getAttribute("marker-end") !== "url(#arrow)" ||
        diagram.hasAttribute("role")) throw Error("SVG group marker or root metadata regression");
    const {compileDiagram} = await import("/static/svg/diagram.js");
    const isolatedMarker = compileDiagram('<diagram><native viewBox="0 0 100 50">'+
      '<defs><marker id="tip"><path d="M0 0L5 5L0 10Z"/></marker></defs>'+
      '<line x1="10" y1="25" x2="80" y2="25" stroke="black" marker-end="url(#tip)"/></native></diagram>');
    if (!isolatedMarker.querySelector('line[marker-end="url(#tip)"]') ||
        isolatedMarker.querySelector("marker").getAttribute("marker-end") !== "none")
      throw Error("Native markers must survive nested validation without recursive references");
    const {imageUrl} = await import("/static/svg/theme.js");
    const seasons = validateSvg('<svg viewBox="0 0 340 270"><title>季节</title>' +
      '<rect width="340" height="270" fill="#ffffff"/><circle cx=" seventy" cy="112" r="1" fill="none"/>' +
      '<circle cx="70" cy="112" r="29"/><rect width="70" height="30" fill="white"/></svg>');
    const rendered = decodeURIComponent(imageUrl(seasons,false));
    if (rendered.includes("seventy") || rendered.includes("#ffffff") ||
        !rendered.includes('cx="70"') || !rendered.includes('width="70"')) throw Error("Incorrect paper removal");
  });
  await page.fill("#message-input", messages[0].content);
  await page.press("#message-input", "Enter");
  await page.waitForFunction(() => requests.length === 1);
  const send = async text => page.evaluate(value => pushText(value), text);
  await send(chunks[0]);
  await send(chunks[1]);
  await page.waitForFunction(() => decodeURIComponent(document.querySelector(".svg-card.drawing img")?.src || "").includes("AI Flux"));
  const pulse = page.locator(".svg-card .component-status.is-busy");
  await pulse.waitFor();
  assert.deepEqual(await pulse.evaluate(el=>[el.offsetWidth,el.offsetHeight,getComputedStyle(el).position]),[8,8,"absolute"]);
  assert.equal(await pulse.locator("span").evaluate(el=>getComputedStyle(el).clipPath),"inset(50%)");
  await inspect("preview");
  await page.evaluate(() => {
    window.preview = document.querySelector(".svg-stage img");
    window.before = preview.src;
    window.changes = 0;
    new MutationObserver(records => changes += records.length).observe(preview, {attributeFilter: ["src"]});
    stop(false);
  });
  assert.ok(await page.evaluate(() => before.startsWith("data:image/svg+xml;charset=utf-8,") &&
    preview.decoding === "async" && preview.style.aspectRatio.includes("600 / 235") &&
    decodeURIComponent(before).includes("AI Flux")));
  await page.waitForFunction(() => requests.length === 2);
  const calls = await page.evaluate(() => requests);
  assert.deepEqual(calls[1], {session_id: "s", request_id: calls[0].request_id, resume_from: 2});
  assert.ok(await page.evaluate(() => preview.isConnected));
  // This assertion counts src changes for a single atomic chunk, without token pacing.
  await page.emulateMedia({reducedMotion:"reduce"});
  await send(chunks[2]);
  await page.waitForSelector(".svg-card:not(.drawing) img");
  assert.equal(await page.locator(".svg-card .component-status.is-busy").count(),0);
  assert.ok(await page.evaluate(() => preview.isConnected && preview.src !== before && changes === 1));
  await page.emulateMedia({reducedMotion:null});
  for (const chunk of chunks.slice(3)) await send(chunk);
  await page.waitForFunction(() => document.querySelectorAll(".svg-stage img").length === 2);
  save();
  await page.evaluate(() => stop(true));
  await page.waitForSelector(".message-assistant:not(.is-streaming)");
  assert.ok(await page.evaluate(() => preview.isConnected && changes === 1));
  assert.equal((await page.locator(".message-content pre code").textContent()).trim(), start + rest);
  const card = page.locator(".svg-card").first();
  const checkWidth = async () => assert.ok(await page.locator(".svg-card").evaluateAll(cards =>
    cards.every(el => el.offsetWidth === el.parentElement.clientWidth &&
      el.getBoundingClientRect().left === el.parentElement.getBoundingClientRect().left)));
  await page.setViewportSize({width: 1920, height: 1080});
  await checkWidth();
  assert.equal(await card.locator("figcaption").innerText(), "数据经由 AI Flux 传递。");
  assert.ok(await card.evaluate(el => {
    const caption = getComputedStyle(el.querySelector("figcaption"));
    const stage = el.querySelector(".svg-stage");
    const image = stage.querySelector("img");
    return ["start", "left"].includes(caption.textAlign) &&
      image.clientWidth >= stage.clientWidth - 26 &&
      Math.abs(image.clientHeight - image.clientWidth * 235 / 600) < 2;
  }));
  assert.ok((await page.locator(".message-assistant .message-content").innerText()).includes("图后正文"));
  await page.mouse.move(0, 0);
  await card.hover();
  assert.equal(await card.locator("button,.svg-tools,[download]").count(),0);
  await inspect("final");
  await page.emulateMedia({colorScheme: "dark"});
  assert.ok(await card.evaluate(el=>{
    const style = getComputedStyle(el);
    return style.backgroundColor === "rgba(0, 0, 0, 0)" && style.borderTopWidth === "0px" &&
      style.paddingLeft === "0px" && !decodeURIComponent(el.querySelector("img").src).includes("#f7f5eb");
  }));
  assert.ok(await page.evaluate(() => {
    const xml = decodeURIComponent(preview.src.split(",")[1]);
    const svg = new DOMParser().parseFromString(xml, "application/xml");
    return svg.querySelectorAll("rect").length === 2 && xml.includes("#345d91");
  }));
  await page.setViewportSize({width: 390, height: 820});
  await checkWidth();
  assert.equal(await card.locator("button,.svg-tools,[download]").count(),0);
  assert.ok(await card.evaluate(c => c.getBoundingClientRect().right <= innerWidth));
  await inspect("dark");
  const stage = card.locator(".svg-stage");
  await stage.press("Enter");
  const zoom = page.locator(".diagram-viewer[open]");
  await zoom.waitFor();
  assert.ok(await zoom.evaluate(el => el.clientWidth <= innerWidth &&
    el.querySelector("img").clientWidth > el.querySelector("div").clientWidth));
  await page.keyboard.press("Escape");
  await zoom.waitFor({state:"detached"});
  await stage.click();
  await zoom.locator("button").click();
  await zoom.waitFor({state:"detached"});
  await require("./chat_fixture.cjs").reopen(page);
  await page.waitForFunction(() => document.querySelectorAll(".svg-stage img").length === 2);
  // Tall diagrams should scroll with the conversation at a legible scale.
  await page.evaluate(async () => {
    const {createDiagram} = await import("/static/svg/render.js");
    window.tall = createDiagram(()=>{});
    document.querySelector(".message-assistant .message-content").append(tall.element);
    tall.update({phase:"drawing",source:'<svg viewBox="0 0 340 720"><path d="M170 20V690" stroke="#123"/>'});
  });
  const portrait = page.locator(".svg-stage.portrait img");
  await portrait.waitFor();
  for (const viewport of [{width:390,height:820},{width:1280,height:720}]) {
    await page.setViewportSize(viewport);
    assert.ok(await portrait.evaluate(img => img.clientWidth <= img.closest("figure").clientWidth &&
      img.clientHeight >= 680 && Math.abs(img.clientHeight - img.clientWidth * 720/340) < 2));
  }
  await page.evaluate(({start,rest})=>tall.update({phase:"final",source:start+rest}),{start,rest});
  await page.waitForFunction(()=>tall.element.querySelector('[role="button"]'));
  assert.equal(await portrait.count(),0);
  await page.evaluate(()=>{ tall.destroy(); tall.element.remove(); });
  await page.evaluate(async ({start, rest, open, close}) => {
    const {createDiagram} = await import("/static/svg/render.js");
    const {splitMarkdown} = await import("/static/svg/protocol.js");
    const note = "图注：灰色路径表示请求方向，青色路径表示流式响应方向。";
    for (const suffix of ["\n",close]) {
      const recovered = open + start + "\n</svg-render>" + suffix + "*图注*\n后续正文\n" + open + start + rest + close;
      for (const streaming of [true,false]) {
        const [first,body,last] = splitMarkdown(recovered, streaming);
        if (first.phase !== "final" || first.caption !== "图注" || body.source.trim() !== "后续正文" ||
            last.kind !== "svg" || last.phase !== "final") throw Error("Lost content after SVG");
      }
    }
    const saved = open + start + "</svg>" + close + "\n*" + note + "*\n\n工作过程如下：";
    for (const text of [saved, saved.replaceAll("\n", "\r\n")]) {
      const parts = splitMarkdown(text, false);
      if (parts[0].caption !== note || parts[1].source.trim() !== "工作过程如下：") throw Error("Separated caption");
    }
    const sample = open + start + "</svg>" + close + "\n*按原图结构与配色重绘，透明画布，可直接保存为 `.svg` 文件。*";
    const example = createDiagram(() => {});
    for (const streaming of [true, false]) {
      example.update(splitMarkdown(sample, streaming)[0]);
      const caption = example.element.querySelector("figcaption");
      if (caption.querySelector("code")?.textContent !== ".svg" ||
          caption.textContent !== "按原图结构与配色重绘，透明画布，可直接保存为 .svg 文件。") throw Error("Inline caption");
    }
    example.destroy();
    for (const tail of ["**加粗**", "* 列表", "\n\n*正文*", "*未结束"]) {
      const parts = splitMarkdown(open + start + "</svg>" + close + tail, false);
      if (parts[0].caption || parts[1].source !== tail) throw Error("Caption consumed prose");
    }
    const figure = createDiagram(() => {});
    figure.update({source: start, phase: "drawing"});
    await new Promise(resolve => setTimeout(resolve, 350));
    if (!figure.element.querySelector("img")) throw Error("No preview");
    figure.update({source: start + '<script>bad</script></svg>', phase: "final"});
    if (figure.element.querySelector(".is-busy") || figure.element.hasAttribute("aria-busy")) throw Error("Loading after error");
    if (!figure.element.classList.contains("failed") || figure.element.querySelector("pre,img,script")) throw Error("Unsafe fallback");
    figure.update(splitMarkdown(open + start, false)[0]);
    if (!figure.element.textContent.includes("未闭合")) throw Error("Missing fallback");
    figure.destroy();
    const complete = start + rest;
    const next = createDiagram(() => {});
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    next.update({source: start.slice(0, start.indexOf(">") + 1), phase: "drawing"});
    await delay(200);
    if (next.element.querySelector(".svg-stage").style.aspectRatio !== "600 / 235") throw Error("No reserved canvas");
    if (next.element.querySelector(".svg-stage").clientHeight) throw Error("Empty canvas occupied the page");
    next.update({source: complete, phase: "drawing"});
    await delay(300);
    const img = next.element.querySelector("img");
    if (!img) throw Error("Missing complete preview");
    next.update({source: complete + "\n", phase: "final"});
    if (next.element.classList.contains("drawing") || img !== next.element.querySelector("img")) throw Error("Duplicate final");
    next.destroy();
    const late = createDiagram(() => {});
    late.update({source: complete, phase: "final"});
    late.destroy();
    await delay(150);
    if (late.element.querySelector("img")) throw Error("Late frame after destroy");
    const mixed = (open + start + "</svg>" + close).replaceAll("\n", "\r\n");
    if (splitMarkdown(mixed, false)[0].phase !== "final") throw Error("CRLF");
  }, {start, rest, open, close});
  await page.evaluate(() => { window.oldImages = [...document.querySelectorAll(".svg-stage img")]; });
  await page.locator("#reset-button").evaluate(b => b.click());
  await page.waitForFunction(() => oldImages.every(img => !img.isConnected && !img.hasAttribute("src")));
  await page.emulateMedia({colorScheme: "light"});
  assert.ok(await page.evaluate(() => oldImages.every(img => !img.hasAttribute("src"))));
  assert.deepEqual(errors, []);
};

if (require.main === module) {
  (async () => {
    const browser = await require("playwright").chromium.launch();
    try { await module.exports(await browser.newPage()); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
