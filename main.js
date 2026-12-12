import * as THREE from './three.module.js';
import { createLivingCity } from './living_city.js?v=8.4';
import { GLTFLoader } from './GLTFLoader.js';
import { OrbitControls } from './OrbitControls.js';
import { buildBuildings, makeBuildingMaterial, flatPolys, buildRoads, buildLines, makePath, sampleAt, rng, CH, makeGroundMaterial, loadSatellite, bakeAO, treePositions, makeTreeGeometry, boatPositions, makeBoatGeometry, mergeGeoms, paintGeom, compoundWalls } from './city.js?v=8.4';
import { createEnv, WEATHER } from './env.js?v=8.4';
import { setOrigin as geoSetOrigin, scale as geoScale, toLatLon as geoToLatLon, toXY as geoToXY } from './geo.js?v=8.4';
import { EffectComposer } from './post/postprocessing/EffectComposer.js';
import { RenderPass } from './post/postprocessing/RenderPass.js';
import { ShaderPass } from './post/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from './post/postprocessing/UnrealBloomPass.js';
import { OutputPass } from './post/postprocessing/OutputPass.js';

const $ = (s) => document.querySelector(s);
const errors = [];
window.addEventListener('error', (e) => errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => errors.push('rej:' + String(e.reason)));

const hash = new URLSearchParams(location.hash.slice(1));
const isTouch = matchMedia('(pointer:coarse)').matches || innerWidth < 720;
const QUAL = {
  low: { pr: Math.min(devicePixelRatio, 1.25), cull: 3600, cars: 250, lights: 3500, trees: 3500, shadows: true, shadowSize: 1024, label: 'Low' },
  med: { pr: Math.min(devicePixelRatio, 1.5), cull: 7500, cars: 650, lights: 9000, trees: 9000, shadows: true, shadowSize: 2048, label: 'Medium' },
  high: { pr: Math.min(devicePixelRatio, 2), cull: 1e9, cars: 1100, lights: 16000, trees: 16000, shadows: true, shadowSize: 4096, label: 'High' },
};
let quality = hash.get('q') || (isTouch ? 'med' : 'high');

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: !isTouch, powerPreference: 'high-performance' });
renderer.setPixelRatio(QUAL[quality].pr);
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.42;

// ---------- post pass: night bloom + GTA-style colour grade (medium/high quality only) ----------
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, uSat: { value: 1.8 }, uCon: { value: 1.07 }, uWarm: { value: 0.0 }, uVig: { value: 0.07 }, uNight: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uSat,uCon,uWarm,uVig,uNight; varying vec2 vUv;
  void main(){
    vec3 c = texture2D(tDiffuse, vUv).rgb;
    c = (c - 0.5) * uCon + 0.5;
    c += vec3(uWarm, uWarm * 0.45, -uWarm * 0.7);
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(l), c, uSat);
    // split tone: cool shadows, warm highlights. Reads as real daylight instead of an evenly lit model.
    c *= mix(vec3(0.985, 1.00, 1.02), vec3(1.03, 1.01, 0.98), smoothstep(0.12, 0.72, l));
    // Shoulder, applied in linear HDR: this pass runs before tone mapping, so the curve has to be a
    // rational rolloff, not a display-space subtraction. Midtones stay put, the top end compresses,
    // which is what keeps pale roofs and concrete under 235 instead of clipping.
    c = c / (1.0 + 0.35 * c) * 1.10;
    vec2 q = vUv - 0.5;
    c *= 1.0 - uVig * dot(q, q) * (1.0 + uNight * 0.6);
    gl_FragColor = vec4(max(c, 0.0), 1.0);
  }`,
};
let composer = null, bloomPass = null, gradePass = null;
function buildComposer(withBloom) {
  if (composer || !scene) return;
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  if (withBloom) {
    bloomPass = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.35, 0.55, 0.82);
    composer.addPass(bloomPass);
  }
  // The grade pass carries the highlight shoulder, so it has to run on every quality level, not just
  // above Low. Skipping it on Low meant phone frames had no tone curve at all and pale roofs clipped.
  gradePass = new ShaderPass(GradeShader);
  composer.addPass(gradePass);
  composer.addPass(new OutputPass());
  composer.setSize(innerWidth, innerHeight);
}
renderer.setSize(innerWidth, innerHeight);
$('#app').appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 2, 45000);
const U = { night: { value: 0 } };
const env = createEnv(scene, camera, U);
env.st.t = parseFloat(hash.get('t') || '16.3');
env.st.weather = hash.get('w') || 'clear';

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.495; controls.minDistance = 25; controls.maxDistance = 12000;
controls.screenSpacePanning = false;
// Google Earth-style controls: left-drag moves the map, right-drag tilts/rotates, scroll zooms toward the cursor
controls.zoomToCursor = true;
controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };

let mode = 'init';
const layers = { buildings: [], roads: [] };
let BUILDING_LIST = null;
let DATA = null, RNAMES = [], XINGS = [], BUSSTOPS = [], labels = [], tagMeshes = new THREE.Group(), tags = [], waterMat = null, livingCity = null;
// real elevation (Mapzen Terrarium / Copernicus GLO-30, AWS Open Data), relief above a 20 m urban base
let TERR = null;
function terrainHAt(mx, my) {
  if (!TERR) return 0;
  const gx = (mx - TERR.x0) / TERR.step, gy = (my - TERR.y0) / TERR.step;
  if (gx < 0 || gy < 0 || gx > TERR.nx - 1 || gy > TERR.nz - 1) return 0;
  const i = Math.min(TERR.nx - 2, Math.floor(gx)), j = Math.min(TERR.nz - 2, Math.floor(gy));
  const fx = gx - i, fy = gy - j, d = TERR.data, n = TERR.nx;
  return (d[j * n + i] * (1 - fx) + d[j * n + i + 1] * fx) * (1 - fy) / 4 + (d[(j + 1) * n + i] * (1 - fx) + d[(j + 1) * n + i + 1] * fx) * fy / 4;
}
function makeTerrain(groundMat) {
  if (!TERR) return;
  const { nx, nz, step, x0, y0, data } = TERR;
  const pos = [], idx = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) pos.push(x0 + i * step, data[j * nx + i] / 4 + 0.02, -(y0 + j * step));
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  // skirt so hill edges do not show a gap from outside the window
  const edge = [];
  for (let i = 0; i < nx; i++) edge.push(i);
  for (let j = 1; j < nz; j++) edge.push(j * nx + nx - 1);
  for (let i = nx - 2; i >= 0; i--) edge.push((nz - 1) * nx + i);
  for (let j = nz - 2; j >= 1; j--) edge.push(j * nx);
  const b0 = pos.length / 3;
  for (const v of edge) pos.push(pos[3 * v], -2, pos[3 * v + 2]);
  for (let k = 0; k < edge.length; k++) {
    const v0 = edge[k], v1 = edge[(k + 1) % edge.length];
    idx.push(v0, b0 + k, v1, v1, b0 + k, b0 + ((k + 1) % edge.length));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mat = makeGroundMaterial();
  mat.depthWrite = true;
  mat.userData.sat = groundMat.userData.sat; // share satellite uniforms with the flat ground
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true; m.renderOrder = 0; scene.add(m);
}
scene.add(tagMeshes);
const buildingMeshes = [];

const BUILDID = '8.4';
const __T = window.__T = [];
const setProgress = (p, msg) => { __T.push([p, msg, Math.round(performance.now())]); $('#bar').style.width = p + '%'; $('#loadmsg').textContent = msg; };
const tick = () => new Promise((r) => setTimeout(r, 0));

// ---------- load ----------
async function load() {
  setProgress(3, 'Downloading map data');
  // The map data is 1.6 MB and never changes between deploys, so a returning visit reads it from IndexedDB
  // instead of the network. The build id is part of the key so a new deploy refetches.
  const idbGet = (k) => new Promise((res) => { try { const rq = indexedDB.open('cp_cache', 1); rq.onupgradeneeded = () => rq.result.createObjectStore('kv'); rq.onerror = () => res(null); rq.onsuccess = () => { try { const g = rq.result.transaction('kv', 'readonly').objectStore('kv').get(k); g.onsuccess = () => res(g.result || null); g.onerror = () => res(null); } catch (e) { res(null); } }; } catch (e) { res(null); } });
  const idbSet = (k, v) => new Promise((res) => { try { const rq = indexedDB.open('cp_cache', 1); rq.onupgradeneeded = () => rq.result.createObjectStore('kv'); rq.onerror = () => res(); rq.onsuccess = () => { try { const t = rq.result.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(); t.onerror = () => res(); } catch (e) { res(); } }; } catch (e) { res(); } });
  const dkey = 'city.json:' + BUILDID;
  const cached = await idbGet(dkey);
  if (cached) { DATA = cached; }
  else {
    const res = await fetch('./city.json');
    DATA = await res.json();
    idbSet(dkey, DATA);
  }
  geoSetOrigin(DATA.origin[0], DATA.origin[1]); // the one geographic anchor for the whole app
  // Put the camera where the app opens as soon as the data is in, not at the end of the build. Otherwise the
  // first seconds render from the default camera and he sees a grey void instead of the town coming up.
  {
    const sp = DATA.pois.find((p) => p[0] === 'Bhayandar');
    if (sp) { camera.position.set(sp[2] + 105, 235, -sp[3] + 245); controls.target.set(sp[2], 6, -sp[3]); controls.update(); }
  }
  try { TERR = { nx: 399, nz: 373, step: 24, x0: DATA.win[0], y0: DATA.win[1], data: new Int16Array(await (await fetch('./terrain.bin')).arrayBuffer()) }; } catch (e) { TERR = null; }
  try { RNAMES = await (await fetch('./roadnames.json')).json(); } catch (e) { RNAMES = []; }
  try { XINGS = await (await fetch('./crossings.json')).json(); } catch (e) { XINGS = []; }
  try { BUSSTOPS = await (await fetch('./busstops.json')).json(); } catch (e) { BUSSTOPS = []; }
  setProgress(20, 'Building ground and water');
  await tick();

  const groundMat = makeGroundMaterial();
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(90000, 90000).rotateX(-Math.PI / 2), groundMat);
  const satFade = []; layerRefs = { groundMat, satFade }; window.__satFade = satFade;
  // Satellite tiles are stitched in the browser, which takes a few seconds over mobile data. Hold the boot
  // sequence until they are in, so nobody sees the flat fallback colour and reads it as green ground.
  const satP = new Promise((res) => {
    const to = setTimeout(() => res(false), 12000);
    loadSatellite(groundMat, DATA.origin, DATA.win, geoScale(), () => { satFade.forEach((mm, ix) => { mm.material.transparent = true; mm.material.opacity = ix >= 1 ? 0 : 0.10; mm.visible = ix < 1; mm.material.needsUpdate = true; }); clearTimeout(to); res(true); });
  });
  ground.receiveShadow = true;
  ground.renderOrder = -1; ground.position.y = 0; scene.add(ground);
  makeTerrain(groundMat);
  const flatMat = () => new THREE.MeshLambertMaterial({ vertexColors: true, depthWrite: false });
  // water: darker base, sky fresnel, sun glint from the Phong specular lobe and slow ripples. All procedural, no reflection data.
  // Vasai creek and the Bhayandar coast are muddy grey-green, not turquoise. Base colours are murky, the
  // specular lobe is dim, the sky reflection comes from the actual sky, and saturation is clamped low so a
  // fully saturated water pixel is impossible.
  waterMat = new THREE.MeshPhongMaterial({ vertexColors: true, depthWrite: false, shininess: 18, specular: new THREE.Color(0x2c322e) });
  waterMat.userData.uTime = { value: 0 };
  waterMat.userData.uSky = { value: new THREE.Color(0.46, 0.55, 0.60) };
  waterMat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = waterMat.userData.uTime;
    sh.uniforms.uNight = U.night;
    sh.uniforms.uSky = waterMat.userData.uSky;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWw;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvWw = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uNight;\nuniform vec3 uSky;\nvarying vec3 vWw;')
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
      float w1 = sin(vWw.x * 0.11 + uTime * 0.9) * cos(vWw.z * 0.13 + uTime * 0.7);
      float w2 = sin(vWw.x * 0.031 - uTime * 0.5 + vWw.z * 0.041);
      float w3 = sin(vWw.x * 0.7 + uTime * 1.7) * cos(vWw.z * 0.62 - uTime * 1.3);
      // two more scales at unrelated frequencies and angles, so the ripples stop banding into stripes
      float w4 = sin((vWw.x * 0.62 + vWw.z * 0.41) * 0.83 + uTime * 1.15);
      float w5 = sin((vWw.x * -0.27 + vWw.z * 0.83) * 1.37 - uTime * 0.83);
      normal = normalize(normal + vec3(w1 * 0.030 + w2 * 0.036 + w3 * 0.018 + w4 * 0.015, 0.0, cos(vWw.x * 0.07 + uTime * 0.8) * 0.030 + w2 * 0.032 + w3 * 0.016 + w5 * 0.015));`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      diffuseColor.rgb *= 0.86 + 0.08 * sin(vWw.x * 0.02 + vWw.z * 0.017 + uTime * 0.6);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      float fres = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 4.0);
      vec3 skyRef = mix(uSky, vec3(0.03, 0.05, 0.10), uNight);
      totalEmissiveRadiance += skyRef * fres * 0.20;
      // murky water never reads as saturated: pull the whole surface toward its own luminance
      float wl2 = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
      diffuseColor.rgb = mix(vec3(wl2), diffuseColor.rgb, 0.26);`);
  };
  const addFlat = (geom, order, y = 0, mat) => { const m = new THREE.Mesh(geom, mat || flatMat()); m.renderOrder = order; m.position.y = y; m.frustumCulled = false; m.receiveShadow = true; scene.add(m); return m; };
  const LU = { 1: 0xa49c82, 2: 0xb3ac92, 3: 0xc2b99c, 4: 0xb8b0bb, 5: 0xc7bb9e };
  satFade.push(addFlat(flatPolys(DATA.lu.map(([k, f]) => ({ f, k })), 0, (i) => LU[i.k]), 1, 0.05));
  const WT = { 0: 0x8d8770, 1: 0x4d5a45, 2: 0xb3ada0 };
  satFade.push(addFlat(flatPolys(DATA.w.filter((w) => w[0] !== 1).map(([k, f]) => ({ f, k })), 0, (i) => WT[i.k]), 2, 0.1));
  addFlat(flatPolys(DATA.w.filter((w) => w[0] === 1).map(([k, f]) => ({ f, k })), 0, (i) => WT[i.k]), 2, 0.1, waterMat);
  addFlat(flatPolys(DATA.sea.map((f) => ({ f, k: 0 })), 0, () => 0x44503f), 2, 0.12, waterMat);
  // wet mud and sand at the waterline: the same shore polygons grown slightly about their own centroid,
  // drawn under the water so only a fringe of them survives at the edge
  {
    const grown = [];
    for (const f of DATA.sea) {
      const n = f.length / 2; if (n < 4) continue;
      let cx = 0, cy = 0; for (let i = 0; i < f.length; i += 2) { cx += f[i]; cy += f[i + 1]; }
      cx /= n; cy /= n;
      const g = new Float32Array(f.length);
      for (let i = 0; i < f.length; i += 2) { g[i] = cx + (f[i] - cx) * 1.02; g[i + 1] = cy + (f[i + 1] - cy) * 1.02; }
      grown.push(g);
    }
    addFlat(flatPolys(grown.map((f) => ({ f, k: 0 })), 0, () => 0x7d7159), 1, 0.1);
  }
  const RVW = [70, 25, 9, 600];
  addFlat(buildLines(DATA.rv.filter(([k]) => k !== 0).map(([k, f]) => ({ f, k })), (i) => RVW[i.k], () => 0x44514a, () => 0), 3, 0.15, waterMat);
  // main creek in Map/Terrain modes: water mask classified from the Sentinel-2 imagery (smooth, grey-brown, large connected area)
  new THREE.TextureLoader().load('./creek.png?v=8.4', (t) => { t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; const u = groundMat.userData.sat; u.uCreek.value = t; u.uCreekTile.value.set(11505, 7294, 6, 5); u.uCreekOn.value = 1; });

  setProgress(35, 'Laying railway and roads');
  await tick();
  addFlat(buildLines(DATA.rail.map(([k, b, f]) => ({ f, k, b })), (i) => (i.k === 0 ? 4.2 : 3), () => 0xa79a86, () => 0), 4, 0.4);
  const roadChunks = buildRoads(DATA.r);
  const roadMat = new THREE.MeshLambertMaterial({ vertexColors: true, depthWrite: false });
  // asphalt grain so road surfaces stop reading as flat grey ribbons
  roadMat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRp;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvRp = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
      varying vec3 vRp;
      float rh21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float rvn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(rh21(i), rh21(i+vec2(1,0)), f.x), mix(rh21(i+vec2(0,1)), rh21(i+vec2(1,1)), f.x), f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      float rg = rvn(vRp.xz * 0.85) * 0.55 + rvn(vRp.xz * 3.1) * 0.45;
      diffuseColor.rgb *= 0.88 + 0.24 * rg;`);
  };
  for (const c of roadChunks) { const m = new THREE.Mesh(c.geom, roadMat); m.renderOrder = 5; m.receiveShadow = true; scene.add(m); layers.roads.push({ m, cx: c.cx, cz: c.cz }); }
  window.__roadMat = roadMat;

  setProgress(50, 'Raising buildings');
  await tick();
  const bm = makeBuildingMaterial(U); bm.userData.sat = groundMat.userData.sat;
  let BLIST = DATA.b;
  try {
    const dd = await (await fetch('./drop.json')).json();
    if (dd && dd.drop && dd.drop.length) { const bad = new Set(dd.drop); BLIST = DATA.b.filter((_, i) => !bad.has(i)); }
  } catch (e) { console.warn('placement list missing', e); }
  BUILDING_LIST = BLIST;
  try { bakeAO(groundMat, BLIST, DATA.win); } catch (e) { console.warn('AO bake skipped', e); }
  // placement cleanup: drop footprints the data puts inside the creek/sea or entirely on a major road (see drop.json)
  // Building geometry is the single biggest pre-Ready cost (6.3 s of the 14.5 s throttled load), so the
  // town is built in two passes: everything within 900 m of where the camera opens, then the rest after
  // the first frame. The far half is off screen at the opening camera anyway.
  const addBuildingChunks = (list) => {
    const t0 = performance.now();
    const bc = buildBuildings(list, undefined, (x, y) => terrainHAt(x, y));
    for (const c of bc) { const m = new THREE.Mesh(c.geom, bm); m.renderOrder = 6; m.castShadow = true; m.receiveShadow = true; scene.add(m); layers.buildings.push({ m, cx: c.cx, cz: c.cz }); buildingMeshes.push(m); }
    window.__T.push([-1, 'buildings:' + list.length, Math.round(performance.now() - t0)]);
  };
  const cx0 = controls.target.x, cz0 = controls.target.z, NEAR = 900;
  const nearB = [], farB = [];
  for (const b of BLIST) {
    const f = b[2]; if (!f || f.length < 4) continue;
    let sx = 0, sy = 0, n = 0;
    for (let i = 0; i < f.length; i += 2) { sx += f[i]; sy += f[i + 1]; n++; }
    const dx = sx / n - cx0, dz = -(sy / n) - cz0;
    (dx * dx + dz * dz < NEAR * NEAR ? nearB : farB).push(b);
  }
  ROOFPROP_LIST = BLIST;
  addBuildingChunks(nearB);

  // compound walls around the plots: one merged mesh, so the whole town is a single draw call
  const buildWalls = () => {
    const _tw = performance.now();
    const wallGeom = compoundWalls(BLIST, (x, y) => terrainHAt(x, y), 9091);
    window.__T.push([-1, 'stage:compoundWalls', Math.round(performance.now() - _tw)]);
    const wallMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const wallMesh = new THREE.Mesh(wallGeom, wallMat);
    wallMesh.castShadow = true; wallMesh.receiveShadow = true; wallMesh.renderOrder = 5;
    scene.add(wallMesh);
  };

  setProgress(72, 'Street lights and traffic');
  await tick();
  const synth = [];
  const tag = (fn) => { const n0 = scene.children.length; const t0 = performance.now(); fn(); window.__T.push([-1, 'stage:' + fn.name, Math.round(performance.now() - t0)]); for (let i = n0; i < scene.children.length; i++) synth.push(scene.children[i]); };
  const tm = (name, fn) => { const t0 = performance.now(); fn(); window.__T.push([-1, 'stage:' + name, Math.round(performance.now() - t0)]); };
  tag(makeStreetLights);
  tag(makeTrees);
  tm('makeStations', makeStations);
  tm('makeStationCrowd', makeStationCrowd);
  tag(makeBoats);
  // Living-city layer replaces the old static crowd/traffic/train placeholders.
  const buildLiving = () => { const t0 = performance.now(); tag(() => { livingCity = createLivingCity({ THREE, scene, DATA, BUSSTOPS, isTouch, GLTFLoader }); }); window.__T.push([-1, 'deferred:living', Math.round(performance.now() - t0)]); };
  tag(makeAutoStands);
  tm('makeStreetClutter', makeStreetClutter);
  tm('makeShopfronts', makeShopfronts);
  tm('makeStreetCows', makeStreetCows);
  tm('makeLevelCrossings', makeLevelCrossings);
  tm('makeBusStops', makeBusStops);
  tag(makeHawkers);

  tm('makeCatenary', makeCatenary);
  const realChk = $('#realonly');
  const applyReal = () => { const on = realChk.checked; for (const o of synth) o.visible = !on; if (livingCity) livingCity.setVisible(!on); try { localStorage.setItem('cp_real', on ? '1' : '0'); } catch (e) {} };
  realChk.checked = (() => { try { return localStorage.getItem('cp_real') === '1'; } catch (e) { return false; } })();
  realChk.onchange = () => { applyReal(); applyDetail(); }; applyReal();
  // Detail look: opt-in, stylized. Facade tiles and roof kit were modelled and rendered in Blender (see /blender), not measured.
  const detChk = $('#detail');
  const BUILD = BUILDID; let dStat = 'off';
  const showBuild = () => { const e = document.getElementById('build'); if (e) e.textContent = 'Build ' + BUILD + ' \u00b7 Detail ' + dStat; const s = document.getElementById('detailstat'); if (s) s.textContent = 'Build ' + BUILD + '. Detail status: ' + dStat + '.'; };
  showBuild();
  let kitMeshes = null, kitLoading = false;
  const origGeo = {};
  function applyDetail() {
    const on = detChk.checked && !realChk.checked;
    if (kitMeshes && roofProps.length) { for (const k of ['A', 'So', 'Di']) kitMeshes[k].visible = on; const [tm, sm] = roofProps; tm.geometry = origGeo.tm; sm.geometry = origGeo.sm; tm.material = origGeo.tmm; sm.material = origGeo.smm; }
    const u = layerRefs.groundMat.userData.sat; if (u.uAtlas.value) u.uDetail.value = on ? 1 : 0;
    try { localStorage.setItem('cp_detail', detChk.checked ? '1' : '0'); } catch (e) {}
    dStat = !detChk.checked ? 'off' : realChk.checked ? 'off (Real data only is on)' : u.uAtlas.value ? 'on' : (kitLoading ? 'loading' : 'failed to load'); showBuild();
  }
  async function loadDetail() {
    if (kitLoading || kitMeshes) return; kitLoading = true; dStat = 'loading'; showBuild();
    const u = layerRefs.groundMat.userData.sat;
    await new Promise((res) => new THREE.TextureLoader().load('./facade_atlas.png?v=8.4', (t) => { t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.anisotropy = 4; t.minFilter = THREE.LinearMipmapLinearFilter; u.uAtlas.value = t; res(); }, undefined, res));
    try {
      // Roof props measured 5 to 8 pixels on screen but the Blender kit was 808 triangles each, 5.25M
      // triangles for the whole town. Same props, same silhouettes at this distance, built from 12 to 50
      // triangle primitives instead.
      const paint = (g, col, jit) => { const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(col), p = g.attributes.position; for (let i = 0; i < n; i++) { const j = jit ? 0.78 + 0.42 * Math.abs(Math.sin(p.getX(i) * 12.3 + p.getY(i) * 7.7 + p.getZ(i) * 5.1)) : 1; arr[i * 3] = c.r * j; arr[i * 3 + 1] = c.g * j; arr[i * 3 + 2] = c.b * j; } g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); return g; };
      const geo = {};
      geo.tank = paint(new THREE.CylinderGeometry(1.05, 1.05, 1.7, 8).translate(0, 0.85, 0), 0x2b2b2f, 1);
      geo.stair = paint(new THREE.BoxGeometry(3.4, 2.9, 3.4).translate(0, 1.45, 0), 0xbdb6a6, 1);
      geo.ac = paint(new THREE.BoxGeometry(1.1, 0.9, 1.6).translate(0, 0.45, 0), 0xd6d3ca, 1);
      geo.solar = paint(new THREE.BoxGeometry(2.0, 0.14, 1.3).translate(0, 0.07, 0), 0x2a3550, 1);
      geo.dish = paint(new THREE.ConeGeometry(0.6, 0.4, 6).translate(0, 0.2, 0), 0xcfcfc8, 1);
      const vc = new THREE.MeshLambertMaterial({ vertexColors: true });
      const [tm, sm] = roofProps; Object.assign(origGeo, { tm: tm.geometry, sm: sm.geometry, tmm: tm.material, smm: sm.material });
      // tank and stair stay on their own low-poly geometry; only the extra props come from geo below
      const d = new THREE.Object3D(); const rr = rng(5);
      const mk = (name, list) => { const im = new THREE.InstancedMesh(geo[name], vc, Math.max(1, list.length)); im.count = list.length; list.forEach(([x, y, z], i) => { d.position.set(x, y, z); d.scale.set(1, 1, 1); d.rotation.set(0, Math.floor(rr() * 4) * Math.PI / 2, 0); d.updateMatrix(); im.setMatrixAt(i, d.matrix); }); im.frustumCulled = false; im.renderOrder = 8; im.visible = false; scene.add(im); synth.push(im); return im; };
      kitMeshes = { geo, vc, A: mk('ac', roofLists.A), So: mk('solar', roofLists.So), Di: mk('dish', roofLists.Di) };
    } catch (e) { console.warn('detail kit failed', e); }
    kitLoading = false; applyDetail();
  }
  detChk.onchange = () => { if (detChk.checked) { realChk.checked = false; applyReal(); loadDetail(); } applyDetail(); };
  // Detail look is on by default (stored choice wins), so it shows after a reload and on first visit
  { let st = null; try { st = localStorage.getItem('cp_detail'); } catch (e) {} if (st !== '0') { detChk.checked = true; realChk.checked = false; applyReal(); loadDetail(); } }
  window.__detail = { toggle: (on) => { detChk.checked = on; detChk.onchange(); } };
  window.__synth = synth;
  // Labels, tags and the search index are not needed for the first frame, so they run after the map is
  // interactive instead of holding it hostage for three seconds.

  // Do not hold the load on the satellite stitch. The city is interactive as soon as buildings and the
  // coarse ground are up; the imagery fills in underneath and the frame says so while it does.
  setProgress(100, 'Ready');
  requestAnimationFrame(() => { window.__T.push([-1, 'firstPaint', Math.round(performance.now())]); });
  if (!layerRefs.groundMat.userData.sat.uOn.value) toast('Ground refining, satellite imagery still loading');
  satP.then((ok) => { if (ok && layerRefs.groundMat.userData.sat.uOn.value) toast('Satellite ground ready'); });
  // Everything below this line is deferred until after the first interactive frame, in this order:
  // roof props and compound walls (visible detail), then labels, tags and the search index.
  // Double rAF then a timeout, so at least one frame is actually painted before any deferred build work
  // starts. Without this the far-building pass ran first and pushed first paint to 13.5 s on a throttled CPU.
  const defer = (fn) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(fn, 0)));
  defer(() => { const t0 = performance.now(); makeLabels(); window.__T.push([-1, 'deferred:labels', Math.round(performance.now() - t0)]); });
  defer(() => { addBuildingChunks(farB); });
  defer(() => { const t0 = performance.now(); tag(makeRoofProps); window.__T.push([-1, 'deferred:roofprops', Math.round(performance.now() - t0)]); });
  defer(() => { buildLiving(); });
  defer(() => { const t0 = performance.now(); buildWalls(); window.__T.push([-1, 'deferred:walls', Math.round(performance.now() - t0)]); });
  defer(() => { loadTags(); buildSearchIndex(); });
  // Build the composer here, once the scene exists, so the grade pass (which carries the highlight
  // shoulder) is actually in the render path on every quality level including Low.
  buildComposer(quality !== 'low');
}

