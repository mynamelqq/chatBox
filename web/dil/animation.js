// Clocks are declaration-owned. Only visible bindings enter the shared RAF.
import { markHostFn, DilDiagnosticError, withFrameBudget } from "./expr.js";

const bounded = (x, lo=0, hi=1) => Math.max(lo, Math.min(hi, Number(x) || 0));
const lerp = (a,b,t) => Number(a)+(Number(b)-Number(a))*bounded(t);
const loop = (t,d=1) => ((t / Math.max(.001, d)) % 1 + 1) % 1;
function invalid(message) { throw new DilDiagnosticError("runtime","ANIMATION_LIMIT",message); }

export function motionFunctions(limits) {
  const paths = new Map();
  const functions = {
    clamp: bounded, lerp, loop,
    pingpong: (t,d=1) => 1-Math.abs(2*loop(t,2*d)-1),
    range: n => Array.from({length:bounded(n,0,Math.min(256,limits.maxArrayItems))},(_,i)=>i),
    ease(t,kind="smooth") {
      const x=bounded(t);
      return kind==="in"?x*x:kind==="out"?1-(1-x)**2:kind==="linear"?x:x*x*(3-2*x);
    },
    keyframes(values,t) {
      if (!Array.isArray(values)||!values.length||values.length>64) invalid("关键帧数量须为 1 到 64");
      const f=bounded(t)*(values.length-1), i=Math.floor(f);
      return lerp(values[i],values[Math.min(i+1,values.length-1)],f-i);
    },
    mixColor(a,b,t) {
      if (![a,b].every(x=>typeof x==="string" && /^#[0-9a-f]{6}$/i.test(x))) invalid("颜色插值需要 #RRGGBB");
      return "#"+[1,3,5].map(i=>Math.round(lerp(parseInt(a.slice(i,i+2),16),
        parseInt(b.slice(i,i+2),16),t)).toString(16).padStart(2,"0")).join("");
    },
    pathPoint(d,t) {
      if (typeof d!=="string" || d.length>2048 || !/^[Mm][MmLlHhVvCcSsQqTtAaZz0-9.,+eE\s-]+$/.test(d))
        invalid("路径格式不正确或超过长度限制");
      if (!paths.has(d)) {
        const path=document.createElementNS("http://www.w3.org/2000/svg","path");
        path.setAttribute("d",d);
        if (paths.size>=16) paths.delete(paths.keys().next().value);
        paths.set(d,{path,length:path.getTotalLength()});
      }
      const {path,length}=paths.get(d);
      const {x,y}=path.getPointAtLength(length*bounded(t));
      return {x,y};
    }
  };
  return Object.fromEntries(Object.entries(functions).map(([k,v])=>[k,markHostFn(v,{name:"DIL."+k})]));
}

const jobs=new Set();
export const MAX_MOTION_BINDINGS = 192;
const MIN_INTERVAL = 1000 / 30;
const FRAME_SLICE_MS = 7;
let raf=0;
function schedule() {
  if (!raf && jobs.size && !globalThis.document?.hidden) raf=requestAnimationFrame(draw);
}
function draw(now) {
  raf=0;
  const start=performance.now();
  for (const job of [...jobs]) {
    jobs.delete(job);
    if (job(now)) jobs.add(job);
    // Reinsert serviced jobs at the tail so a busy frame can't starve later blocks.
    if (performance.now()-start>FRAME_SLICE_MS) break;
  }
  schedule();
}
if (typeof document!=="undefined") document.addEventListener("visibilitychange",()=>{
  if (document.hidden && raf) {
    cancelAnimationFrame(raf);
    raf=0;
  }
  for (const job of jobs) job.reset();
  schedule();
});

export function createClock(kind, options, notify) {
  const simple=kind==="useTime";
  const duration=bounded(options?.duration??4000,100,3600000);
  const repeats=simple||Boolean(options?.loop);
  const reduced=globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  let playing=!reduced && options?.autoplay!==false, ms=0, previous=null;
  const speed=bounded(options?.speed??1,.05,8);
  const action=fn=>markHostFn((...args)=>{fn(...args);previous=null;notify();},{sideEffect:true});
  const controls={
    play:action(()=>{if (!repeats && ms>=duration) ms=0;playing=true;}),
    pause:action(()=>{playing=false;}),
    reset:action(()=>{ms=0;playing=false;}),
    seek:action(p=>{ms=bounded(p)*duration;}),
    segment:markHostFn((a,b)=>bounded((ms-a)/Math.max(1,b-a)))
  };
  return {
    get playing(){return playing;},
    get progress(){return ms/duration;},
    resetTick(){previous=null;},
    advance(now){
      if (!playing || now===previous) return;
      ms+=previous===null?0:bounded(now-previous,0,100)*speed;
      previous=now;
      if (!simple && ms>=duration) {
        if (repeats) ms%=duration;
        else {ms=duration;playing=false;}
      }
    },
    sample(){return simple?ms/1000:{...controls,time:ms,progress:ms/duration,playing,speed};}
  };
}

// Interpolate only numeric slots in matching geometry. Never interpolate SVG commands,
// fragment identifiers, or arc flags. A changed target starts at the displayed value.
const numericSlot=/[-+]?(?:\d+\.?\d*|\.\d+)(?:[Ee][-+]?\d+)?/g;
export function transitionBinding(name, from, to, preset, prior) {
  const duration=preset==="fast"?160:preset==="smooth"?360:preset==="slow"?720:0;
  if (!duration || !from || from===to || !/^(x|y|x1|x2|y1|y2|cx|cy|rx|ry|r|width|height|opacity|stroke-width|transform|points|d)$/.test(name))
    return null;
  if (prior?.to===to && prior.clock.playing) return prior;
  if (name==="d" && /[aA]/.test(from+to)) return null;
  if (from.replace(numericSlot,"#")!==to.replace(numericSlot,"#")) return null;
  const start=from.match(numericSlot)?.map(Number);
  if (!start?.length || start.length>256 || !start.every(Number.isFinite)) return null;
  const clock=createClock("transition",{duration},()=>{});
  if (!clock.playing) return null;
  return {name,to,clock,clocks:new Set([clock]),read(){
    if (!clock.playing) return to;
    let i=0;
    const t=clock.progress;
    return to.replace(numericSlot,n=>String(lerp(start[i++],n,t*t*(3-2*t))));
  }};
}

export function observeMotion(container, bindings, runtime, fail) {
  if (!bindings.length || typeof requestAnimationFrame!=="function") return ()=>{};
  let last=-Infinity, interval=MIN_INTERVAL, stopped=false;
  const clocks=new Set(bindings.flatMap(b=>[...b.clocks]));
  const running=()=>[...clocks].some(c=>c.playing);
  function job(now) {
    if (stopped || runtime.isDisposed) return false;
    if (now-last+.5<interval) return true;
    last=now;
    const start=performance.now();
    try {
      for (const c of clocks) c.advance(now);
      const values=withFrameBudget(runtime.limits.maxStepsPerEval,()=>
        runtime.motionPass(()=>bindings.map(b=>b.read())));
      bindings.forEach((b,i)=>b.write?.(values[i]));
      const elapsed=performance.now()-start;
      interval=Math.max(MIN_INTERVAL,Math.min(250,elapsed*12));
      if (elapsed>50) invalid("动画计算耗时过长，已暂停");
      return running();
    } catch (err) { fail(err);return false; }
  }
  job.reset=()=>clocks.forEach(c=>c.resetTick());
  function visible(show) {
    if (stopped) return;
    if (!show) {jobs.delete(job);job.reset();return;}
    if (running()) {jobs.add(job);schedule();}
  }
  const observer=typeof IntersectionObserver==="function"
    ? new IntersectionObserver(entries=>visible(entries[entries.length-1].isIntersecting)):null;
  if (observer) observer.observe(container);
  else visible(true);
  return runtime.onMotionDispose(()=>{
    stopped=true;
    observer?.disconnect();
    jobs.delete(job);
    if (!jobs.size && raf) {cancelAnimationFrame(raf);raf=0;}
  });
}
