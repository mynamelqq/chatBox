import { catalog } from "./catalog.js";
import { asList, keyword, numeric, readData, previewData } from "./normalize.js";
import { createAppFrame } from "../app-frame/frame.js";

export function parseScene(source) {
  if (source.length > 32768) throw Error();
  const raw = readData(source);
  const title = raw.title ?? "";
  const objects = asList(Array.isArray(raw) ? raw : raw.objects ?? (raw.shape ? raw : undefined));
  if (typeof title !== "string" || title.length > 100 || !Array.isArray(objects) ||
      !objects.length || objects.length > 100) throw Error();
  function triple(v, min = -100) {
    if (v && typeof v === "object" && !Array.isArray(v)) v = [v.x,v.y,v.z];
    if (Array.isArray(v)) v = v.map(numeric);
    if (!Array.isArray(v) || v.length !== 3 || !v.every(n => Number.isFinite(n) && n >= min && n <= 100)) throw Error();
    return v;
  }
  return {title, objects:objects.map(({shape,color="#3566ae",position=[0,0,0],scale=[1,1,1],rotation=[0,0,0]})=>{
    shape = keyword(shape);
    if (typeof color === "string") color = color.trim().replace(/^#([\da-f])([\da-f])([\da-f])$/i,"#$1$1$2$2$3$3");
    if (Number.isFinite(numeric(scale))) scale = [scale,scale,scale];
    if (!catalog.three.shapes.includes(shape) || typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) throw Error();
    return {shape,color,position:triple(position),scale:triple(scale,0.01),rotation:triple(rotation)};
  })};
}

// Serialized into the isolated frame. No animation loop while the scene is idle.
function drawScene({title,objects}) {
  const canvas = document.querySelector("canvas");
  document.querySelector("strong").textContent = title;
  const context = canvas.getContext("webgl2",{antialias:true}) || canvas.getContext("webgl",{antialias:true});
  if (!context) {
    function describe(data) {
      document.querySelector("strong").textContent = data.title;
      document.querySelector("main").textContent = "WebGL 不可用，场景对象及位置（x, y, z） " +
        data.objects.map(o=>o.shape+" ("+o.position.join(", ")+")").join("、");
    }
    describe({title,objects});
    addEventListener("scene", e=>describe(e.detail));
    return;
  }
  const renderer = new THREE.WebGLRenderer({canvas,context,antialias:true});
  renderer.setPixelRatio(Math.min(2,devicePixelRatio));
  renderer.setClearColor(0xf5f6f8);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40,1,0.001,10000);
  const group = new THREE.Group();
  scene.add(group,new THREE.HemisphereLight(0xffffff,0xc9d3e0,1.8));
  const key = new THREE.DirectionalLight(0xffffff,2.6);
  key.position.set(4,6,5);
  scene.add(key);
  const shapes = {
    box:new THREE.BoxGeometry(1.5,1.5,1.5), sphere:new THREE.SphereGeometry(.85,40,24),
    cone:new THREE.ConeGeometry(.85,1.8,48), cylinder:new THREE.CylinderGeometry(.75,.75,1.7,48),
    torus:new THREE.TorusGeometry(.7,.22,20,48), octahedron:new THREE.OctahedronGeometry(1)
  };
  let radius;
  function sync(data) {
    document.querySelector("strong").textContent = data.title;
    while (group.children.length > data.objects.length) {
      const mesh = group.children.at(-1);
      group.remove(mesh);
      mesh.material.dispose();
    }
    data.objects.forEach((item,i) => {
      let mesh = group.children[i];
      if (!mesh) {
        mesh = new THREE.Mesh(shapes[item.shape],new THREE.MeshStandardMaterial({roughness:.58}));
        group.add(mesh);
      }
      mesh.geometry = shapes[item.shape];
      mesh.material.color.set(item.color);
      mesh.position.set(...item.position);
      mesh.scale.set(...item.scale);
      mesh.rotation.set(...item.rotation);
    });
    group.position.set(0,0,0);
    const bounds = new THREE.Box3().setFromObject(group);
    group.position.sub(bounds.getCenter(new THREE.Vector3()));
    radius = bounds.getBoundingSphere(new THREE.Sphere()).radius;
  }
  sync({title,objects});
  addEventListener("scene", e=>{ sync(e.detail); paint(); });
  const zoom = document.querySelector("input");
  let yaw, pitch, drag;
  function paint() {
    const distance = radius * 3.25 * Math.max(1,1/camera.aspect) / Number(zoom.value);
    camera.position.setFromSphericalCoords(distance,pitch,yaw);
    camera.lookAt(0,0,0);
    renderer.render(scene,camera);
  }
  function reset() { yaw=.4; pitch=1.23; zoom.value="1"; paint(); }
  zoom.oninput = paint;
  document.querySelector("button").onclick = reset;
  document.querySelectorAll("button").forEach((button,i)=>{
    if (!i) return;
    button.onclick = () => {
      yaw = i === 2 ? Math.PI/2 : 0;
      pitch = i === 3 ? .0001 : Math.PI/2;
      paint();
    };
  });
  canvas.onpointerdown = e => {
    canvas.setPointerCapture(e.pointerId);
    drag = [e.clientX,e.clientY,yaw,pitch];
  };
  canvas.onpointermove = e => {
    if (!drag) return;
    yaw = drag[2] - (e.clientX-drag[0])*.012;
    pitch = Math.max(.04,Math.min(Math.PI-.04,drag[3]-(e.clientY-drag[1])*.012));
    paint();
  };
  canvas.onlostpointercapture = () => { drag = null; };
  function fit() {
    const width = Math.max(1,canvas.clientWidth), height = Math.max(1,canvas.clientHeight);
    renderer.setSize(width,height,false);
    camera.aspect = width/height;
    camera.updateProjectionMatrix();
    paint();
  }
  reset();
  new ResizeObserver(fit).observe(canvas);
  fit();
}