// ---------- street lights ----------
let lightPts;
function makeStreetLights() {
  const pos = [];
  const cap = QUAL.high.lights;
  for (const [k, , f] of DATA.r) {
    if (k > 4) continue;
    const step = k <= 3 ? 55 : 95;
    const p = makePath(f);
    for (let s = step / 2; s < p.len && pos.length / 3 < cap; s += step) {
      const o = {}; sampleAt(p, s, o);
      const side = ((s / step) | 0) % 2 ? 1 : -1;
      const w = k <= 3 ? 8 : 5;
      pos.push(o.x - o.dy * w * side, k <= 3 ? 8 : 6, -(o.y + o.dx * w * side));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const cx = cv.getContext('2d'); const gr = cx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,230,170,1)'); gr.addColorStop(0.25, 'rgba(255,200,110,0.55)'); gr.addColorStop(1, 'rgba(255,180,80,0)');
  cx.fillStyle = gr; cx.fillRect(0, 0, 64, 64);
  const mat = new THREE.PointsMaterial({ size: 22, sizeAttenuation: true, map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0, fog: false });
  lightPts = new THREE.Points(g, mat); lightPts.renderOrder = 8; lightPts.frustumCulled = false; scene.add(lightPts);
  lightPts.userData.total = pos.length / 3;
}

// ---------- trees ----------
let treeMesh = null;
function polyClear(f, x, y) { // distance to the nearest edge if (x,y) is inside the footprint, else -1
  const n = f.length / 2; let inside = false, dmin = 1e9;
  for (let i = 0, j2 = n - 1; i < n; j2 = i++) {
    const xi = f[i * 2], yi = f[i * 2 + 1], xj = f[j2 * 2], yj = f[j2 * 2 + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    const dx = xj - xi, dy = yj - yi, L = dx * dx + dy * dy || 1; let t = ((x - xi) * dx + (y - yi) * dy) / L; t = Math.max(0, Math.min(1, t));
    dmin = Math.min(dmin, Math.hypot(x - (xi + t * dx), y - (yi + t * dy)));
  }
  return inside ? dmin : -1;
}
function interiorPt(f) { // grid search for the point deepest inside the footprint, so props never float over a courtyard or outside an L-shape
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (let i = 0; i < f.length; i += 2) { x0 = Math.min(x0, f[i]); x1 = Math.max(x1, f[i]); y0 = Math.min(y0, f[i + 1]); y1 = Math.max(y1, f[i + 1]); }
  let best = null, bd = -1;
  for (let a = 1; a < 12; a++) for (let b2 = 1; b2 < 12; b2++) { const x = x0 + ((x1 - x0) * a) / 12, y = y0 + ((y1 - y0) * b2) / 12, d = polyClear(f, x, y); if (d > bd) { bd = d; best = [x, y]; } }
  return best ? { x: best[0], y: best[1], d: bd } : null;
}
function makeRoofProps() {
  const r = rng(77), tanks = [], stairs = [], spires = [], A = [], So = [], Di = [];
  const rpCx = controls.target.x, rpCz = controls.target.z, RPROP_R2 = 1200 * 1200;
  // Iterate the same filtered list the buildings are built from: iterating DATA.b put tanks on footprints
  // that drop.json had removed, which left them hanging in mid air over empty plots.
  for (const b of (ROOFPROP_LIST || DATA.b)) {
    const [h, , f] = b; const n = f.length / 2; if (n < 3) continue;
    { let sx = 0, sy = 0; for (let i = 0; i < f.length; i += 2) { sx += f[i]; sy += f[i + 1]; } const dx = sx / n - rpCx, dz = -(sy / n) - rpCz; if (dx * dx + dz * dz > RPROP_R2) continue; }
    let a = 0;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; a += f[i * 2] * f[j * 2 + 1] - f[j * 2] * f[i * 2 + 1]; }
    a = Math.abs(a) / 2;
    if (a < 45) continue;
    const ip = interiorPt(f); if (!ip || ip.d < 1.6) continue;
    if (b[3] === 4) { if (a <= 700) spires.push([ip.x, h, -ip.y, Math.min(1.25, 0.6 + Math.min(ip.d, 5) / 8)]); continue; }
    const big = a > 200;
    const ok = (x, y, c) => polyClear(f, x, y) >= c;
    const tx = ip.x + (r() - 0.5) * 3, ty = ip.y + (r() - 0.5) * 3;
    if (r() < (h > 7 ? 0.92 : 0.62)) { const px = ok(tx, ty, 1.4) ? tx : ip.x, py = ok(tx, ty, 1.4) ? ty : ip.y; if (ip.d >= 1.4) tanks.push([px, h, -py, big ? 1.3 : 1]); }
    const sx = ip.x + 2 + r() * 2, sy = ip.y - 2 - r() * 2;
    if (h > 7 && r() < 0.85 && ok(sx, sy, 2.2)) stairs.push([sx, h, -sy, 1 + (a > 300 ? 0.6 : 0)]);
    const q = r();
    if (a > 120 && h > 6) { if (q < 0.45 && ok(ip.x - 4.5, ip.y + 1, 1.9)) A.push([ip.x - 4.5, h, -(ip.y + 1), 1]); else if (q < 0.65 && a > 200 && ok(ip.x - 5, ip.y - 3, 3.2)) So.push([ip.x - 5, h, -(ip.y - 3), 1]); else if (q < 0.75 && ok(ip.x + 3, ip.y + 3, 1)) Di.push([ip.x + 3, h, -(ip.y + 3), 1]); }
  }
  roofLists = { A: A.slice(0, isTouch ? 2500 : 6000), So: So.slice(0, isTouch ? 1200 : 3000), Di: Di.slice(0, isTouch ? 800 : 2000) };
  const cap = isTouch ? 13000 : 22000;
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, cap); };
  const T = shuffle(tanks), S = shuffle(stairs);
  const d = new THREE.Object3D(), col = new THREE.Color();
  const tm = new THREE.InstancedMesh(new THREE.CylinderGeometry(1.05, 1.05, 1.7, 10).translate(0, 0.85, 0), new THREE.MeshLambertMaterial({ color: 0xffffff }), T.length);
  T.forEach(([x, y, z, s], i) => { d.position.set(x, y, z); d.scale.set(s, s, s); d.rotation.set(0, 0, 0); d.updateMatrix(); tm.setMatrixAt(i, d.matrix); // near-black tanks read as holes in the roof from 100 m up: keep them dark but not black
  col.set([0x3d3d44, 0x3a4a5e, 0x4a4a4a, 0xd9d9d4][Math.floor(r() * 4)]); tm.setColorAt(i, col); });
  const sm = new THREE.InstancedMesh(new THREE.BoxGeometry(3.4, 2.9, 3.4).translate(0, 1.45, 0), new THREE.MeshLambertMaterial({ color: 0xffffff }), S.length);
  S.forEach(([x, y, z, s], i) => { d.position.set(x, y, z); d.scale.set(s, 1, s); d.rotation.set(0, r() * 3, 0); d.updateMatrix(); sm.setMatrixAt(i, d.matrix); col.setHSL(0.09, 0.08, 0.55 + r() * 0.2); sm.setColorAt(i, col); });
  const rm = new THREE.InstancedMesh(new THREE.ConeGeometry(1.5, 3.4, 8).translate(0, 1.7, 0), new THREE.MeshLambertMaterial({ color: 0xffffff }), spires.length);
  spires.forEach(([x, y, z, s], i) => { d.position.set(x, y, z); d.scale.set(s, s, s); d.rotation.set(0, r() * 3, 0); d.updateMatrix(); rm.setMatrixAt(i, d.matrix); col.set([0xc65a1e, 0xd9a441, 0x9c3232][Math.floor(r() * 3)]); rm.setColorAt(i, col); });
  for (const mm of [tm, sm, rm]) { mm.frustumCulled = false; mm.renderOrder = 8; scene.add(mm); }
  roofProps = [tm, sm, rm];
}
let roofProps = [];
let ROOFPROP_LIST = null; // the filtered building list, so props are never left on a dropped footprint
let roofLists = null; const tm_ph = null;

