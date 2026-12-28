async () => {
  const {createDiagram}=await import("/static/svg/render.js");
  const {validateSvg}=await import("/static/svg/validate.js");
  const {displayWidth}=await import("/static/svg/theme.js");
  const {parseDiagram}=await import("/static/svg/parse.js");
  const expect=(ok,msg)=>{if (!ok) throw Error(msg);};
  const wide='<native viewBox="0 0 800 180"><text x="10" y="60" font-size="14">Example</text></native>';
  expect(validateSvg(wide).localName==="svg","native root");
  for (const [units,expected] of [[400,340],[960,703],[1600,765]]) {
    const svg=validateSvg(wide.replace("800",String(units)));
    const before=svg.outerHTML;
    expect(displayWidth(svg,340)===expected,"fit, text floor or pan cap "+units);
    expect(svg.outerHTML===before,"measurement must preserve geometry");
  }
  expect(validateSvg('<svg viewBox="0 0 140 90"><text x="32" y="45">A<br/>B</text></svg>').querySelectorAll("tspan").length===2,"line breaks");
  const run=validateSvg('<svg viewBox="0 0 100 50"><text>A<span fill="#22745f">B</span>C</text></svg>');
  expect(run.textContent==="ABC" && run.querySelector("tspan").getAttribute("fill")==="#22745f","text run");
  for (const source of [
    '<svg viewBox="0 0 100 50"><text><span onclick="x">A</span></text></svg>',
    '<svg viewBox="0 0 100 50"><text><span><rect/></span></text></svg>',
    '<svg viewBox="0 0 100 50"><text><span xmlns="urn:other">A</span></text></svg>',
    '<svg viewBox="0 0 100 50"><span>A</span></svg>',
    '<native viewBox="0 0 40 40"><script/></native>',
    '<svg viewBox="0 0 40 40"><text><br onclick="x"/></text></svg>',
    '<diagram><defs><script/></defs><native viewBox="0 0 40 40"/></diagram>'
  ]) {
    let rejected=false;
    try { (source.startsWith("<diagram") ? parseDiagram : validateSvg)(source); }
    catch { rejected=true; }
    expect(rejected,"unsafe markup");
  }
  const c=createDiagram(()=>{});
  document.body.append(c.element);
  try {
    const stage=c.element.querySelector(".svg-stage");
    for (const width of [364,664,364]) {
      c.element.style.width=width+"px";
      c.update({source:wide,phase:"final"});
      for (let n=0;n<50;n++) {
        await new Promise(requestAnimationFrame);
        if (stage.querySelector("img") && (stage.scrollWidth>stage.clientWidth)===(width===364)) break;
      }
      expect(stage.querySelector("img") && (stage.scrollWidth>stage.clientWidth)===(width===364),"scroll threshold");
      expect(c.element.scrollWidth<=c.element.clientWidth,"page overflow");
    }
  } finally { c.destroy(); }
  return true;
}
