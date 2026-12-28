import { catalog, seriesColors } from "./catalog.js";
import { asList, keyword, numeric, readData, previewData } from "./normalize.js";
import { createLoadingState } from "./loading.js";

let loading;
export function loadCharts() {
  if (!loading) loading = import("../vendor/echarts.min.js").then(() => window.echarts);
  return loading;
}

function check(ok) { if (!ok) throw Error("图表数据格式不正确"); }
const number = n => Number.isFinite(n) && Math.abs(n) <= 1e100;
const name = s => typeof s === "string" && s.trim() && s.length <= 100;
const tuple = (a, n) => Array.isArray(a) && a.length === n && a.every(number);

// Build every option here. Model output is data only, never executable ECharts options.
export function parseChart(source) {
  check(source.length <= 131072);
  return buildChart(readData(source));
}

export function buildChart(raw, partial = false) {
  const type = keyword(raw.type);
  const title = raw.title ?? "";
  const labels = (raw.labels ?? raw.categories ?? []).map(v => number(v) ? String(v) : v);
  let series = asList(raw.series ?? (Array.isArray(raw.data) ? {data:raw.data} : undefined));
  if (Array.isArray(series) && series.length && series.every(v => number(numeric(v)))) series = [{data:series}];
  check(catalog.chart.types.includes(type) && (title === "" || name(title)));
  check(Array.isArray(labels) && labels.length <= 1000 && labels.every(name));
  check(Array.isArray(series) && series.length && series.length <= 16);
  if (partial && !series.at(-1)?.data?.length) series = series.slice(0,-1);
  check(series.length);
  const groups = series.map((s,i) => {
    const key = s.name ?? "系列 " + (i + 1);
    check(name(key) && Array.isArray(s.data) && s.data.length && s.data.length <= 1000);
    return {name:key, data:s.data.map(v => Array.isArray(v) ? v.map(numeric) : numeric(v))};
  });
  const {data} = groups[0];
  if (partial && !["scatter","sankey","gauge"].includes(type)) {
    // Keep the first series intact while the next one is arriving.
    check(data.length <= labels.length);
    if (!["bar","line","heatmap","candlestick"].includes(type)) labels.length = data.length;
    if (groups.length > 1 && groups.at(-1).data.length < labels.length &&
        !["bar","line","heatmap"].includes(type)) groups.pop();
  }
  const option = {
    animation:false, color:seriesColors, textStyle:{color:"#171717",fontFamily:'-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'},
    tooltip:{renderMode:"richText", confine:true,backgroundColor:"#18181b",borderWidth:0,
      textStyle:{color:"#ffffff",fontSize:13},padding:[8,12]}, aria:{enabled:true},
    legend:{type:"scroll", bottom:0, show:groups.length > 1,itemGap:18,itemWidth:14,itemHeight:8,textStyle:{color:"#4b5563",fontSize:12}},
  };
  const single = () => check(groups.length === 1);
  const grid = {top:28, bottom:44, left:12, right:16,containLabel:true};
  const axisLabel = {hideOverlap:true,color:"#6b7280",fontSize:12,margin:10};
  const category = {type:"category", data:labels, axisLabel,axisTick:{show:false},axisLine:{lineStyle:{color:"#e2e2e6"}}};
  const value = {type:"value",axisLabel, splitLine:{lineStyle:{color:"#f0f0f2",type:"dashed"}}};
  if (type === "scatter") {
    option.series = groups.map(s => {
      check(s.data.every(a => tuple(a,2)));
      return {...s,type,itemStyle:{opacity:.78,borderColor:"#fff",borderWidth:1}};
    });
    Object.assign(option,{grid,xAxis:value,yAxis:value});
  } else if (type === "sankey") {
    single();
    check(labels.length > 1 && labels.length <= 100 && new Set(labels).size === labels.length);
    const edges = labels.map(() => []);
    const links = data.map(a => {
      check(tuple(a,3));
      const [i,j,v] = a;
      check([i,j].every(k => Number.isInteger(k) && k >= 0 && k < labels.length) && v > 0);
      edges[i].push(j);
      return {source:labels[i],target:labels[j],value:v};
    });
    const visited = new Set(), path = new Set();
    function visit(i) {
      check(!path.has(i));
      if (visited.has(i)) return;
      path.add(i);
      edges[i].forEach(visit);
      path.delete(i);
      visited.add(i);
    }
    labels.forEach((_,i) => visit(i));
    option.series = [{type,data:labels.map(name => ({name})),links, right:"20%", draggable:false,
      lineStyle:{color:"gradient",opacity:.3},emphasis:{focus:"adjacency"}}];
  } else if (type === "gauge") {
    single();
    check(data.length === 1 && number(data[0]) && data[0] >= 0 && data[0] <= 100);
    option.series = [{type,detail:{formatter:"{value}%",color:"#0d0d0d",fontSize:26,fontWeight:600},
      axisLine:{lineStyle:{width:14,color:[[1,"#ededf0"]]}},progress:{show:true,width:14,roundCap:true},
      pointer:{width:4,length:"55%"},data:[{name:groups[0].name,value:data[0]}]}];
  } else if (type === "candlestick") {
    single();
    check((partial || data.length === labels.length) && data.every(a => tuple(a,4) &&
      a[2] <= Math.min(a[0],a[1]) && a[3] >= Math.max(a[0],a[1])));
    Object.assign(option,{grid,xAxis:category,yAxis:{...value,scale:true},series:[{type,data,
      itemStyle:{color:"#d9465f",color0:"#078578",borderColor:"#bd3452",borderColor0:"#06756b"}}]});
  } else {
    check(groups.every(s => (s.data.length === labels.length ||
      (partial && s.data.length < labels.length)) && s.data.every(number)));
    if (type === "line" || type === "bar") {
      const {unit="",xTitle="",yTitle="",stacked=false} = raw;
      check(typeof stacked === "boolean" && [unit,xTitle,yTitle].every(s=>typeof s==="string" && s.length<=32));
      if (xTitle) {
        Object.assign(category,{name:xTitle,nameLocation:"middle",nameGap:32});
        grid.bottom = 68;
      }
      value.name = [yTitle,unit].filter(Boolean).join(" / ");
      value.nameTextStyle = {align:"left"};
      Object.assign(option,{grid,xAxis:category,yAxis:value,series:groups.map((s,i) => {
        const color = seriesColors[i % seriesColors.length];
        const series = {type,...s,...(stacked ? {stack:"total"} : {})};
        if (type === "bar") {
          series.barMaxWidth = 56;
          series.itemStyle = {borderRadius:stacked ? 0 : 4,color:{type:"linear",x:0,y:0,x2:0,y2:1,
            colorStops:[{offset:0,color:color+"c9"},{offset:1,color}]}};
        } else {
          series.lineStyle = {width:2.75};
          series.symbolSize = 7;
          if (groups.length === 1 && data.every(v=>v>=0)) {
            series.areaStyle = {color:{type:"linear",x:0,y:0,x2:0,y2:1,
              colorStops:[{offset:0,color:color+"40"},{offset:1,color:color+"03"}]}};
          }
        }
        return series;
      })});
      option.tooltip.trigger = "axis";
    } else if (type === "radar") {
      check(labels.length >= 3 && labels.length <= 24);
      option.radar = {indicator:labels.map(name => ({name})),radius:"60%",
        splitArea:{areaStyle:{color:["#f7f7f9","#ffffff"]}},splitLine:{lineStyle:{color:"#e5e5e8"}}};
      option.series = [{type,areaStyle:{opacity:.16},data:groups.map(s => ({name:s.name,value:s.data}))}];
    } else if (type === "heatmap") {
      const points = groups.flatMap((s,y) => s.data.map((v,x) => [x,y,v]));
      const values = points.map(p => p[2]);
      Object.assign(option,{grid,xAxis:category,yAxis:{type:"category",data:groups.map(s => s.name)},
        visualMap:{min:Math.min(...values),max:Math.max(...values),orient:"horizontal",bottom:0,left:"center",
          inRange:{color:["#edf6ff","#96d9df","#419fbf","#3454bc","#222e78"]}},
        series:[{type,data:points}]});
      option.legend.show = false;
    } else {
      single();
      check(["pie","donut","treemap"].includes(type) && data.every(v => v >= 0));
      const parts = data.map((value,i) => ({name:labels[i],value}));
      const itemStyle = {borderColor:"#ffffff",borderWidth:2,borderRadius:5};
      option.series = [type === "treemap" ? {type,itemStyle,data:parts,roam:false,nodeClick:false,breadcrumb:{show:false}} :
        {type:"pie",itemStyle,data:parts,radius:[type === "donut" ? "46%" : 0,"68%"]}];
    }
  }
  return {title,option,labels,groups};
}