// ---------- platform crowds ----------
// Standing figures on the platforms, clustered near the middle and the entrances rather than spread evenly.
// Count follows the clock: busy at the morning and evening peaks, almost empty at 3 am. Generated, not surveyed.
function stationCrowdWeight(t) {
  const peaks = [[6.5, 11.2, 1.0], [15.8, 20.6, 1.0], [11.2, 15.8, 0.6], [5.4, 6.5, 0.5], [20.6, 22.6, 0.35]];
  let w = 0.08;
  for (const p of peaks) if (t >= p[0] && t <= p[1]) w = Math.max(w, p[2]);
  return w;
}
let stationCrowd = null;
function updateStationCrowd() {
  if (!stationCrowd) return;
  const w = stationCrowdWeight(env.st.t);
  const n = Math.round(stationCrowd[0].userData.total * w);
  for (const m of stationCrowd) m.count = Math.max(0, Math.min(m.userData.total, n));
}
function makeStationCrowd() {
  const names = ['Bhayandar', 'Mira Road', 'Mira Road Station East'];
  const spots = DATA.pois.filter((p) => names.includes(p[0]) && p[1] === 'station');
  const pos = [], seeds = [];
  const r = rng(3301);
  for (const sp of spots) {
    const sx = sp[2], sy = sp[3];
    let best = null;
    for (const rail of DATA.rail) {
      const f = rail[2];
      for (let i = 0; i < f.length / 2 - 1; i++) {
        const x0 = f[2 * i], y0 = f[2 * i + 1], x1 = f[2 * i + 2], y1 = f[2 * i + 3];
        const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy;
        if (!L2) continue;
        let t = ((sx - x0) * dx + (sy - y0) * dy) / L2; t = Math.max(0, Math.min(1, t));
        const px = x0 + t * dx, py = y0 + t * dy, d2 = (sx - px) ** 2 + (sy - py) ** 2;
        if (!best || d2 < best.d2) best = { d2, px, py, ang: Math.atan2(dy, dx) };
      }
    }
    if (!best || best.d2 > 40000) continue;
    let nx = -Math.sin(best.ang), ny = Math.cos(best.ang);
    const side = Math.sign((sx - best.px) * nx + (sy - best.py) * ny) || 1;
    nx *= side; ny *= side;
    const cx0 = best.px + nx * 14, cy0 = best.py + ny * 14;
    for (let i = 0; i < 120; i++) {
      const cl = r();
      const along = cl < 0.7 ? (r() - 0.5) * 88 : (r() - 0.5) * 200;
      const across = (r() - 0.5) * 11 + (r() < 0.35 ? 5.2 : 0);
      pos.push(cx0 + Math.cos(best.ang) * along - Math.sin(best.ang) * across, 1.45, -(cy0 + Math.sin(best.ang) * along + Math.cos(best.ang) * across));
      seeds.push(r());
    }
  }
  if (!pos.length) return;
  const n = pos.length / 3;
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const body = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.20, 0.92, 3, 6), mat, n);
  const head = new THREE.InstancedMesh(new THREE.SphereGeometry(0.185, 7, 6), mat, n);
  const hair = new THREE.InstancedMesh(new THREE.SphereGeometry(0.192, 7, 4, 0, Math.PI * 2, 0, Math.PI * 0.52), mat, n);
  const d = new THREE.Object3D(), col = new THREE.Color();
  const shirts = [0xd8d4c8, 0x2f4a6b, 0x8a3f3a, 0x3f5a3a, 0xd8b93a, 0x6b6f78, 0xb06a8a, 0x4a4a52];
  const skin = [0x8d5a3b, 0xa8704a, 0x6f4630, 0xc08a5e];
  const hairCol = [0x1e1815, 0x2a2320, 0x12100f, 0x3a2b21];
  for (let i = 0; i < n; i++) {
    d.position.set(pos[i * 3], pos[i * 3 + 1] + 0.70, pos[i * 3 + 2]);
    d.rotation.set(0, seeds[i] * 6.28, 0); d.updateMatrix();
    body.setMatrixAt(i, d.matrix);
    col.set(shirts[(seeds[i] * shirts.length) | 0]); body.setColorAt(i, col);
    d.position.y = pos[i * 3 + 1] + 1.50; d.updateMatrix();
    head.setMatrixAt(i, d.matrix);
    col.set(skin[(seeds[i] * skin.length) | 0]); head.setColorAt(i, col);
    d.position.y = pos[i * 3 + 1] + 1.51; d.updateMatrix();
    hair.setMatrixAt(i, d.matrix);
    col.set(hairCol[(seeds[i] * hairCol.length) | 0]); hair.setColorAt(i, col);
  }
  for (const m of [body, head, hair]) { m.frustumCulled = false; m.renderOrder = 9; m.userData.total = n; scene.add(m); }
  stationCrowd = [body, head, hair];
  updateStationCrowd();
}

// ---------- station landmarks (railway stations as platform + blue canopy) ----------
function makeStations() {
  const names = ['Bhayandar', 'Mira Road', 'Mira Road Station East'];
  const spots = DATA.pois.filter((p) => names.includes(p[0]) && p[1] === 'station');
  // paving joints on the platform surface: a tiny canvas texture, repeated along the platform, so the
  // apron stops being one blank slab when the camera looks down at it
  const paveCv = document.createElement('canvas'); paveCv.width = paveCv.height = 128;
  { const c = paveCv.getContext('2d'); c.fillStyle = '#a8a498'; c.fillRect(0, 0, 128, 128);
    c.strokeStyle = '#8d897e'; c.lineWidth = 2;
    for (let i = 0; i <= 128; i += 32) { c.beginPath(); c.moveTo(i, 0); c.lineTo(i, 128); c.stroke(); c.beginPath(); c.moveTo(0, i); c.lineTo(128, i); c.stroke(); }
    const rr2 = rng(17); for (let i = 0; i < 260; i++) { c.fillStyle = rr2() < 0.5 ? 'rgba(120,116,106,0.18)' : 'rgba(190,186,176,0.16)'; c.fillRect(rr2() * 128, rr2() * 128, 2 + rr2() * 5, 2 + rr2() * 5); } }
  const paveTex = new THREE.CanvasTexture(paveCv); paveTex.wrapS = paveTex.wrapT = THREE.RepeatWrapping; paveTex.repeat.set(50, 4); paveTex.colorSpace = THREE.SRGBColorSpace; paveTex.anisotropy = 4;
  const platMat = new THREE.MeshLambertMaterial({ color: 0xf7f4ee, map: paveTex });
  // corrugated canopy roof: fine ribbing plus weathering so the big platform canopy is not a blank plate
  const ribCv = document.createElement('canvas'); ribCv.width = 64; ribCv.height = 64;
  { const c = ribCv.getContext('2d'); c.fillStyle = '#8d959c'; c.fillRect(0, 0, 64, 64);
    // corrugated sheet: ribs run the length of the platform, so the variation is across the width only
    for (let i = 0; i < 64; i += 4) { c.fillStyle = '#858d94'; c.fillRect(0, i, 64, 1); c.fillStyle = '#959da3'; c.fillRect(0, i + 1, 64, 1); }
    c.fillStyle = '#6f777e'; c.fillRect(0, 0, 64, 1); c.fillRect(0, 32, 64, 1); }
  const ribTex = new THREE.CanvasTexture(ribCv); ribTex.wrapS = ribTex.wrapT = THREE.RepeatWrapping; ribTex.repeat.set(5, 4); ribTex.colorSpace = THREE.SRGBColorSpace; ribTex.anisotropy = 8;
  const roofMat = new THREE.MeshLambertMaterial({ color: 0xfff0e2, map: ribTex });
  const colMat = new THREE.MeshLambertMaterial({ color: 0x8f8b80 });
  const fobMat = new THREE.MeshLambertMaterial({ color: 0xb0b6bc });
  const copMat = new THREE.MeshLambertMaterial({ color: 0xd8d4c8 });
  const safeMat = new THREE.MeshLambertMaterial({ color: 0xd8b93a });
  const fobRoofMat = new THREE.MeshLambertMaterial({ color: 0xfff0e2 });
  const g = new THREE.Group();
  for (const [, , sx, sy] of spots) {
    let best = null;
    for (const [, , f] of DATA.rail) {
      for (let i = 0; i < f.length / 2 - 1; i++) {
        const x0 = f[2 * i], y0 = f[2 * i + 1], x1 = f[2 * i + 2], y1 = f[2 * i + 3];
        const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy;
        if (!L2) continue;
        let t = ((sx - x0) * dx + (sy - y0) * dy) / L2;
        t = Math.max(0, Math.min(1, t));
        const px = x0 + t * dx, py = y0 + t * dy, d2 = (sx - px) ** 2 + (sy - py) ** 2;
        if (!best || d2 < best.d2) best = { d2, px, py, ang: Math.atan2(dy, dx) };
      }
    }
    if (!best || best.d2 > 40000) continue;
    let nx = -Math.sin(best.ang), ny = Math.cos(best.ang);
    const side = Math.sign((sx - best.px) * nx + (sy - best.py) * ny) || 1;
    nx *= side; ny *= side;
    const cxp = best.px + nx * 14, cyp = best.py + ny * 14;
    const plat = new THREE.Mesh(new THREE.BoxGeometry(200, 1.4, 16), platMat);
    plat.position.set(cxp, 0.7, -cyp); plat.rotation.y = best.ang; plat.receiveShadow = true;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(190, 0.45, 15), roofMat);
    roof.position.set(cxp, 7.3, -cyp); roof.rotation.y = best.ang; roof.castShadow = true;
    g.add(plat, roof);
    // the canopy has to read as sitting on something: fascia along both edges, white platform coping strips
    for (const side of [-1, 1]) {
      const fas = new THREE.Mesh(new THREE.BoxGeometry(190, 0.85, 0.25), colMat);
      fas.position.set(cxp + Math.sin(best.ang) * 7.4 * side, 7.15, -(cyp - Math.cos(best.ang) * 7.4 * side));
      fas.rotation.y = best.ang; g.add(fas);
      const saf = new THREE.Mesh(new THREE.BoxGeometry(200, 0.05, 0.45), safeMat);
      saf.position.set(cxp + Math.sin(best.ang) * 6.1 * side, 1.45, -(cyp - Math.cos(best.ang) * 6.1 * side));
      saf.rotation.y = best.ang; g.add(saf);
      const cop = new THREE.Mesh(new THREE.BoxGeometry(200, 0.06, 0.7), copMat);
      cop.position.set(cxp + Math.sin(best.ang) * 7.3 * side, 1.43, -(cyp - Math.cos(best.ang) * 7.3 * side));
      cop.rotation.y = best.ang; g.add(cop);
    }
    // station building on the platform side, so the platform is not a bare slab in a field
    const sb = new THREE.Mesh(new THREE.BoxGeometry(26, 4.6, 9), platMat);
    sb.position.set(cxp + Math.sin(best.ang) * 15.5, 2.3, -(cyp - Math.cos(best.ang) * 15.5));
    sb.rotation.y = best.ang; sb.castShadow = true; sb.receiveShadow = true;
    const sbr = new THREE.Mesh(new THREE.BoxGeometry(27, 0.4, 10), roofMat);
    sbr.position.set(cxp + Math.sin(best.ang) * 15.5, 4.8, -(cyp - Math.cos(best.ang) * 15.5));
    sbr.rotation.y = best.ang; sbr.castShadow = true;
    g.add(sb, sbr);
    for (let s = -88; s <= 88; s += 22) {
      const cm = new THREE.Mesh(new THREE.BoxGeometry(0.8, 7, 0.8), colMat);
      cm.position.set(best.px + nx * 14 + Math.cos(best.ang) * s, 3.7, -(best.py + ny * 14 + Math.sin(best.ang) * s));
      cm.castShadow = true;
      g.add(cm);
    }
    // foot overbridge crossing the tracks, with stairs at both ends
    const bx = best.px + Math.cos(best.ang) * 42, by = best.py + Math.sin(best.ang) * 42;
    const walk = new THREE.Mesh(new THREE.BoxGeometry(64, 1.1, 4), fobMat);
    walk.position.set(bx, 8.6, -by); walk.rotation.y = best.ang + Math.PI / 2; walk.castShadow = true;
    const wr = new THREE.Mesh(new THREE.BoxGeometry(66, 0.5, 4.6), fobRoofMat);
    wr.position.set(bx, 11.6, -by); wr.rotation.y = best.ang + Math.PI / 2; wr.castShadow = true;
    g.add(walk, wr);
    for (const e of [-1, 1]) {
      const ex = bx + Math.cos(best.ang + Math.PI / 2) * 30 * e, ey = by + Math.sin(best.ang + Math.PI / 2) * 30 * e;
      const stairGeo = new THREE.BoxGeometry(3, 0.7, 17);
      stairGeo.rotateX(e * 0.53);
      const stair = new THREE.Mesh(stairGeo, fobMat);
      stair.position.set(ex, 4.5, -ey); stair.rotation.y = best.ang + Math.PI / 2; stair.castShadow = true;
      g.add(stair);
      for (const ps of [-0.32, 0.32]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, 9, 0.5), colMat);
        post.position.set(bx + Math.cos(best.ang + Math.PI / 2) * 14 * e + Math.cos(best.ang) * ps * 4, 4.5, -(by + Math.sin(best.ang + Math.PI / 2) * 14 * e + Math.sin(best.ang) * ps * 4));
        g.add(post);
      }
    }
  }
  scene.add(g);
}

