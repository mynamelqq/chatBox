async ({source,widths})=>{
 const {splitMessageBlocks}=await import('/static/render/protocol.js');
 const {createDilBlock}=await import('/static/dil/components.js');
 const {createDilRuntime}=await import('/static/dil/runtime.js');
 const runtime=createDilRuntime(),blocks=splitMessageBlocks(source,false).blocks.filter(x=>x.kind==='dil');
 const errors=[],cards=[];
 document.body.replaceChildren();
 document.body.style.cssText="display:block;margin:0;background:white";
 for(const block of blocks){
  const c=createDilBlock();
  document.body.append(c.element);cards.push(c);
  c.element.addEventListener("render-failure",e=>errors.push(e.detail));
  c.update({...block,dilRuntime:runtime});
 }
 await new Promise(r=>setTimeout(r,500));
 const roots=cards.map(c=>c.element.shadowRoot);
 const rows=[];
 for(const width of widths){
  document.body.style.width=width+'px';
  await new Promise(r=>setTimeout(r,180));
  for(const root of roots)for(const svg of root.querySelectorAll('.dil-svg-viewport > svg')){
   const bounds=svg.getBoundingClientRect(),vp=svg.parentElement;
   if(!bounds.width)continue;
   const labels=[...svg.querySelectorAll("text")].filter(t=>t.getBoundingClientRect().width);
   const sizes=labels.map(t=>{let m=t.getScreenCTM();return parseFloat(getComputedStyle(t).fontSize)*Math.hypot(m.c,m.d)}).sort((a,b)=>a-b);
   const clipped=[],overlaps=[];
   labels.forEach((t,i)=>{
    let a=t.getBoundingClientRect();
    if(a.left<bounds.left-1||a.right>bounds.right+1||a.top<bounds.top-1||a.bottom>bounds.bottom+1)clipped.push(t.textContent);
    for(const u of labels.slice(i+1)){
     let b=u.getBoundingClientRect();
     if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>2&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>3)overlaps.push([t.textContent,u.textContent]);
    }
   });
   rows.push({width,canvas:Math.round(bounds.width),inner:vp.clientWidth,pan:vp.scrollWidth>vp.clientWidth+1,median:sizes.length?+((sizes[(sizes.length-1)>>1]+sizes[sizes.length>>1])/2).toFixed(2):null,clipped,overlaps,labels:labels.length});
  }
 }
 for(const c of cards)c.destroy();
 runtime.destroy();
 return {blocks:blocks.length,errors,rows};
}
