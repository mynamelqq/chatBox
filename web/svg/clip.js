// Only adjust marker-bearing lines in a common, untransformed coordinate system.
// Work on sanitized elements. An endpoint must lie inside a later, filled shape.
function length(el,key,fallback=0) {
  return Number((el.getAttribute(key) ?? String(fallback)).replace(/px$/,""));
}
function inherited(el,key,fallback) {
  return el.closest("["+key+"]")?.getAttribute(key) ?? fallback;
}
function geometry(el) {
  const rect = el.localName === "rect";
  const rx = rect ? length(el,"width")/2 : length(el,"rx",length(el,"r"));
  const ry = rect ? length(el,"height")/2 : length(el,"ry",length(el,"r"));
  const x = rect ? length(el,"x")+rx : length(el,"cx");
  const y = rect ? length(el,"y")+ry : length(el,"cy");
  const border = inherited(el,"stroke","none") === "none" ? 0 : +inherited(el,"stroke-width",1)/2;
  return {el,rect,x,y,rx,ry,border};
}
function inset(shapes,line,x,y,dx,dy,clearance) {
  let distance = 0;
  for (const s of shapes) {
    const u = (x-s.x)/s.rx, v = (y-s.y)/s.ry;
    if (!(s.rx > 0 && s.ry > 0 && Math.abs(u)<=1 && Math.abs(v)<=1)) continue;
    if (!(line.compareDocumentPosition(s.el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    const a = dx/s.rx, b = dy/s.ry;
    let exit;
    if (s.rect) {
      // A marker anchored exactly at the boundary still extends past it.
      // Only move it if the adjoining segment points out of the shape.
      if ((Math.abs(u)===1 || Math.abs(v)===1) &&
          !(Math.abs(u)===1 && u*a>0 || Math.abs(v)===1 && v*b>0)) continue;
      exit = Math.min(a ? (Math.sign(a)-u)/a : Infinity,b ? (Math.sign(b)-v)/b : Infinity);
    } else {
      const c = u*u+v*v-1, dot = u*a+v*b, norm = a*a+b*b;
      if (c > 0 || (c === 0 && dot <= 0)) continue;
      exit = (Math.sqrt(dot*dot-norm*c)-dot)/norm;
    }
    distance = Math.max(distance,exit+s.border+clearance);
  }
  return distance;
}
// Only open polylines. Absolute moveto commands isolate independent subpaths.
function vertices(el,segment) {
  if (el.localName === "line") return [[length(el,"x1"),length(el,"y1")],[length(el,"x2"),length(el,"y2")]];
  const path = el.localName === "path";
  const raw = segment ?? el.getAttribute(path ? "d" : "points") ?? "";
  const tokens = raw.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[^\s,]/gi) || [];
  if (path && !/^[Mm]$/.test(tokens[0])) return [];
  const points = [];
  let i=0, op=path ? "" : "L", x=0, y=0;
  while (i<tokens.length) {
    if (path && /^[MLHV]$/i.test(tokens[i])) op=tokens[i++];
    const type=op.toUpperCase(), relative=type!==op;
    if (type==="M" && points.length) return [];
    if (type!=="V") x=Number(tokens[i++])+(relative ? x : 0);
    if (type!=="H") y=Number(tokens[i++])+(relative ? y : 0);
    if (!Number.isFinite(x+y) || Math.max(Math.abs(x),Math.abs(y))>100000) return [];
    points.push([x,y]);
    if (type==="M") op=relative ? "l" : "L";
  }
  return points;
}

export function clipArrows(svg) {
  if (!svg.querySelector("[marker-end],[marker-start]")) return;
  const lines = svg.querySelectorAll("line,path,polyline");
  if (!lines.length) return;
  const excluded = 'defs,marker,[transform],[display="none"],[visibility="hidden"],[opacity="0"]';
  const shapes = [...svg.querySelectorAll("rect,circle,ellipse")].filter(el =>
    !el.closest(excluded) && !["none","transparent"].includes(inherited(el,"fill","black")) &&
    +inherited(el,"fill-opacity",1)>0).map(geometry);
  for (const line of lines) {
    if (line.closest(excluded)) continue;
    let endMarker;
    function margin(side) {
      const ref = inherited(line,"marker-"+side,"none");
      if (!ref || ref === "none") return 1;
      const marker = svg.ownerDocument.getElementById(ref.slice(5,-1));
      if (!marker || !["auto","auto-start-reverse"].includes(marker.getAttribute("orient"))) return NaN;
      const unit = marker.getAttribute("markerUnits") === "userSpaceOnUse" ? 1 : +inherited(line,"stroke-width",1);
      const width = length(marker,"markerWidth",3);
      const view = marker.getAttribute("viewBox")?.split(/[,\s]+/).map(Number);
      const anchor = length(marker,"refX");
      const refX = view ? (anchor-view[0])*width/view[2] : anchor;
      if (side==="end" && marker.getAttribute("markerUnits")!=="userSpaceOnUse" &&
          width>0 && refX>=0 && refX<=width) endMarker={width,refX,unit};
      const reverse = side === "start" && marker.getAttribute("orient") === "auto";
      return 2+unit*Math.max(0,reverse ? refX : width-refX);
    }
    const start = margin("start"), end = margin("end");
    if (!Number.isFinite(start+end) || start+end === 2) continue;
    const raw=line.localName==="path" ? line.getAttribute("d") || "" : "";
    const parts=raw.split(/(?=M)/).filter(s=>s.trim());
    const compound=parts.length>1;
    const pts=vertices(line,compound ? parts[0] : undefined);
    const tail=compound ? vertices(line,parts.at(-1)) : pts;
    if (pts.length<2 || tail.length<2) continue;
    function trim([x,y],[u,v],clearance) {
      const len = Math.hypot(u-x,v-y);
      if (!len || !Number.isFinite(len)) return null;
      const dx=(u-x)/len, dy=(v-y)/len;
      const d=inset(shapes,line,x,y,dx,dy,clearance);
      if (!(d+2 < len)) return null;
      return {point:[x+dx*d,y+dy*d].map(n=>+n.toFixed(5)),d,len};
    }
    let a=trim(pts[0],pts[1],start), b=trim(tail.at(-1),tail.at(-2),end);
    // Only a stroke-scaled, single-ended marker on a straight segment can
    // safely shrink with the shaft. Do not move touching or overlapping nodes.
    if (line.localName==="line" && start===1 && endMarker && a && b && a.d+b.d+2>=a.len) {
      const left=trim(pts[0],pts[1],0.5),right=trim(pts[1],pts[0],0.5);
      const available=left.len-left.d-right.d;
      const unit=Math.min(endMarker.unit,Math.floor(100*available/endMarker.width)/100);
      if (unit>=0.75 && available>=6 && unit<endMarker.unit) {
        const shorter=trim(pts[1],pts[0],0.5+unit*(endMarker.width-endMarker.refX));
        if (shorter && left.d+shorter.d+2<left.len) {
          a=left;
          b=shorter;
          line.setAttribute("stroke-width",String(unit));
        }
      }
    }
    if (!a || !b || !(a.d+b.d) || (!compound && pts.length===2 && a.d+b.d+2>=a.len)) continue;
    pts[0]=a.point;
    tail[tail.length-1]=b.point;
    if (line.localName==="line") {
      ["x1","y1","x2","y2"].forEach((key,i)=>line.setAttribute(key,String(pts[i>>1][i%2])));
    } else {
      const path=line.localName==="path";
      if (compound) {
        parts[0]="M"+pts.join(" L");
        parts[parts.length-1]="M"+tail.join(" L");
      }
      const value=compound ? parts.join(" ") : path ? "M"+pts.join(" L") : pts.join(" ");
      if (value.length<=Math.max(256,2*(line.getAttribute(path?"d":"points") || "").length))
        line.setAttribute(path?"d":"points",value);
    }
  }
}