let boatMesh = null, boatList = [];
const _boatD = new THREE.Object3D();
function makeBoats() {
  const list = boatPositions(DATA, 55);
  if (!list.length) return;
  boatList = list;
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  boatMesh = new THREE.InstancedMesh(makeBoatGeometry(), mat, list.length);
  const d = new THREE.Object3D(), col = new THREE.Color(), r = rng(31);
  const cols = [0x8a5a48, 0x4a5a6a, 0x6a6a58, 0x9a8a6a, 0xb8b4aa, 0x5a6a6a, 0x7a5a5a];
  list.forEach(([x, y, s, rot], i) => {
    d.position.set(x, 0.05, -y); d.scale.set(s, s, s); d.rotation.y = rot; d.updateMatrix();
    boatMesh.setMatrixAt(i, d.matrix);
    col.set(cols[(r() * cols.length) | 0]).multiplyScalar(0.85 + r() * 0.3);
    boatMesh.setColorAt(i, col);
  });
  boatMesh.renderOrder = 7; boatMesh.frustumCulled = false;
  scene.add(boatMesh);
}
function updateBoats(t) {
  if (!boatMesh) return;
  for (let i = 0; i < boatList.length; i++) {
    const [x, y, s, rot] = boatList[i];
    const ph = x * 0.37 + y * 0.53;
    _boatD.position.set(x, 0.05 + Math.sin(t * 0.9 + ph) * 0.055, -y);
    _boatD.rotation.set(Math.sin(t * 0.7 + ph) * 0.035, rot, Math.cos(t * 0.8 + ph * 1.3) * 0.045);
    _boatD.scale.set(s, s, s); _boatD.updateMatrix();
    boatMesh.setMatrixAt(i, _boatD.matrix);
  }
  boatMesh.instanceMatrix.needsUpdate = true;
}


function makeTrees() {
  const raw = treePositions(DATA, QUAL.high.trees);
  // Reject trees that would grow through a building, stand on the railway or on a platform.
  // Building footprints are bucketed into 60 m cells so this stays cheap over 31k buildings.
  const cell = 60, bgrid = new Map();
  for (const b of (BUILDING_LIST || DATA.b)) {
    const f = b[2]; if (!f || f.length < 8) continue;
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (let i = 0; i < f.length; i += 2) { const X = f[i], Y = f[i + 1]; if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; }
    const rec = { f, x0, x1, y0, y1 };
    for (let gx = Math.floor(x0 / cell); gx <= Math.floor(x1 / cell); gx++) for (let gy = Math.floor(y0 / cell); gy <= Math.floor(y1 / cell); gy++) {
      const kk = gx + ':' + gy; let arr = bgrid.get(kk); if (!arr) { arr = []; bgrid.set(kk, arr); } arr.push(rec);
    }
  }
  const pip = (f, x, y) => { let ins = false; const n = f.length / 2; for (let i = 0, j = n - 1; i < n; j = i++) { const xi = f[2 * i], yi = f[2 * i + 1], xj = f[2 * j], yj = f[2 * j + 1]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins; } return ins; };
  const rc = 13, railCells = new Set();
  for (const [, , f] of DATA.rail) {
    if (!f || f.length < 4) continue;
    for (let i = 0; i + 3 < f.length; i += 2) {
      const ax = f[i], ay = f[i + 1], bx = f[i + 2], by = f[i + 3];
      const L = Math.hypot(bx - ax, by - ay), steps = Math.max(1, Math.ceil(L / 4));
      for (let st = 0; st <= steps; st++) {
        const t = st / steps, x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
        const cx0 = Math.floor(x / rc), cy0 = Math.floor(y / rc);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) railCells.add((cx0 + dx) + ':' + (cy0 + dy));
      }
    }
  }
  let dropped = 0;
  const list = raw.filter(([x, y]) => {
    if (railCells.has(Math.floor(x / rc) + ':' + Math.floor(y / rc))) { dropped++; return false; }
    const arr = bgrid.get(Math.floor(x / cell) + ':' + Math.floor(y / cell));
    if (arr) for (const b of arr) if (x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1 && pip(b.f, x, y)) { dropped++; return false; }
    return true;
  });
  console.log('trees: kept', list.length, 'dropped', dropped, 'of', raw.length);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  treeMesh = new THREE.InstancedMesh(makeTreeGeometry(), mat, list.length);
  const d = new THREE.Object3D(), col = new THREE.Color(), r = rng(8);
  // three silhouettes out of one geometry by non-uniform scaling: round, columnar (tamarind/mango) and
  // wide spreading (neem), plus a 0.5-1.9 size range so the rows stop reading as copies
  list.forEach(([x, y, s, wood], i) => {
    const sp = r();
    let sx = s, sy = s, sz = s;
    if (sp < 0.34) { sx *= 0.78; sz *= 0.78; sy *= 1.45; }
    else if (sp < 0.62) { sx *= 1.35; sz *= 1.35; sy *= 0.72; }
    sy *= 0.85 + r() * 0.45;
    const big = 0.55 + r() * 1.15;
    d.position.set(x, 0.2 + terrainHAt(x, y), -y); d.scale.set(sx * big, sy * big, sz * big); d.rotation.set((r() - 0.5) * 0.05, r() * 6.28, (r() - 0.5) * 0.05); d.updateMatrix(); treeMesh.setMatrixAt(i, d.matrix);
    col.setHSL(0.17 + r() * 0.09, 0.08 + r() * 0.11, (wood === 2 ? 0.16 : wood ? 0.26 : 0.34) + r() * 0.16); treeMesh.setColorAt(i, col);
  });
  treeMesh.renderOrder = 7; treeMesh.castShadow = true; treeMesh.frustumCulled = false; treeMesh.count = Math.min(QUAL[quality].trees, list.length);
  treeMesh.userData.total = list.length; scene.add(treeMesh);
}

// ---------- traffic ----------
let cars = null;
const dummy = new THREE.Object3D(); // shared dummy; traffic superseded by the living city

// ---------- street clutter: parked two-wheelers, handcarts, bins, parked autos along shopfronts ----------
function makeStreetClutter() {
  const r = rng(9137);
  const BL = BUILDING_LIST || DATA.b;
  // every footprint vertex, in a coarse grid: a kerb spot can ask "is there a shopfront wall here?"
  const CELL = 50, grid = new Map();
  for (const b of BL) {
    const f = b[2]; if (!f || f.length < 6) continue;
    for (let i = 0; i < f.length; i += 2) {
      const k = Math.floor(f[i] / CELL) + ':' + Math.floor(f[i + 1] / CELL);
      let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(f[i], f[i + 1]);
    }
  }
  const nearBuilding = (x, y, rad) => {
    const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL), r2 = rad * rad;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const a = grid.get((gx + i) + ':' + (gy + j)); if (!a) continue;
      for (let k = 0; k < a.length; k += 2) { const dx = a[k] - x, dy = a[k + 1] - y; if (dx * dx + dy * dy < r2) return true; }
    }
    return false;
  };
  // density matters more than coverage: clutter the streets around the station, where every view is pointed
  const anchor = DATA.pois.find((p) => p[0] === 'Bhayandar') || [-241.8, 0, 1679];
  const AX = anchor[2], AY = anchor[3], R2 = 1000 * 1000;
  const paths = [];
  for (const [k, , f] of DATA.r) { if (k > 4) continue; const p = makePath(f); if (p.len >= 60) paths.push(p); }
  const scoot = [], cart = [], bins = [], autos = [];
  const o = {};
  for (const p of paths) {
    for (let s = 6; s < p.len - 6; s += 4.5) {
      sampleAt(p, s, o);
      if ((o.x - AX) ** 2 + (o.y - AY) ** 2 > R2) continue;
      if (r() > 0.6) continue;
      if (!nearBuilding(o.x, o.y, 22)) continue;      // only where there is a shopfront to park against
      const side = r() < 0.5 ? -1 : 1, off = 4.6 + r() * 1.6;
      const x = o.x - o.dy * off * side, y = o.y + o.dx * off * side;
      const yaw = Math.atan2(o.dx, -o.dy) + (side > 0 ? 0 : Math.PI) + (r() - 0.5) * 0.35;
      const q = r();
      if (q < 0.66) scoot.push([x, y, yaw]);
      else if (q < 0.78) cart.push([x, y, yaw + (r() - 0.5) * 0.7]);
      else if (q < 0.92) bins.push([x, y, r() * 6.28]);
      else autos.push([x, y, yaw]);
    }
  }
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const pick = (a, n) => shuffle(a).slice(0, n);
  const S = pick(scoot, 3000), C = pick(cart, 260), B = pick(bins, 500), A = pick(autos, 180);
  const d = new THREE.Object3D(), col = new THREE.Color();
  const hash = (s, i) => { const v = Math.sin(s * 12.9898 + i * 78.233) * 43758.5453; return Math.abs(Math.floor(v)); };
  const mk = (geo, list, cols, seed) => {
    if (!list.length) return;
    const m = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff }), list.length);
    list.forEach(([x, y, a], i) => { d.position.set(x, 0.25, -y); d.rotation.set(0, a, 0); d.updateMatrix(); m.setMatrixAt(i, d.matrix); col.set(cols[hash(seed, i) % cols.length]); m.setColorAt(i, col); });
    m.frustumCulled = false; m.renderOrder = 7; scene.add(m);
  };
  mk(new THREE.BoxGeometry(0.52, 0.6, 1.75).translate(0, 0.6, 0), S, [0x1d2126, 0xd8d5cc, 0x8f2f2a, 0x2c4a6b, 0x555a60, 0xc9c2b4], 3);
  if (S.length) {
    const w = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.27, 0.27, 0.13, 8).rotateZ(Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x22252a }), S.length * 2);
    S.forEach(([x, y, a], i) => {
      for (let k = 0; k < 2; k++) {
        d.position.set(x - Math.sin(a) * (k ? 0.62 : -0.62), 0.5, -y - Math.cos(a) * (k ? 0.62 : -0.62));
        d.rotation.set(0, a, 0); d.updateMatrix(); w.setMatrixAt(i * 2 + k, d.matrix);
      }
    });
    w.frustumCulled = false; w.renderOrder = 7; scene.add(w);
  }
  mk(new THREE.BoxGeometry(1.15, 0.42, 2.1).translate(0, 0.55, 0), C, [0x7d6242, 0x8a6b46, 0x6c5a3e], 11);
  mk(new THREE.CylinderGeometry(0.33, 0.29, 0.92, 8).translate(0, 0.46, 0), B, [0x2f5a3a, 0x2a4a63, 0x6a6a64], 17);
  if (A.length) {
    const ab = new THREE.InstancedMesh(new THREE.BoxGeometry(1.55, 1.05, 2.6).translate(0, 0.8, 0), new THREE.MeshLambertMaterial({ color: 0x14181f }), A.length);
    const ac = new THREE.InstancedMesh(new THREE.BoxGeometry(1.45, 0.75, 1.7).translate(0, 1.6, -0.2), new THREE.MeshLambertMaterial({ color: 0xe8c34a }), A.length);
    A.forEach(([x, y, a], i) => { d.position.set(x, 0.25, -y); d.rotation.set(0, a, 0); d.updateMatrix(); ab.setMatrixAt(i, d.matrix); ac.setMatrixAt(i, d.matrix); });
    for (const m of [ab, ac]) { m.frustumCulled = false; m.renderOrder = 7; scene.add(m); }
  }
  window.__clutter = { scoot: S.length, cart: C.length, bins: B.length, autos: A.length, found: scoot.length };
}

// ---------- cattle on the road: two or three cows standing in a lane or on a verge ----------
function makeStreetCows() {
  const r = rng(5501);
  const BL = BUILDING_LIST || DATA.b;
  const CELL = 40, grid = new Map();
  for (const b of BL) {
    const f = b[2]; if (!f || f.length < 6) continue;
    for (let i = 0; i < f.length; i += 2) {
      const k = Math.floor(f[i] / CELL) + ':' + Math.floor(f[i + 1] / CELL);
      let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(f[i], f[i + 1]);
    }
  }
  const nearBuilding = (x, y, rad) => {
    const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL), r2 = rad * rad;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const a = grid.get((gx + i) + ':' + (gy + j)); if (!a) continue;
      for (let k = 0; k < a.length; k += 2) { const dx = a[k] - x, dy = a[k + 1] - y; if (dx * dx + dy * dy < r2) return true; }
    }
    return false;
  };
  const anchor = DATA.pois.find((p) => p[0] === 'Bhayandar') || [-241.8, 0, 1679];
  const AX = anchor[2], AY = anchor[3];
  const paths = [];
  for (const [k, , f] of DATA.r) { if (k > 2) continue; const p = makePath(f); if (p.len >= 80) paths.push(p); }
  const spots = [];
  const o = {};
  for (const p of paths) {
    for (let s = 8; s < p.len - 8; s += 9) {
      if (spots.length >= 4) break;
      sampleAt(p, s, o);
      if ((o.x - AX) ** 2 + (o.y - AY) ** 2 > 520 * 520) continue;
      if (r() > 0.012) continue;
      const side = r() < 0.5 ? -1 : 1, off = 2.4 + r() * 1.2;
      const x = o.x - o.dy * off * side, y = o.y + o.dx * off * side;
      if (nearBuilding(x, y, 9)) continue;
      spots.push([x, y, Math.atan2(o.dx, -o.dy) + (r() - 0.5) * 0.5, r()]);
    }
  }
  if (!spots.length) return;
  const n = spots.length;
  const bodyG = new THREE.BoxGeometry(0.82, 0.92, 1.95).translate(0, 1.06, 0);
  const headG = new THREE.BoxGeometry(0.44, 0.48, 0.66).translate(0, 1.46, -1.16);
  const legG = new THREE.BoxGeometry(0.16, 0.62, 0.18).translate(0, 0.31, 0);
  const hornG = new THREE.ConeGeometry(0.055, 0.24, 5).translate(0, 1.82, -1.2);
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const body = new THREE.InstancedMesh(bodyG, mat, n), head = new THREE.InstancedMesh(headG, mat, n);
  const legs = new THREE.InstancedMesh(legG, mat, n * 4), horns = new THREE.InstancedMesh(hornG, mat, n * 2);
  const hide = [0xd9d3c6, 0xb48d61, 0x2b2825, 0xc8bfae];
  const d = new THREE.Object3D(), col = new THREE.Color();
  spots.forEach(([x, y, a, k], i) => {
    d.position.set(x, 0, -y); d.rotation.set(0, a, 0); d.updateMatrix();
    body.setMatrixAt(i, d.matrix); head.setMatrixAt(i, d.matrix);
    col.set(hide[(k * hide.length) | 0]); body.setColorAt(i, col); head.setColorAt(i, col);
    for (let L = 0; L < 4; L++) {
      d.position.set(x + (L % 2 ? 0.29 : -0.29), 0, -y + (L < 2 ? -0.66 : 0.66));
      d.rotation.set(0, a, 0); d.updateMatrix(); legs.setMatrixAt(i * 4 + L, d.matrix);
    }
    for (let H = 0; H < 2; H++) {
      d.position.set(x + (H ? 0.14 : -0.14), 0, -y); d.rotation.set(0, a, 0); d.updateMatrix(); horns.setMatrixAt(i * 2 + H, d.matrix);
    }
  });
  for (const m of [body, head, legs, horns]) { m.frustumCulled = false; m.renderOrder = 8; scene.add(m); }
  window.__cows = n;
}