export function createThree(resize) {
  const app = createAppFrame(resize);
  const {element} = app;
  let timer, latest, signature;
  function destroy() {
    clearTimeout(timer);
    timer = latest = signature = null;
    app.destroy();
  }
  function update(block) {
    if (latest?.source === block.source && latest.phase === block.phase) return;
    latest = block;
    if (block.phase === "drawing") {
      app.status.begin("正在构建三维场景");
      timer ??= setTimeout(() => { timer = null; paint(latest,true); },64);
      return;
    }
    clearTimeout(timer);
    timer = null;
    return paint(block,false);
  }
  function paint(block,partial) {
    try {
      if (!partial && (block.phase !== "final" || block.allowApp === false)) throw Error();
      const raw = partial ? previewData(block.source,32768,true) : null;
      if (partial && !raw) return;
      const scene = parseScene(partial ? JSON.stringify(raw) : block.source);
      const data = JSON.stringify(scene).replaceAll("<","\\u003c");
      if (partial && signature === data) return;
      const start = !signature;
      signature = data;
      app.setScene(scene,partial);
      if (!start) return;
      const source = '<html data-libs="three"><body><strong></strong><main>' +
        '<canvas style="display:block;width:100%;height:350px;touch-action:none;cursor:grab" aria-label="拖动旋转三维场景"></canvas>' +
        '<div class="ui-row"><span>拖动旋转</span><label>缩放 <input type="range" min="0.5" max="2.5" step="0.05" value="1"></label>' +
        '<button>复位</button><button>正视</button><button>侧视</button><button>俯视</button></div></main><script>(' + drawScene.toString() + ')(' + data + ')</script></body></html>';
      // Only our fixed viewer runs here. Model data passes parseScene first.
      return app.update({...block,phase:"final",source});
    } catch {
      if (partial) return;
      destroy();
      const reason = "三维数据不完整，请检查形状、颜色和三维坐标";
      app.status.end(reason);
      element.dispatchEvent(new CustomEvent("render-failure",{bubbles:true,detail:reason}));
      resize();
    }
  }
  return {...app,update,destroy};
}