export function createChart(resize) {
  const element = document.createElement("div");
  const status = createLoadingState(element);
  const title = document.createElement("strong");
  const stage = document.createElement("div");
  stage.className = "chart-stage";
  let chart, latest, timer, signature;
  const observer = new ResizeObserver(() => { if (stage.clientWidth) chart?.resize(); });
  function dispose() {
    clearTimeout(timer);
    timer = signature = null;
    observer.disconnect();
    chart?.dispose();
    chart = null;
    latest = null;
  }
  function update(block) {
    if (latest?.source === block.source && latest.phase === block.phase) return;
    latest = block;
    if (!status.element.parentNode) element.replaceChildren(status.element,title);
    if (block.phase === "drawing") {
      status.begin("正在生成图表数据");
      timer ??= setTimeout(() => { timer = null; paint(latest); }, chart ? 80 : 32);
      return;
    }
    clearTimeout(timer);
    timer = null;
    status.begin("正在绘制图表");
    return paint(block);
  }
  async function paint(block) {
    const partial = block.phase === "drawing";
    let parsed;
    try {
      if (partial) {
        const raw = previewData(block.source);
        if (!raw) return;
        if (!chart && name(raw.title)) title.textContent = raw.title;
        parsed = buildChart(raw,true);
      } else {
        check(block.phase === "final");
        parsed = parseChart(block.source);
      }
      const key = JSON.stringify(parsed.option);
      if (partial && key === signature && title.textContent === parsed.title) return;
      const ec = await loadCharts();
      if (latest !== block) return;
      title.textContent = parsed.title;
      if (!chart) {
        element.append(stage);
        chart = ec.init(stage);
        observer.observe(stage);
      }
      if (key !== signature) chart.setOption(parsed.option, true);
      signature = key;
      if (!partial) status.end();
    } catch (error) {
      if (latest !== block || partial) return;
      dispose();
      status.end();
      const reason = block.phase === "incomplete" ? "图表围栏未闭合" :
        error instanceof SyntaxError ? "图表 JSON 无法解析" : "图表数据格式不正确或绘图库不可用";
      element.textContent = reason;
      if (parsed) {
        const fallback = document.createElement("details");
        const heading = document.createElement("summary");
        heading.textContent = parsed.title || "查看数据";
        const text = document.createElement("pre");
        text.textContent = [parsed.labels.join(" · "), ...parsed.groups.map(s =>
          s.name + "  " + s.data.map(v=>JSON.stringify(v)).join(" · "))].join("\n");
        fallback.append(heading,text);
        element.append(fallback);
      }
      element.dispatchEvent(new CustomEvent("render-failure", {bubbles:true, detail:reason}));
    }
    resize();
  }
  return {element,update,destroy() { status.end(); dispose(); }};
}