// ---------- shopfronts: a coloured band at ground level plus an awning on the road-facing wall ----------
function makeShopfronts() {
  const r = rng(3131);
  const BL = BUILDING_LIST || DATA.b;
  const anchor = DATA.pois.find((p) => p[0] === 'Bhayandar') || [-241.8, 0, 1679];
  const AX = anchor[2], AY = anchor[3];
  const CELL = 50, rg = new Map(), o = {};
  for (const [k, , f] of DATA.r) {
    if (k > 4) continue;
    const p = makePath(f); if (p.len < 30) continue;
    for (let s = 3; s < p.len; s += 6) {
      sampleAt(p, s, o);
      const key = Math.floor(o.x / CELL) + ':' + Math.floor(o.y / CELL);
      let a = rg.get(key); if (!a) rg.set(key, a = []); a.push(o.x, o.y);
    }
  }
  const nearestRoad = (x, y) => {
    const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL);
    let bx = 0, by = 0, bd = 1e9;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const a = rg.get((gx + i) + ':' + (gy + j)); if (!a) continue;
      for (let k = 0; k < a.length; k += 2) { const dx = a[k] - x, dy = a[k + 1] - y, d2 = dx * dx + dy * dy; if (d2 < bd) { bd = d2; bx = a[k]; by = a[k + 1]; } }
    }
    return bd < 1e9 ? { x: bx, y: by, d: Math.sqrt(bd) } : null;
  };
  const FRONT = [0x2f4a6b, 0x8a3f3a, 0x3f5a3a, 0xb5762f, 0x6b4a7a, 0x2f6b6b, 0x8f8a80, 0x7a5a3a, 0x40566b, 0xa8563f];
  const AWN = [0xd8d2c4, 0x8a3f3a, 0x2f4a6b, 0x3f5a3a, 0xc9a23a, 0xb5ae9e];
  const bands = [], awns = [];
  for (const b of BL) {
    const f = b[2]; if (!f || f.length < 8) continue;
    const np = f.length / 2;
    let cx = 0, cy = 0;
    for (let i = 0; i < f.length; i += 2) { cx += f[i]; cy += f[i + 1]; }
    cx /= np; cy /= np;
    if ((cx - AX) ** 2 + (cy - AY) ** 2 > 700 * 700) continue;
    const nr = nearestRoad(cx, cy);
    if (!nr || nr.d > 40) continue;
    // the built wall is the footprint edge, so the band goes on the edge nearest the road, not the bbox side
    let be = null, bd = 1e9;
    for (let i = 0; i < np; i++) {
      const ax = f[2 * i], ay = f[2 * i + 1];
      const bx = f[2 * ((i + 1) % np)], by = f[2 * ((i + 1) % np) + 1];
      const L = Math.hypot(bx - ax, by - ay); if (L < 3.5) continue;
      const mx = (ax + bx) / 2, my = (ay + by) / 2;
      const d2 = (mx - nr.x) ** 2 + (my - nr.y) ** 2;
      if (d2 < bd) { bd = d2; be = { ax, ay, bx, by, L }; }
    }
    if (!be) continue;
    const dx = (be.bx - be.ax) / be.L, dy = (be.by - be.ay) / be.L;
    let nx = dy, ny = -dx;
    const mx = (be.ax + be.bx) / 2, my = (be.ay + be.by) / 2;
    if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; }
    const yaw = Math.atan2(dy, dx);
    const hh = 2.7 + r() * 0.6;
    bands.push([mx + nx * 0.22, -(my + ny * 0.22), yaw, be.L * 0.94, hh, r()]);
    if (r() < 0.55) awns.push([mx + nx * 0.7, -(my + ny * 0.7), yaw, be.L * 0.9, hh + 0.16, r()]);
  }
  if (!bands.length) return;
  const d = new THREE.Object3D(), col = new THREE.Color();
  const mk = (list, cols, seed) => {
    if (!list.length) return;
    const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshLambertMaterial({ color: 0xffffff }), list.length);
    list.forEach(([x, z, yaw, sw, hh], i) => {
      d.position.set(x, 0, z); d.rotation.set(0, yaw, 0); d.scale.set(sw, hh, 0.38);
      d.updateMatrix(); m.setMatrixAt(i, d.matrix);
      col.set(cols[Math.abs(Math.floor(Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453)) % cols.length]); m.setColorAt(i, col);
    });
    m.frustumCulled = false; m.renderOrder = 6; scene.add(m);
  };
  mk(bands, FRONT, 5);
  mk(awns, AWN, 9);
  window.__shopfronts = bands.length;
}

// ---------- auto-rickshaw stands at stations ----------
function makeAutoStands() {
  const names = ['Bhayandar', 'Mira Road', 'Mira Road Station East'];
  const spots = DATA.pois.filter((p) => names.includes(p[0]) && p[1] === 'station');
  const paths = [];
  for (const [k, , f] of DATA.r) { if (k > 4) continue; const p = makePath(f); if (p.len >= 60) paths.push(p); }
  const r = rng(77), o = {}, places = [];
  for (const [, , x, y] of spots) {
    let best = null;
    for (const p of paths) {
      for (let s = 0; s < p.len; s += 12) {
        sampleAt(p, s, o);
        const d = (o.x - x) * (o.x - x) + (o.y - y) * (o.y - y);
        if (!best || d < best.d) best = { d, p, s };
      }
    }
    if (!best) continue;
    const n = 6 + ((r() * 5) | 0);
    for (let i = 0; i < n; i++) {
      const s = Math.max(4, Math.min(best.p.len - 4, best.s - 20 + i * 3.6));
      sampleAt(best.p, s, o);
      places.push([o.x - o.dy * 4.4, o.y + o.dx * 4.4, Math.atan2(o.dx, -o.dy) + (r() - 0.5) * 0.25]);
    }
  }
  if (!places.length) return;
  const geo = new THREE.BoxGeometry(1.55, 1.05, 2.6); geo.translate(0, 0.8, 0);
  const cg = new THREE.BoxGeometry(1.45, 0.75, 1.7); cg.translate(0, 1.6, -0.2);
  const body = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0x14181f }), places.length);
  const cab = new THREE.InstancedMesh(cg, new THREE.MeshLambertMaterial({ color: 0xe8c34a }), places.length);
  const d = new THREE.Object3D();
  places.forEach(([x, y, a], i) => {
    d.position.set(x, 0.25, -y); d.rotation.set(0, a, 0); d.updateMatrix();
    body.setMatrixAt(i, d.matrix); cab.setMatrixAt(i, d.matrix);
  });
  for (const m of [body, cab]) { m.renderOrder = 7; scene.add(m); }
}

// ---------- level-crossing gates where roads cross the tracks ----------
function vbox(pos, col, nrm, cx, cy, cz, sx, sy, sz, vx, vy, color) {
  const yaw = Math.atan2(vx, -vy), c = Math.cos(yaw), s = Math.sin(yaw);
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const cs = [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz], [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]];
  const P = cs.map(([x, y, z]) => [cx + x * c + z * s, cy + y, cz - x * s + z * c]);
  const quads = [[4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6], [0, 4, 7, 3], [7, 6, 2, 3], [4, 0, 1, 5]];
  for (const [a, b, cc, d] of quads) {
    const ux = P[b][0] - P[a][0], uy = P[b][1] - P[a][1], uz = P[b][2] - P[a][2];
    const wx = P[cc][0] - P[a][0], wy = P[cc][1] - P[a][1], wz = P[cc][2] - P[a][2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (const i of [a, b, cc, a, cc, d]) { pos.push(P[i][0], P[i][1], P[i][2]); col.push(color[0], color[1], color[2]); nrm.push(nx, ny, nz); }
  }
}
function makeLevelCrossings() {
  if (!XINGS.length) return;
  const pos = [], col = [], nrm = [];
  const POST = [0.93, 0.78, 0.12], POSTD = [0.12, 0.12, 0.13], RED = [0.82, 0.1, 0.1], WHITE = [0.93, 0.93, 0.9];
  const CABIN = [0.9, 0.86, 0.76], ROOF = [0.14, 0.28, 0.52], LIGHT = [0.95, 0.08, 0.08];
  for (const [x, y, ra, oa, cls, roadW] of XINGS) {
    const dx = Math.cos(oa), dy = Math.sin(oa);       // road direction (map)
    const nx = -dy, ny = dx;                            // road normal (map)
    const gateD = 6.5, side = roadW / 2 + 1.3;
    for (const s of [1, -1]) {
      const bx = x + dx * s * gateD, by = y + dy * s * gateD;
      for (const q of [1, -1]) {
        const px = bx + nx * q * side, py = by + ny * q * side;
        vbox(pos, col, nrm, px, 0.85, -py, 0.38, 1.7, 0.38, dx, dy, POST);
        vbox(pos, col, nrm, px, 1.78, -py, 0.46, 0.16, 0.46, dx, dy, POSTD);
        vbox(pos, col, nrm, px, 1.55, -py, 0.34, 0.34, 0.34, dx, dy, LIGHT);
      }
      // raised striped barrier arm from the post on the +n side, toward road centre
      const ax = bx + nx * side, ay = by + ny * side;
      for (let i = 0; i < 5; i++) {
        const hx = ax - nx * (0.55 + i * 0.48), hy = ay - ny * (0.55 + i * 0.48);
        vbox(pos, col, nrm, hx, 1.75 + (i + 0.5) * 1.18, -hy, 0.22, 1.15, 0.22, -nx, -ny, i % 2 ? WHITE : RED);
      }
    }
    if (cls <= 2) {
      const cx2 = x + dx * gateD * 1.5 + nx * (side + 2.6), cy2 = y + dy * gateD * 1.5 + ny * (side + 2.6);
      vbox(pos, col, nrm, cx2, 1.25, -cy2, 2.4, 2.5, 2.4, dx, dy, CABIN);
      vbox(pos, col, nrm, cx2, 2.62, -cy2, 2.8, 0.24, 2.8, dx, dy, ROOF);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }));
  m.renderOrder = 7; m.castShadow = true; scene.add(m);
}

// ---------- bus stops (OSM highway=bus_stop, 59 real stops) ----------
function makeBusStops() {
  if (!BUSSTOPS.length) return;
  const pos = [], col = [], nrm = [];
  const POSTC = [0.16, 0.17, 0.19], ROOF = [0.72, 0.12, 0.12], BENCH = [0.55, 0.56, 0.58], POLE = [0.5, 0.52, 0.55], SIGN = [0.1, 0.25, 0.6];
  const paths = [];
  for (const [k, , f] of DATA.r) { if (k > 4) continue; const p = makePath(f); if (p.len >= 20) paths.push(p); }
  const o = {};
  for (const [x, y] of BUSSTOPS) {
    let best = null;
    for (const p of paths) {
      for (let s = 0; s < p.len; s += 8) {
        sampleAt(p, s, o);
        const d = (o.x - x) * (o.x - x) + (o.y - y) * (o.y - y);
        if (!best || d < best.d) best = { d, p, s };
      }
    }
    if (!best) continue;
    sampleAt(best.p, best.s, o);
    const dx = o.dx, dy = o.dy;
    vbox(pos, col, nrm, x + dx * 1.6, 1.05, -(y + dy * 1.6), 0.14, 2.1, 0.14, dx, dy, POSTC);
    vbox(pos, col, nrm, x - dx * 1.6, 1.05, -(y - dy * 1.6), 0.14, 2.1, 0.14, dx, dy, POSTC);
    vbox(pos, col, nrm, x, 2.2, -y, 1.8, 0.12, 3.8, dx, dy, ROOF);
    vbox(pos, col, nrm, x, 0.55, -y, 0.6, 0.1, 3.0, dx, dy, BENCH);
    vbox(pos, col, nrm, x, 0.28, -y, 0.5, 0.45, 2.8, dx, dy, BENCH);
    const sx = x + dx * 2.5, sy = y + dy * 2.5;
    vbox(pos, col, nrm, sx, 1.4, -sy, 0.1, 2.8, 0.1, dx, dy, POLE);
    vbox(pos, col, nrm, sx, 2.62, -sy, 0.07, 0.5, 0.7, dx, dy, SIGN);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }));
  m.renderOrder = 7; m.castShadow = true; scene.add(m);
}

// ---------- hawker stalls near the railway stations ----------
function makeHawkers() {
  const names = ['Bhayandar', 'Mira Road', 'Mira Road Station East'];
  const spots = DATA.pois.filter((p) => names.includes(p[0]) && p[1] === 'station');
  const paths = [];
  for (const [k, , f] of DATA.r) { if (k > 3) continue; const p = makePath(f); if (p.len >= 60) paths.push(p); }
  const r = rng(1234), o = {}, pos = [], col = [], nrm = [];
  const AWN = [[0.85, 0.2, 0.15], [0.15, 0.45, 0.75], [0.9, 0.7, 0.1], [0.2, 0.6, 0.3], [0.75, 0.3, 0.6]];
  const COUNT = [0.85, 0.8, 0.7], GOODS = [0.9, 0.5, 0.15], CRATE = [0.6, 0.45, 0.3], POSTC2 = [0.2, 0.2, 0.22];
  let ni = 0;
  for (const [, , sx, sy] of spots) {
    const cands = [];
    for (const p of paths) {
      for (let s = 0; s < p.len; s += 10) {
        sampleAt(p, s, o);
        const d = Math.hypot(o.x - sx, o.y - sy);
        if (d < 220) cands.push([o.x, o.y, o.dx, o.dy, d]);
      }
    }
    cands.sort((a, b) => a[4] - b[4]);
    const n = Math.min(10, 6 + ((r() * 5) | 0), cands.length);
    for (let i = 0; i < n; i++) {
      const c = cands[Math.min(cands.length - 1, (i * 2.7) | 0)];
      const nx = -c[3], ny = c[2];
      const side = i % 2 ? 1 : -1;
      const x = c[0] + nx * side * 4.8, y = c[1] + ny * side * 4.8;
      const hx = -nx * side, hy = -ny * side; // face the road
      const awn = AWN[(ni++) % AWN.length];
      vbox(pos, col, nrm, x, 0.5, -y, 1.1, 1.0, 1.7, hx, hy, COUNT);
      vbox(pos, col, nrm, x, 1.06, -y, 0.9, 0.14, 1.4, hx, hy, GOODS);
      vbox(pos, col, nrm, x - hx * 0.6 + hy * 0.75, 1.0, -(y - hy * 0.6 - hx * 0.75), 0.08, 2.0, 0.08, hx, hy, POSTC2);
      vbox(pos, col, nrm, x - hx * 0.6 - hy * 0.75, 1.0, -(y - hy * 0.6 + hx * 0.75), 0.08, 2.0, 0.08, hx, hy, POSTC2);
      vbox(pos, col, nrm, x - hx * 0.35, 2.05, -(y - hy * 0.35), 1.9, 0.08, 2.1, hx, hy, awn);
      vbox(pos, col, nrm, x + hx * 1.1, 0.3, -(y + hy * 1.1), 0.6, 0.6, 0.6, hx, hy, CRATE);
    }
  }
  if (!pos.length) return;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }));
  m.renderOrder = 7; m.castShadow = true; scene.add(m);
}

