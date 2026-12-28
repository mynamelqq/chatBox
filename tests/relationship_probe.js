async samples => {
  const {compileDiagram} = await import("/static/svg/diagram.js");
  const {parseDiagram} = await import("/static/svg/parse.js");
  const {validateSvg} = await import("/static/svg/validate.js");
  const {displayWidth} = await import("/static/svg/theme.js");
  document.body.style.cssText = "margin:0;font-family:system-ui, sans-serif;color:#111";
  const titleOf = svg => svg.querySelector("title")?.textContent || "";
  const rectOf = el => el.getBoundingClientRect();
  const rounded = ({x,y}) => [Math.round(x),Math.round(y)];
  const screen = (el, p) => new DOMPoint(p.x,p.y).matrixTransform(el.getScreenCTM());
  const linePath = (line, p) => new DOMPoint(p.x,p.y).matrixTransform(line.getScreenCTM().inverse());
  function samplesOf(line) {
    const len = line.getTotalLength();
    const steps = Math.max(2, Math.min(160, Math.ceil(len / 3)));
    return Array.from({length:steps+1}, (_,i) => screen(line,line.getPointAtLength(i*len/steps)));
  }
  function overlap(a,b,c,d) {
    const det = (b.x-a.x)*(d.y-c.y)-(b.y-a.y)*(d.x-c.x);
    if (Math.abs(det) < 0.001) return null;
    const t = ((c.x-a.x)*(d.y-c.y)-(c.y-a.y)*(d.x-c.x))/det;
    const u = ((c.x-a.x)*(b.y-a.y)-(c.y-a.y)*(b.x-a.x))/det;
    if (t < 0 || t > 1 || u < 0 || u > 1) return null;
    return new DOMPoint(a.x+t*(b.x-a.x),a.y+t*(b.y-a.y));
  }
  const dist = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
  function graphInventory(root, links, notes) {
    const nodes = [];
    function walk(box, path) {
      if (box.attrs.id || box.text || box.attrs.label)
        nodes.push({path,kind:box.tag,id:box.attrs.id,text:box.text,label:box.attrs.label,ref:box.attrs.ref});
      box.children.forEach((child,i) => walk(child,[...path,i + 1]));
    }
    walk(root,[]);
    return {nodes,links:links.map(({from,to,relation,direction,label}) => ({from,to,relation,direction,label})),
      notes:notes.map(({tag,attrs:{target,label}}) => ({tag,target,label}))};
  }
  const sessions=new Map();
  return samples.map(({source,message,figure,width=640,round=0,adaptive=false}) => {
    const item = {message,figure};
    const key=JSON.stringify([message,round,width]);
    if (!sessions.has(key)) sessions.set(key,new Map());
    const views=sessions.get(key);
    if (!source) return {...item,error:"Incomplete SVG fence"};
    try {
      let representation;
      if (/^<diagram(?=[\s>])/.test(source)) representation = parseDiagram(source,{views});
      let routing, snapshot;
      if (representation) compileDiagram(source,{width,views,onShare:s=>snapshot=s,onAudit:report=>routing=report});
      const svg = representation ? compileDiagram(source,{width,views,inline:true}) : validateSvg(source);
      if (snapshot) {
        views.set(snapshot.name,snapshot.xml);
        views.set("$previous",snapshot.xml);
      }
      const host = document.createElement("section");
      host.style.width = width+"px";
      svg.style.cssText = "display:block;width:100%;height:auto";
      if (adaptive) {
        item.displayWidth=displayWidth(svg,width,!!representation);
        svg.style.width=item.displayWidth+"px";
      }
      host.append(svg);
      document.body.replaceChildren(host);
      const visible = el => !el.closest("defs,marker") && getComputedStyle(el).visibility !== "hidden" &&
        getComputedStyle(el).display !== "none";
      const texts = [...svg.querySelectorAll("text")].filter(visible).map(el => ({text:el.textContent,rect:rectOf(el)}));
      const sizes=[...svg.querySelectorAll("text,tspan")].filter(el=>visible(el) &&
        [...el.childNodes].some(n=>n.nodeType===3 && n.textContent.trim())).map(el=>{
          const m=el.getScreenCTM();
          return parseFloat(getComputedStyle(el).fontSize)*Math.hypot(m.c,m.d);
        }).sort((a,b)=>a-b);
      const medianPx=sizes.length ? +((sizes[(sizes.length-1)>>1]+sizes[sizes.length>>1])/2).toFixed(2) : null;
      const shapes = [...svg.querySelectorAll("rect,circle,ellipse,polygon")].filter(visible);
      const opaque = shapes.filter(el =>
        getComputedStyle(el).fill !== "none" && Number(getComputedStyle(el).fillOpacity) > 0.8);
      const shafts = [...svg.querySelectorAll('line,path,polyline')]
        .filter(el => visible(el) && getComputedStyle(el).stroke !== "none" &&
          (el.matches('line,g[data-kind="link"] > path:not([transform])') ||
           ["markerStart","markerEnd"].some(k=>getComputedStyle(el)[k].startsWith("url("))));
      const bounds=rectOf(svg), clipped=[], collisions=[];
      for (const [i,{rect:a,text}] of texts.entries()) {
        if (a.left<bounds.left-1 || a.right>bounds.right+1 || a.top<bounds.top-1 || a.bottom>bounds.bottom+1)
          clipped.push(text);
        for (let j=0;j<i;j++) {
          const b=texts[j].rect;
          if (Math.min(a.right,b.right)-Math.max(a.left,b.left)>2 &&
              Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>2) collisions.push([texts[j].text,text]);
        }
      }
      const segments = shafts.map((el,i) => ({el, i:i+1, points:samplesOf(el)}));
      const occluded = [], lineText = [], crossings = [];
      for (const {el,i,points} of segments) {
        for (const [property,end] of [["markerStart",points[0]],["markerEnd",points.at(-1)]]) {
          if (!getComputedStyle(el)[property].startsWith("url(")) continue;
          for (const shape of opaque) {
            if (el.compareDocumentPosition(shape) & Node.DOCUMENT_POSITION_FOLLOWING &&
                shape.isPointInFill(linePath(shape,end))) {
              occluded.push({edge:i,at:rounded(end),shape:shape.tagName});
              break;
            }
          }
        }
        for (const {text,rect:r} of texts) {
          if (points.some(p => p.x > r.left+1 && p.x < r.right-1 && p.y > r.top+1 && p.y < r.bottom-1))
            lineText.push({edge:i,text});
        }
      }
      for (const [index,a] of segments.entries()) for (const b of segments.slice(index+1)) {
        let cross;
        for (let i=1;i<a.points.length && !cross;i++) for (let j=1;j<b.points.length && !cross;j++) {
          const point = overlap(a.points[i-1],a.points[i],b.points[j-1],b.points[j]);
          if (point && [a.points[0],a.points.at(-1),b.points[0],b.points.at(-1)].every(end => dist(point,end)>3))
            cross = point;
        }
        if (cross) crossings.push({edges:[a.i,b.i],at:rounded(cross)});
      }
      const rendered=svg.querySelectorAll('g[data-kind="link"]').length;
      const expected=representation?.links.length || 0;
      // Apply the same inventory to old and new compilers, including snapshots
      // that predate the interactive inspector. Count visible bindings only.
      let totals=0,typed=0,literals=0,quantities=0,native=representation?0:1;
      function inspect(box) {
        if (box.tag==="strip" && box.attrs.units!=null) totals++;
        if (box.attrs.value!=null || representation.objects.get(box.attrs.ref)?.value!=null) typed++;
        if (box.unit) quantities++;
        if (box.literal!=null) literals++;
        if (box.tag==="native") native++;
        box.children.forEach(inspect);
      }
      if (representation) inspect(representation.root);
      const inferred=representation?.derived.filter(k=>k==="units").length||0;
      const facts={edges:expected,typed,literals,quantities,totals,inferred,declaredTotals:totals-inferred,native,
        fields:representation?.intervals.length||0,checks:representation?.checks.length||0};
      const expectedArrows=representation?.links.reduce((sum,e)=>sum+(e.direction==="none"?0:e.direction==="both"?2:1),0) || 0;
      return {...item,title:titleOf(svg) || representation?.root.attrs.title || "",
        graph:representation && graphInventory(representation.root,representation.links,representation.notes),
        visual:{facts,shapes:shapes.length,lines:shafts.length,
          arrows:svg.querySelectorAll('g[data-kind="link"] path[transform]').length,
          rendered,expected,expectedArrows,routing,medianPx,occluded,lineText,crossings,clipped,collisions}};
    } catch (error) {
      return {...item,error:error.message};
    }
  });
}