// ---------- trains ----------
const trains = [];
function makeTrains() {
  const lines = DATA.tl.slice(0, 3).map(makePath);
  const CO = 9, L = 20.5;
  const body = new THREE.InstancedMesh(new THREE.BoxGeometry(3.1, 3.5, 20).translate(0, 2.4, 0), new THREE.MeshLambertMaterial({ color: 0xf1f1ef }), lines.length * CO * 2);
  const stripe = new THREE.InstancedMesh(new THREE.BoxGeometry(3.14, 0.8, 20.04).translate(0, 1.6, 0), new THREE.MeshLambertMaterial({ color: 0x1b4fa0 }), lines.length * CO * 2);
  const glow = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, 0.7, 0.2).translate(0, 3.2, 10.1), new THREE.MeshBasicMaterial({ color: 0xfff6d0, fog: false }), lines.length * CO * 2);
  for (const m of [body, stripe, glow]) { m.frustumCulled = false; m.renderOrder = 7; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(m); }
  lines.forEach((p, li) => {
    [1, -1].forEach((dir, di) => trains.push({ p, dir, s: (p.len * (0.2 + 0.5 * di + 0.1 * li)) % p.len, v: 17 + li * 2, CO, L, base: (li * 2 + di) * CO, o: {} }));
  });
  trains.meshes = { body, stripe, glow };
}
const tr = new THREE.Object3D();
function updateTrains(dt, night) {
  if (!trains.meshes) return;
  trains.meshes.glow.visible = night > 0.15 || WEATHER[env.st.weather].grey > 0.5;
  for (const t of trains) {
    t.s += t.v * dt * t.dir;
    if (t.s > t.p.len + t.CO * t.L) t.s = 0; else if (t.s < -t.CO * t.L) t.s = t.p.len;
    for (let i = 0; i < t.CO; i++) {
      let s = t.s - i * t.L * t.dir;
      const vis = s >= 0 && s <= t.p.len;
      s = Math.min(t.p.len, Math.max(0, s));
      const o = t.o; o.seg = 0; sampleAt(t.p, s, o);
      const hx = o.dx * t.dir, hy = o.dy * t.dir;
      tr.position.set(o.x, vis ? 0.5 : -50, -o.y);
      tr.rotation.set(0, Math.atan2(hx, -hy), 0); tr.updateMatrix();
      const idx = t.base + i;
      trains.meshes.body.setMatrixAt(idx, tr.matrix); trains.meshes.stripe.setMatrixAt(idx, tr.matrix);
      trains.meshes.glow.setMatrixAt(idx, tr.matrix);
    }
  }
  for (const m of Object.values(trains.meshes)) m.instanceMatrix.needsUpdate = true;
}

// ---------- overhead catenary (portal masts + contact wires along the tracks) ----------
function makeCatenary() {
  const lines = DATA.tl.slice(0, 3).map(makePath);
  const SPAN = 46, LAT = 4.1, o = {};
  let nSpans = 0;
  for (const p of lines) nSpans += Math.max(0, Math.floor(p.len / SPAN) - 1);
  if (!nSpans) return;
  const colG = new THREE.BoxGeometry(0.34, 6.6, 0.34); colG.translate(0, 3.3, 0);
  const beamG = new THREE.BoxGeometry(LAT * 2 + 0.9, 0.24, 0.24); beamG.translate(0, 6.0, 0);
  const mMat = new THREE.MeshLambertMaterial({ color: 0x6b7076 });
  const cols = new THREE.InstancedMesh(colG, mMat, nSpans * 2);
  const beams = new THREE.InstancedMesh(beamG, mMat, nSpans);
  const d = new THREE.Object3D();
  const wirePts = [];
  let ci = 0;
  for (const p of lines) {
    const n = Math.max(0, Math.floor(p.len / SPAN) - 1);
    let prev = null;
    for (let s = 0; s <= p.len; s += 8) {
      sampleAt(p, Math.min(s, p.len), o);
      const sag = 0.22 * Math.abs(Math.sin((Math.PI * s) / SPAN));
      const y = 5.6 - sag;
      if (prev) wirePts.push(prev[0], prev[1], prev[2], o.x, y, -o.y);
      prev = [o.x, y, -o.y];
    }
    for (let i = 1; i <= n; i++) {
      const s = i * SPAN;
      if (s > p.len - 4) break;
      sampleAt(p, s, o);
      const rot = Math.atan2(o.dx, -o.dy);
      d.position.set(o.x - o.dy * LAT, 0.1, -(o.y + o.dx * LAT)); d.rotation.set(0, rot, 0); d.updateMatrix();
      cols.setMatrixAt(ci * 2, d.matrix);
      d.position.set(o.x + o.dy * LAT, 0.1, -(o.y - o.dx * LAT)); d.updateMatrix();
      cols.setMatrixAt(ci * 2 + 1, d.matrix);
      d.position.set(o.x, 0.1, -o.y); d.updateMatrix();
      beams.setMatrixAt(ci, d.matrix);
      ci++;
    }
  }
  cols.count = ci * 2; beams.count = ci;
  for (const m of [cols, beams]) { m.renderOrder = 7; m.frustumCulled = false; scene.add(m); }
  const wg = new THREE.BufferGeometry();
  wg.setAttribute('position', new THREE.Float32BufferAttribute(wirePts, 3));
  const wires = new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x2a2c2e }));
  wires.renderOrder = 7; wires.frustumCulled = false; scene.add(wires);
}

// ---------- labels ----------
function makeLabels() {
  const box = $('#labels');
  const add = (name, cls, x, y, maxd, big, dx, dy) => {
    const el = document.createElement('div'); el.className = 'lbl ' + cls; el.textContent = name; el.style.display = 'none';
    box.appendChild(el); labels.push({ el, name, x, z: -y, maxd, cls, dx, dy, v: new THREE.Vector3() });
  };
  const ICONS = { station: '🚉', halt: '🚉', hospital: '🏥', pharmacy: '💊', mall: '🛍️', cinema: '🎬', marketplace: '🛒', school: '🏫', college: '🎓', park: '🌳', hotel: '🏨', guest_house: '🏨', hostel: '🏨', bank: '🏦', atm: '🏧', fuel: '⛽', police: '🚓', fire_station: '🚒', gym: '💪', cafe: '☕', temple: '🛕', church: '⛪', mosque: '🕌', place_of_worship: '🛕', worship: '🛕', theme_park: '🎡', historic: '🏛️', artwork: '🎨' };
  const ic = (k) => (ICONS[k] ? ICONS[k] + ' ' : '');
  for (const [n, k, x, y] of DATA.places) add(n, k === 'suburb' || k === 'village' ? 'place' : 'sub', x, y, k === 'suburb' || k === 'village' ? 14000 : 4200);
  for (const [n, k, x, y] of DATA.pois) {
    if (k === 'station' || k === 'halt') add(ic(k) + n, 'stn', x, y, 5200);
    else add(ic(k) + n, 'poi', x, y, k === 'hospital' ? 800 : 1100);
  }
  for (const [n, k, x, y] of (DATA.pois2 || [])) add(ic(k) + n, 'poi2', x, y, k === 'hospital' || k === 'mall' ? 700 : 420);
  // street names along the major roads, spaced like Google Maps
  const seen = new Set();
  for (const [n, k, f] of RNAMES) {
    if (seen.has(n)) continue;
    let best = null;
    for (const [n2, k2, f2] of RNAMES) if (n2 === n && (!best || f2.length > best.length)) best = f2;
    if (!best || best.length < 8) continue;
    seen.add(n);
    const p = makePath(best);
    if (p.len < 150) continue;
    const maxd = k <= 1 ? 5200 : k === 2 ? 3600 : 2400;
    for (let s = 275; s < p.len; s += 550) { const o = {}; sampleAt(p, s, o); add(n, 'road r' + k, o.x, o.y, maxd, 0, o.dx, o.dy); }
  }
}
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3();
// scale bar + camera altitude readout, like Google Earth's bottom bar
const _hud = { txt: '' };
function updateScaleHud() {
  const d = camera.position.distanceTo(controls.target);
  const mpp = (2 * d * Math.tan(((camera.fov * Math.PI) / 180) / 2)) / innerHeight;
  if (mpp <= 0) return;
  const target = 100 * mpp;
  const steps = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
  let best = steps[0];
  for (const s of steps) if (Math.abs(s - target) < Math.abs(best - target)) best = s;
  const px = Math.round(best / mpp);
  const label = best >= 1000 ? best / 1000 + ' km' : best + ' m';
  const alt = camera.position.y >= 1000 ? (camera.position.y / 1000).toFixed(1) + ' km' : Math.round(camera.position.y) + ' m';
  const txt = label + '|' + px + '|' + alt;
  if (txt !== _hud.txt) {
    _hud.txt = txt;
    $('#scalebar').style.width = px + 'px';
    $('#scalelabel').textContent = label;
    $('#altitude').textContent = 'Camera ' + alt;
  }
  if (DATA) {
    const [lat, lon] = geoToLatLon(controls.target.x, -controls.target.z);
    const ct = lat.toFixed(5) + ', ' + lon.toFixed(5);
    if (ct !== _hud.ct) { _hud.ct = ct; $('#coords').textContent = ct; }
  }
}
function updateLabels() {
  const w = innerWidth, h = innerHeight;
  const placed = [];
  for (const l of labels) {
    _v.set(l.x, 12, l.z);
    const d = _v.distanceTo(camera.position);
    if (d > l.maxd || d < 20) { if (l.shown) { l.el.style.display = 'none'; l.shown = false; } continue; }
    _v.project(camera);
    if (_v.z > 1 || _v.x < -1.05 || _v.x > 1.05 || _v.y < -1.05 || _v.y > 1.05) { if (l.shown) { l.el.style.display = 'none'; l.shown = false; } continue; }
    const px = ((_v.x + 1) * 0.5 * w) | 0, py = ((1 - _v.y) * 0.5 * h) | 0;
    const hw = l.name.length * 3.1 + 6, hh = 8;
    let clash = false;
    for (const q of placed) { if (Math.abs(q[0] - px) < q[2] + hw && Math.abs(q[1] - py) < q[3] + hh) { clash = true; break; } }
    if (clash) { if (l.shown) { l.el.style.display = 'none'; l.shown = false; } continue; }
    placed.push([px, py, hw, hh]);
    if (!l.shown) { l.el.style.display = 'block'; l.shown = true; }
    let rot = '';
    if (l.dx !== undefined) {
      _v2.set(l.x + l.dx * 40, 12, l.z - l.dy * 40).project(camera);
      let deg = Math.atan2(-((_v2.y - _v.y) * 0.5 * h), (_v2.x - _v.x) * 0.5 * w) * 180 / Math.PI;
      if (deg > 90) deg -= 180; else if (deg < -90) deg += 180;
      rot = ` translate(-50%,-50%) rotate(${deg.toFixed(1)}deg)`;
    }
    l.el.style.transform = `translate(${px}px,${py}px)` + (rot || ' translate(-50%,-100%)');
    l.el.style.opacity = String(Math.min(1, (l.maxd - d) / (l.maxd * 0.3)));
  }
  for (const t of tags) if (t.el) {
    _v.set(t.x, t.h + 14, -t.y); const d = _v.distanceTo(camera.position);
    _v.project(camera);
    const ok = _v.z < 1 && Math.abs(_v.x) < 1.05 && Math.abs(_v.y) < 1.05 && d < 9000;
    t.el.style.display = ok ? 'block' : 'none';
    if (ok) t.el.style.transform = `translate(${((_v.x + 1) * 0.5 * w) | 0}px,${((1 - _v.y) * 0.5 * h) | 0}px) translate(-50%,-100%)`;
  }
}

// ---------- tags (saved in this browser) ----------
const TAGKEY = 'citypulse.tags.v1';
function loadTags() {
  try { tags = JSON.parse(localStorage.getItem(TAGKEY) || '[]'); } catch (e) { tags = []; }
  tags.forEach(renderTag); refreshTagList();
}
function saveTags() { try { localStorage.setItem(TAGKEY, JSON.stringify(tags.map(({ id, name, x, y, h }) => ({ id, name, x, y, h })))); } catch (e) { /* storage may be blocked */ } buildSearchIndex(); }
const pinGeo = new THREE.ConeGeometry(2.2, 9, 12).rotateX(Math.PI);
function renderTag(t) {
  const g = new THREE.Group();
  const cone = new THREE.Mesh(pinGeo, new THREE.MeshBasicMaterial({ color: 0xff4d6d, fog: false })); cone.position.y = 4.5;
  const ball = new THREE.Mesh(new THREE.SphereGeometry(3, 14, 10), new THREE.MeshBasicMaterial({ color: 0xff4d6d, fog: false })); ball.position.y = 11;
  g.add(cone, ball); g.position.set(t.x, t.h, -t.y); g.renderOrder = 9; tagMeshes.add(g); t.mesh = g;
  const el = document.createElement('div'); el.className = 'lbl tag'; el.textContent = t.name; $('#labels').appendChild(el); t.el = el;
}
function addTag(name, x, y, h) {
  const t = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name, x, y, h };
  tags.push(t); renderTag(t); saveTags(); refreshTagList();
}
function removeTag(id) {
  const i = tags.findIndex((t) => t.id === id); if (i < 0) return;
  const t = tags[i]; tagMeshes.remove(t.mesh); t.el && t.el.remove(); tags.splice(i, 1); saveTags(); refreshTagList();
}
function refreshTagList() {
  const ul = $('#taglist'); ul.innerHTML = '';
  if (!tags.length) { ul.innerHTML = '<li class="muted">No tags yet. Click or tap the map to add one.</li>'; return; }
  for (const t of tags) {
    const li = document.createElement('li');
    const b = document.createElement('button'); b.className = 'lnk'; b.textContent = t.name; b.onclick = () => flyTo(t.x, t.y, 260);
    const d = document.createElement('button'); d.className = 'x'; d.textContent = '×'; d.title = 'Delete tag'; d.onclick = () => removeTag(t.id);
    li.append(b, d); ul.appendChild(li);
  }
}
const raycaster = new THREE.Raycaster();
function pickPoint(clientX, clientY) {
  const nd = new THREE.Vector2((clientX / innerWidth) * 2 - 1, -(clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(nd, camera);
  raycaster.far = 15000;
  const hit = raycaster.intersectObjects(buildingMeshes, false)[0];
  if (hit) return { x: hit.point.x, y: -hit.point.z, h: hit.point.y };
  const dirn = raycaster.ray.direction;
  if (dirn.y >= -0.001) return null;
  const t = -raycaster.ray.origin.y / dirn.y;
  const p = raycaster.ray.origin.clone().addScaledVector(dirn, t);
  return { x: p.x, y: -p.z, h: 0 };
}
let down = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  down = { x: e.clientX, y: e.clientY, t: performance.now() };
  if (mode === 'drone') setMode('explore');
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!down || mode === 'fly') { down = null; return; }
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dt = performance.now() - down.t;
  down = null;
  if (moved > 6 || dt > 500) return;
  if (measureMode) { const p = pickPoint(e.clientX, e.clientY); if (p) addMeasurePoint(p); return; }
  if (!tagMode) { const q = pickPoint(e.clientX, e.clientY); if (q) showBuildingCard(q.x, q.y); return; }
  const p = pickPoint(e.clientX, e.clientY);
  if (!p) return;
  openTagBox(e.clientX, e.clientY, p);
});
let tagMode = false;
let measureMode = false;
const measurePoints = [];
const measureMarkers = [];
let measureLine = null;
function clearMeasurement() {
  measurePoints.length = 0;
  for (const marker of measureMarkers) scene.remove(marker);
  measureMarkers.length = 0;
  if (measureLine) { scene.remove(measureLine); measureLine.geometry.dispose(); measureLine.material.dispose(); measureLine = null; }
}
function addMeasurePoint(p) {
  const point = new THREE.Vector3(p.x, Math.max(p.h + 2, 2), -p.y);
  measurePoints.push(point);
  const marker = new THREE.Mesh(
    new THREE.SphereGeometry(4.5, 12, 8),
    new THREE.MeshBasicMaterial({ color: 0xf2b66d, depthTest: false })
  );
  marker.position.copy(point); marker.renderOrder = 20; scene.add(marker); measureMarkers.push(marker);
  if (measurePoints.length === 1) {
    const [lat, lon] = geoToLatLon(p.x, p.y);
    $('#cardname').textContent = 'Distance measurement';
    $('#cardkind').textContent = 'Point 1 selected';
    $('#cardmeta').textContent = lat.toFixed(6) + ', ' + lon.toFixed(6) + '\nSelect a second point';
    $('#card').hidden = false;
  } else if (measurePoints.length === 2) {
    const geometry = new THREE.BufferGeometry().setFromPoints(measurePoints);
    measureLine = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0xf2b66d, depthTest: false }));
    measureLine.renderOrder = 20; scene.add(measureLine);
    const metres = measurePoints[0].distanceTo(measurePoints[1]);
    const label = metres >= 1000 ? (metres / 1000).toFixed(3) + ' km' : metres.toFixed(1) + ' m';
    $('#cardname').textContent = label;
    $('#cardkind').textContent = 'Straight-line distance';
    const a = geoToLatLon(measurePoints[0].x, -measurePoints[0].z);
    const b = geoToLatLon(measurePoints[1].x, -measurePoints[1].z);
    $('#cardmeta').textContent = 'Point 1: ' + a[0].toFixed(6) + ', ' + a[1].toFixed(6) +
      '\nPoint 2: ' + b[0].toFixed(6) + ', ' + b[1].toFixed(6);
  } else {
    clearMeasurement();
    addMeasurePoint(p);
  }
}
function toggleMeasure(on) {
  measureMode = typeof on === 'boolean' ? on : !measureMode;
  $('#measurebtn').classList.toggle('on', measureMode);
  if (!measureMode) clearMeasurement();
  if (measureMode) {
    if (tagMode) { tagMode = false; $('#tagbtn').classList.remove('on'); }
    clearMeasurement();
    $('#card').hidden = true;
    toast('Measure: tap point 1, then point 2. Press M or tap Measure to finish.');
  }
  window.__cp && (window.__cp.measureMode = measureMode);
}
function openTagBox(cx, cy, p) {
  const box = $('#tagbox'); box.hidden = false;
  box.style.left = Math.min(innerWidth - 250, Math.max(8, cx - 120)) + 'px'; box.style.top = Math.min(innerHeight - 120, cy + 12) + 'px';
  const inp = $('#tagname'); inp.value = ''; inp.focus();
  box.dataset.p = JSON.stringify(p);
}
$('#tagsave').onclick = () => {
  const name = $('#tagname').value.trim(); const p = JSON.parse($('#tagbox').dataset.p || 'null');
  if (name && p) addTag(name.slice(0, 40), p.x, p.y, p.h);
  $('#tagbox').hidden = true;
};
$('#tagcancel').onclick = () => { $('#tagbox').hidden = true; };
$('#tagname').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#tagsave').click(); if (e.key === 'Escape') $('#tagcancel').click(); e.stopPropagation(); });
$('#tagexport').onclick = () => {
  const blob = new Blob([JSON.stringify(tags.map(({ id, name, x, y, h }) => ({ id, name, x, y, h })), null, 1)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'city-pulse-tags.json'; a.click();
};
$('#tagimport').onchange = async (e) => {
  try {
    const arr = JSON.parse(await e.target.files[0].text());
    for (const t of arr) if (t && typeof t.name === 'string' && Number.isFinite(t.x) && Number.isFinite(t.y)) addTag(String(t.name).slice(0, 40), t.x, t.y, Number(t.h) || 0);
  } catch (err) { alert('Could not read that file.'); }
  e.target.value = '';
};

// layer switcher: satellite ground vs clean map style (like Google Maps layers)
let layerRefs = null, satOn = true, terOn = false, layerMode = 0;
$('#layerbtn').onclick = () => {
  if (!layerRefs) return;
  layerMode = (layerMode + 1) % 3; // 0 satellite, 1 map, 2 terrain
  satOn = layerMode === 0; terOn = layerMode === 2;
  const u = layerRefs.groundMat.userData.sat;
  u.uOn.value = satOn && u.uSat.value ? 1 : 0;
  u.uTer.value = terOn ? 1 : 0;
  layerRefs.satFade.forEach((mm, ix) => { mm.material.transparent = true; mm.material.opacity = satOn ? (ix >= 1 ? 0 : 0.10) : 1; mm.visible = !(satOn && ix >= 1); mm.material.needsUpdate = true; });
  $('#layerbtn').textContent = ['Map', 'Terrain', 'Satellite'][layerMode];
  toast(['Satellite ground', 'Clean map style', 'Terrain elevation tint'][layerMode]);
};
window.__layer = () => $('#layerbtn').click();
// ---------- search ----------
let index = [];
function buildSearchIndex() {
  index = [];
  if (DATA) {
    for (const [n, k, x, y] of DATA.places) index.push({ n, k: k === 'suburb' || k === 'village' ? 'Area' : 'Neighbourhood', x, y, d: 700 });
    for (const [n, k, x, y] of DATA.pois) index.push({ n, k: k === 'station' || k === 'halt' ? 'Station' : k.replace('_', ' '), x, y, d: 260 });
    for (const [n, k, x, y] of (DATA.pois2 || [])) index.push({ n, k, x, y, d: 200 });
  }
  for (const t of tags) index.push({ n: t.name, k: 'Your tag', x: t.x, y: t.y, d: 260 });
}
const sIn = $('#search'), sOut = $('#results');
function runSearch() {
  const q = sIn.value.trim().toLowerCase(); sOut.innerHTML = '';
  if (!q) { sOut.hidden = true; return; }
  const res = index.filter((i) => i.n.toLowerCase().includes(q)).slice(0, 8);
  sOut.hidden = false;
  if (!res.length) { sOut.innerHTML = '<li class="muted">No match</li>'; return; }
  for (const r of res) {
    const li = document.createElement('li'); li.innerHTML = '';
    const b = document.createElement('button'); b.textContent = r.n; const s = document.createElement('span'); s.textContent = r.k;
    b.appendChild(s); b.onclick = () => { flyTo(r.x, r.y, r.d + 250); sOut.hidden = true; sIn.value = r.n; sIn.blur(); showCard(r); };
    li.appendChild(b); sOut.appendChild(li);
  }
}
// category chips (like Google Maps): list the nearest places of a kind
const CHIPS = { stations: ['Station'], hospitals: ['hospital'], pharmacies: ['pharmacy'], banks: ['bank'], schools: ['school', 'college'], hotels: ['hotel', 'guest_house', 'guest house', 'hostel'], food: ['cafe'], temples: ['temple', 'place of worship', 'worship', 'church', 'mosque'], parks: ['park'] };
function runChip(key) {
  const kinds = CHIPS[key]; sOut.innerHTML = ''; sOut.hidden = false;
  const c = controls.target;
  const res = index.filter((i) => kinds.includes(i.k)).map((i) => ({ ...i, dist: Math.hypot(i.x - c.x, i.y + c.z) })).sort((a, b) => a.dist - b.dist).slice(0, 8);
  if (!res.length) { sOut.innerHTML = '<li class="muted">Nothing nearby</li>'; return; }
  for (const r of res) {
    const li = document.createElement('li'); const b = document.createElement('button'); b.textContent = r.n;
    const sp = document.createElement('span'); sp.textContent = (r.dist >= 1000 ? (r.dist / 1000).toFixed(1) + ' km' : Math.round(r.dist) + ' m'); b.appendChild(sp);
    b.onclick = () => { flyTo(r.x, r.y, r.d + 250); sOut.hidden = true; sIn.value = r.n; sIn.blur(); showCard(r); };
    li.appendChild(b); sOut.appendChild(li);
  }
}
document.querySelectorAll('#chips [data-chip]').forEach((b) => (b.onclick = () => runChip(b.dataset.chip)));
// place info card

function showBuildingCard(x, y) {
  let hit = null;
  for (const b of (BUILDING_LIST || DATA.b)) {
    const f = b[2], n = f.length / 2; let inside = false, mnx = 1e9, mxx = -1e9, mny = 1e9, mxy = -1e9;
    for (let i = 0; i < n; i++) { const X = f[i * 2], Y = f[i * 2 + 1]; if (X < mnx) mnx = X; if (X > mxx) mxx = X; if (Y < mny) mny = Y; if (Y > mxy) mxy = Y; }
    if (x < mnx - 1 || x > mxx + 1 || y < mny - 1 || y > mxy + 1) continue;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = f[i * 2], yi = f[i * 2 + 1], xj = f[j * 2], yj = f[j * 2 + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    if (inside) { hit = b; break; }
  }
  const cd = $('#card');
  if (!hit) { cd.hidden = true; return; }
  const f = hit[2], n = f.length / 2; let a = 0;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; a += f[i * 2] * f[j * 2 + 1] - f[j * 2] * f[i * 2 + 1]; }
  const [lat, lon] = geoToLatLon(x, y);
  $('#cardname').textContent = 'Building';
  $('#cardkind').style.textTransform = 'none';
  $('#cardkind').innerHTML = (hit[1] === 1 ? 'Height ' + hit[0].toFixed(1) + ' m (dataset value)' : 'Height ~' + hit[0].toFixed(1) + ' m (estimated, not measured)') +
    '<br>Footprint ~' + Math.round(Math.abs(a) / 2) + ' m\u00b2';
  $('#cardmeta').textContent = lat.toFixed(6) + ', ' + lon.toFixed(6) +
    '\nSource: OSM / Google Open Buildings / Microsoft via Overture.\nVerification: source coverage only; height may be estimated.';
  cd.hidden = false;
}
function showCard(r) {
  const cd = $('#card');
  const [lat, lon] = geoToLatLon(r.x, r.y);
  $('#cardname').textContent = r.n;
  $('#cardkind').style.textTransform = '';
  $('#cardkind').textContent = r.k + ' \u00b7 Bhayander';
  $('#cardmeta').textContent = lat.toFixed(6) + ', ' + lon.toFixed(6) +
    (r.k === 'Your tag' ? '\nSaved locally in this browser.' : '\nSource: OpenStreetMap. Location/verification status: source coverage, not independently surveyed.');
  cd.hidden = false;
}
window.__bcard = showBuildingCard;
$('#cardclose').onclick = () => { $('#card').hidden = true; if (measureMode) toggleMeasure(false); };
sIn.addEventListener('input', runSearch);
sIn.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { const b = sOut.querySelector('button'); if (b) b.click(); } });

// ---------- camera modes ----------
let tween = null;
function flyTo(x, y, dist) {
  if (mode !== 'explore') setMode('explore');
  const to = new THREE.Vector3(x, 0, -y);
  const dir = camera.position.clone().sub(controls.target); dir.y = 0; if (dir.lengthSq() < 1) dir.set(0.4, 0, 1); dir.normalize();
  const toPos = to.clone().addScaledVector(dir, dist * 0.8); toPos.y = dist * 0.5;
  tween = { t: 0, dur: 1.8, fromT: controls.target.clone(), toT: to, fromP: camera.position.clone(), toP: toPos };
}
// smooth camera re-poses (north reset, top-down, home) like Google Earth's view controls
function tweenTo(toT, toP, dur) {
  tween = { t: 0, dur: dur || 1.0, fromT: controls.target.clone(), toT: toT.clone(), fromP: camera.position.clone(), toP: toP.clone() };
}
function resetNorth() {
  const off = camera.position.clone().sub(controls.target);
  const sph = new THREE.Spherical().setFromVector3(off);
  sph.theta = Math.round(sph.theta / (Math.PI * 2)) * Math.PI * 2;
  tweenTo(controls.target, controls.target.clone().add(new THREE.Vector3().setFromSpherical(sph)), 0.9);
}
function topDown() {
  const off = camera.position.clone().sub(controls.target);
  const sph = new THREE.Spherical().setFromVector3(off);
  sph.phi = 0.05;
  tweenTo(controls.target, controls.target.clone().add(new THREE.Vector3().setFromSpherical(sph)), 0.9);
}
function resetView() {
  tweenTo(new THREE.Vector3(-200, 0, -1100), new THREE.Vector3(-1600, 1100, -3400), 1.6);
}
// zoom +/− buttons, like Google Earth's
function zoomStep(f) {
  const off = camera.position.clone().sub(controls.target);
  off.setLength(Math.max(controls.minDistance, Math.min(controls.maxDistance, off.length() * f)));
  tweenTo(controls.target, controls.target.clone().add(off), 0.45);
}
$('#zin').onclick = () => zoomStep(0.55);
$('#zout').onclick = () => zoomStep(1.8);
$('#compass').onclick = () => resetNorth();
const _cv = new THREE.Vector3(), _cn = new THREE.Vector3(), _cEl = $('#compass');
function updateCompass() {
  _cv.copy(controls.target).project(camera);
  _cn.set(controls.target.x, controls.target.y, controls.target.z - 100).project(camera);
  const deg = Math.atan2(_cn.x - _cv.x, _cn.y - _cv.y) * 180 / Math.PI;
  _cEl.style.transform = `rotate(${deg.toFixed(1)}deg)`;
}
// double-click zooms toward the clicked spot, like Google Earth
renderer.domElement.addEventListener('dblclick', (e) => {
  if (mode !== 'explore') return;
  const rect = renderer.domElement.getBoundingClientRect();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
  if (ray.ray.direction.y >= -0.02) return;
  const t = -ray.ray.origin.y / ray.ray.direction.y;
  const pt = ray.ray.origin.clone().addScaledVector(ray.ray.direction, t);
  const toT = controls.target.clone().lerp(pt, 0.7);
  const toP = pt.clone().add(camera.position.clone().sub(pt).multiplyScalar(0.45));
  toP.y = Math.max(toP.y, 20);
  tweenTo(toT, toP, 1.1);
});
function groundPointAhead() {
  const d = new THREE.Vector3(); camera.getWorldDirection(d);
  if (d.y < -0.05) { const t = -camera.position.y / d.y; return camera.position.clone().addScaledVector(d, Math.min(t, 6000)).setY(0); }
  return camera.position.clone().addScaledVector(d, 500).setY(0);
}
// drone tour
let droneCurve = null, droneU = 0, droneLook = new THREE.Vector3();
function buildDrone() {
  const names = ['Bhayandar', 'Jesal Park', 'Bhayander West', 'Murdha', 'Subhash Chandra Bose Ground', 'Mira Road', 'Gaondevi', 'Anand Nagar', 'Ketkipada', 'Kashimira', 'Mira', 'Bhayander East'];
  const all = [...DATA.places, ...DATA.pois];
  const pts = [];
  names.forEach((n, i) => { const f = all.find((p) => p[0] === n); if (f) pts.push(new THREE.Vector3(f[2], 170 + (i % 3) * 55, -f[3])); });
  droneCurve = new THREE.CatmullRomCurve3(pts.length > 3 ? pts : [new THREE.Vector3(-300, 200, -1600), new THREE.Vector3(800, 220, 400), new THREE.Vector3(-800, 200, 600)], true, 'centripetal');
  droneLen = droneCurve.getLength();
}
let droneLen = 1;
function setMode(m) {
  if (m === mode) return;
  const prev = mode; mode = m;
  if (measureMode) toggleMeasure(false);
  if (prev === 'drone' || prev === 'fly') { controls.target.copy(groundPointAhead()); }
  controls.enabled = m === 'explore'; document.body.dataset.mode = m;
  if (m === 'drone') { if (!droneCurve) buildDrone(); let best = 0, bd = 1e12; for (let u = 0; u < 1; u += 0.01) { const d = droneCurve.getPointAt(u).distanceTo(camera.position); if (d < bd) { bd = d; best = u; } } droneU = best; droneLook.copy(droneCurve.getPointAt((best + 0.01) % 1)); }
  if (m === 'fly') { const e = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ'); fly.yaw = e.y; fly.pitch = e.x; }
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  if (m !== 'explore' && tagMode) { tagMode = false; tagBtn.classList.remove('on'); }
  $('#hint').textContent = { explore: 'Drag to move the map. Scroll or pinch to zoom, right-drag or twist to tilt and rotate. Double-click zooms in. Press ? for shortcuts.', drone: 'Drone tour. Touch the screen to take control.', fly: 'Fly: drag to look, W A S D to move, Q E up or down, Shift is fast. On touch use the arrows.' }[m];
}
const fly = { yaw: 0, pitch: 0, keys: {}, speed: 120, drag: false, lx: 0, ly: 0, fwd: 0 };
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
  fly.keys[e.key.toLowerCase()] = true;
  if (e.key === 'h' || e.key === 'H') { document.body.classList.toggle('nohud'); return; }
  if (e.key === '/') { e.preventDefault(); sIn.focus(); return; }
  if (e.key === 'm' || e.key === 'M') { toggleMeasure(); return; }
  if (e.key === '?') { const hp = $('#help'); hp.hidden = !hp.hidden; return; }
  if (e.key === 'Escape') { $('#help').hidden = true; return; }
  if (mode === 'drone' && e.key === ' ') { setMode('explore'); return; }
  if (mode !== 'explore') return;
  const off = camera.position.clone().sub(controls.target);
  const dir = controls.target.clone().sub(camera.position); dir.y = 0;
  if (dir.lengthSq() < 1) dir.set(0, 0, -1); dir.normalize();
  const right = new THREE.Vector3(-dir.z, 0, dir.x);
  const panStep = Math.max(8, off.length() * 0.14);
  const pan = (fx, rx) => {
    const m = dir.clone().multiplyScalar(fx).addScaledVector(right, rx);
    controls.target.add(m); camera.position.add(m);
  };
  const rot = (a) => { off.applyAxisAngle(new THREE.Vector3(0, 1, 0), a); camera.position.copy(controls.target).add(off); };
  const tilt = (dp) => {
    const sph = new THREE.Spherical().setFromVector3(off);
    sph.phi = Math.max(0.05, Math.min(controls.maxPolarAngle, sph.phi + dp));
    camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(sph));
  };
  const dolly = (f) => {
    off.multiplyScalar(f);
    off.setLength(Math.max(controls.minDistance, Math.min(controls.maxDistance, off.length())));
    camera.position.copy(controls.target).add(off);
  };
  tween = null;
  switch (e.key) {
    case 'ArrowUp': if (e.shiftKey) tilt(-0.12); else pan(panStep, 0); e.preventDefault(); break;
    case 'ArrowDown': if (e.shiftKey) tilt(0.12); else pan(-panStep, 0); e.preventDefault(); break;
    case 'ArrowLeft': if (e.shiftKey) rot(0.15); else pan(0, -panStep); e.preventDefault(); break;
    case 'ArrowRight': if (e.shiftKey) rot(-0.15); else pan(0, panStep); e.preventDefault(); break;
    case 'PageUp': dolly(0.85); e.preventDefault(); break;
    case 'PageDown': dolly(1.18); e.preventDefault(); break;
    case 'n': case 'N': resetNorth(); break;
    case 'u': case 'U': topDown(); break;
    case 'r': case 'R': resetView(); break;
  }
});
addEventListener('keyup', (e) => { fly.keys[e.key.toLowerCase()] = false; });
renderer.domElement.addEventListener('pointerdown', (e) => { if (mode === 'fly') { fly.drag = true; fly.lx = e.clientX; fly.ly = e.clientY; renderer.domElement.setPointerCapture(e.pointerId); } });
renderer.domElement.addEventListener('pointermove', (e) => { if (mode === 'fly' && fly.drag) { fly.yaw -= (e.clientX - fly.lx) * 0.004; fly.pitch = Math.max(-1.4, Math.min(1.4, fly.pitch - (e.clientY - fly.ly) * 0.004)); fly.lx = e.clientX; fly.ly = e.clientY; } });
renderer.domElement.addEventListener('pointerup', () => { fly.drag = false; });
renderer.domElement.addEventListener('wheel', (e) => { if (mode === 'fly') fly.speed = Math.max(20, Math.min(900, fly.speed * (e.deltaY < 0 ? 1.15 : 0.87))); }, { passive: true });
for (const [id, v] of [['fwdbtn', 1], ['backbtn', -1]]) {
  const b = $('#' + id);
  b.addEventListener('pointerdown', (e) => { fly.fwd = v; e.preventDefault(); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => { fly.fwd = 0; });
}
for (const [id, v] of [['upbtn', 1], ['dnbtn', -1]]) {
  const b = $('#' + id);
  b.addEventListener('pointerdown', (e) => { fly.vy = v; e.preventDefault(); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => { fly.vy = 0; });
}
$('#streetbtn').onclick = () => {
  const p = camera.position.clone(); setMode('fly'); camera.position.set(p.x, 2, p.z); fly.speed = 14; fly.pitch = 0;
  toast('Street level. Drag to look, arrows to walk, speed buttons change pace.');
};
function updateCamera(dt) {
  if (tween) {
    tween.t += dt / tween.dur; const k = Math.min(1, tween.t), e = k * k * (3 - 2 * k);
    controls.target.lerpVectors(tween.fromT, tween.toT, e); camera.position.lerpVectors(tween.fromP, tween.toP, e);
    if (k >= 1) tween = null;
  }
  updateCompass();
  if (!window.__skyMesh) window.__skyMesh = scene.children.find((o) => o.material && o.material.uniforms && o.material.uniforms.uHor) || null;
  if (window.__skyMesh && waterMat) waterMat.userData.uSky.value.copy(window.__skyMesh.material.uniforms.uHor.value);
  if (layerRefs && layerRefs.groundMat && layerRefs.groundMat.userData.sat.uCam) layerRefs.groundMat.userData.sat.uCam.value.copy(camera.position);
  if (mode === 'explore') {
    controls.update();
    // There is no street-scale detail under about 200 m yet, so pinching in used to destroy the illusion in
    // one gesture. Ease the camera to a stop at 95 m instead of jolting it: the limit is honest and soft.
    const MINY = 95;
    if (camera.position.y < MINY) camera.position.y += (MINY - camera.position.y) * Math.min(1, dt * 9);
  }
  else if (mode === 'drone') {
    droneU = (droneU + (62 * dt) / droneLen) % 1;
    const p = droneCurve.getPointAt(droneU), la = droneCurve.getPointAt((droneU + 0.012) % 1); la.y = Math.max(0, la.y - 90);
    camera.position.lerp(p, Math.min(1, dt * 4));
    droneLook.lerp(la, Math.min(1, dt * 2.5));
    camera.lookAt(droneLook);
  } else if (mode === 'fly') {
    const k = fly.keys, sp = fly.speed * (k.shift ? 3 : 1) * dt;
    const yawRate = dt > 0 ? (fly.yaw - (fly.prevYaw == null ? fly.yaw : fly.prevYaw)) / dt : 0;
    fly.prevYaw = fly.yaw;
    const targetRoll = Math.max(-0.4, Math.min(0.4, -yawRate * 0.3));
    fly.roll = (fly.roll || 0) + (targetRoll - (fly.roll || 0)) * Math.min(1, dt * 4);
    const f = new THREE.Vector3(); camera.getWorldDirection(f);
    const r = new THREE.Vector3().crossVectors(f, new THREE.Vector3(0, 1, 0)).normalize();
    const strafe = (k.d || k.arrowright ? 1 : 0) - (k.a || k.arrowleft ? 1 : 0);
    fly.rollStrafe = (fly.rollStrafe || 0) + (-strafe * 0.06 - (fly.rollStrafe || 0)) * Math.min(1, dt * 5);
    camera.quaternion.setFromEuler(new THREE.Euler(fly.pitch, fly.yaw, fly.roll + fly.rollStrafe, 'YXZ'));
    const fw = (k.w || k.arrowup ? 1 : 0) - (k.s || k.arrowdown ? 1 : 0) + fly.fwd;
    camera.position.addScaledVector(f, fw * sp).addScaledVector(r, strafe * sp);
    camera.position.y += ((k.e ? 1 : 0) - (k.q ? 1 : 0) + (fly.vy || 0)) * sp; if (camera.position.y < 3) camera.position.y = 3;
  }
}

// ---------- UI ----------
document.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
const tagBtn = $('#tagbtn');
tagBtn.onclick = () => {
  if (measureMode) toggleMeasure(false);
  tagMode = !tagMode;
  tagBtn.classList.toggle('on', tagMode);
  toast(tagMode ? 'Tag mode on. Tap the map to drop a pin.' : 'Tag mode off');
};
$('#measurebtn').onclick = () => toggleMeasure();
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => el.classList.remove('show'), 3200); }
let meMarker = null;
$('#locbtn').onclick = () => {
  if (!navigator.geolocation) { toast('Location is not available on this device'); return; }
  toast('Finding you');
  navigator.geolocation.getCurrentPosition((p) => {
    const [x, y] = geoToXY(p.coords.latitude, p.coords.longitude);
    const [x0, y0, x1, y1] = DATA.win;
    if (x < x0 || x > x1 || y < y0 || y > y1) { toast('You are outside the Bhayander map'); return; }
    if (!meMarker) { meMarker = new THREE.Mesh(new THREE.SphereGeometry(6, 16, 12), new THREE.MeshBasicMaterial({ color: 0x2f8cff, fog: false })); meMarker.renderOrder = 9; scene.add(meMarker); }
    meMarker.position.set(x, 8, -y); flyTo(x, y, 380); toast('You are here');
  }, () => toast('Could not get your location. Check permission.'), { enableHighAccuracy: true, timeout: 10000 });
};
document.querySelectorAll('[data-weather]').forEach((b) => (b.onclick = () => { env.st.weather = b.dataset.weather; document.querySelectorAll('[data-weather]').forEach((x) => x.classList.toggle('on', x === b)); }));
const tSlider = $('#time'), tLabel = $('#timelabel'), auto = $('#auto');
tSlider.oninput = () => { env.st.t = parseFloat(tSlider.value); };
const fmt = (t) => { const h = Math.floor(t) % 24, m = Math.floor((t % 1) * 60); return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0'); };
const qSel = $('#quality');
function applyQuality(q) {
  quality = q; const Q = QUAL[q]; renderer.setPixelRatio(Q.pr); renderer.setSize(innerWidth, innerHeight);
  if (cars) cars.count = Q.cars; if (livingCity) livingCity.setQuality(q); qSel.value = q;
  if (treeMesh) treeMesh.count = Math.min(Q.trees, treeMesh.userData.total);
  env.st.shadows = Q.shadows; env.st.shadowSize = Q.shadowSize;
  buildComposer(q !== 'low'); if (composer) composer.setSize(innerWidth, innerHeight);
}
qSel.onchange = () => { autoQ = false; applyQuality(qSel.value); };
let autoQ = true;
$('#dockmenu').onclick = () => { $('#panel').classList.toggle('open'); document.body.classList.toggle('nopanel'); };
$('#nohud').onclick = () => document.body.classList.toggle('nohud');
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); if (composer) composer.setSize(innerWidth, innerHeight); });
document.querySelectorAll('[data-weather]').forEach((x) => x.classList.toggle('on', x.dataset.weather === env.st.weather));

// ---------- main loop ----------
const clock = new THREE.Clock(); let T = 0, frame = 0, fpsAcc = 0, fpsN = 0, fps = 60, lastQ = 0;
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, clock.getDelta()); T += dt; frame++;
  if (auto.checked) { env.st.t = (env.st.t + dt * 0.12) % 24; tSlider.value = env.st.t; }
  updateCamera(dt);
  env.st.focus = mode === 'explore' ? controls.target : camera.position;
  const e = env.update(dt, T);
  if (waterMat) waterMat.userData.uTime.value = T;
  tLabel.textContent = fmt(env.st.t);
  const Q = QUAL[quality], cp = camera.position;
  for (const l of layers.buildings) { const d = Math.hypot(l.cx - cp.x, l.cz - cp.z); l.m.visible = d < Q.cull + 500; }
  for (const l of layers.roads) { const d = Math.hypot(l.cx - cp.x, l.cz - cp.z); l.m.visible = d < Q.cull + 500; }
  if (window.__roadMat) window.__roadMat.color.setScalar(1 - e.wet * 0.35);
  if (lightPts) { lightPts.material.opacity = Math.min(1, U.night.value * 1.1); lightPts.visible = U.night.value > 0.02; lightPts.geometry.setDrawRange(0, Math.min(Q.lights, lightPts.userData.total)); lightPts.material.size = 22; }
  if (livingCity) { livingCity.update(dt, T, env.st.t); if (frame % 45 === 0) livingCity.setHour(env.st.t); }
  updateStationCrowd();
  updateBoats(T);
  if (frame % 2 === 0) updateLabels();
  updateScaleHud();
  if (composer) {
    const Wn = WEATHER[env.st.weather];
    if (bloomPass) bloomPass.strength = 0.3 + 0.9 * U.night.value + 0.35 * Wn.grey;
    if (gradePass) gradePass.uniforms.uNight.value = U.night.value;
    composer.render();
  } else renderer.render(scene, camera);
  // adaptive quality (first 20 s and then occasionally)
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 3) {
    fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; $('#fps').textContent = Math.round(fps) + ' fps';
    if (autoQ && fps < 26 && T - lastQ > 4 && quality !== 'low') { applyQuality(quality === 'high' ? 'med' : 'low'); lastQ = T; }
  }
}

window.__THREE = THREE;
window.__cp = { toast, fly, setMode, flyTo, get DATA() { return DATA; }, env, camera, controls, renderer, scene, errors, get tween() { return tween && { t: tween.t, dur: tween.dur, toP: tween.toP.toArray(), toT: tween.toT.toArray() }; }, snapTo: (px, py, pz, tx, ty, tz) => { tween = null; camera.position.set(px, py, pz); controls.target.set(tx, ty, tz); controls.update(); }, get mode() { return mode; }, get tags() { return tags; }, setQuality: applyQuality, get fps() { return fps; }, addTag, stats: () => ({ calls: renderer.info.render.calls, tris: renderer.info.render.triangles, geoms: renderer.info.memory.geometries, buildingChunks: layers.buildings.length, living: livingCity ? livingCity.stats() : null }), tagMode: (v) => { tagMode = v; } };

load().then(() => {
  $('#loading').classList.add('done');
  applyQuality(quality);
  // open straight into Bhayandar: no planet view, no overview sweep
  const s = DATA.pois.find((p) => p[0] === 'Bhayandar');
  tSlider.value = env.st.t;
  const m = hash.get('mode') || 'explore';
  if (m === 'drone') { setMode('drone'); } else if (m === 'fly') { camera.position.set(-300, 220, -2300); camera.lookAt(-242, 0, -1500); setMode('fly'); } else { setMode('explore'); if (s) { camera.position.set(s[2] + 105, 235, -s[3] + 245); controls.target.set(s[2], 6, -s[3]); controls.update(); } }
  document.body.dataset.ready = '1';
}).catch((e) => { errors.push('load:' + e.message); $('#loadmsg').textContent = 'Could not load the map: ' + e.message; });
loop();
