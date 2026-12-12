// Whole-planet view: free imagery only (EOxCloudless Sentinel-2 2016, CC BY 4.0), stitched in the browser.
import * as THREE from './three.module.js';
import { origin as geoOrigin } from './geo.js?v=5.0';

// Bhayander's coordinates come from geo.js (set from city.json's origin). The
// constant below is only a defensive fallback for a globe opened before data
// loads, which cannot happen in the normal boot path.
const TARGET_FALLBACK = { lat: 19.295, lon: 72.855 };
function target() {
  const o = geoOrigin();
  return o ? { lat: o[0], lon: o[1] } : TARGET_FALLBACK;
}
const D2R = Math.PI / 180;
let G = null; // lazily created state

function dirOf(lat, lon) { return new THREE.Vector3(Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)); }

function build() {
  const cv = document.createElement('canvas'); cv.id = 'globecv';
  cv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:30;background:#02040a;touch-action:none;opacity:0;transition:opacity 1.1s ease;display:none';
  document.body.appendChild(cv);
  const ui = document.createElement('div');
  ui.id = 'globeui';
  ui.style.cssText = 'position:fixed;z-index:31;left:0;right:0;bottom:calc(28px + env(safe-area-inset-bottom));display:none;flex-direction:column;align-items:center;gap:8px;pointer-events:none;color:#fff;font-family:system-ui,sans-serif;text-align:center';
  ui.innerHTML = '<div id="globehint" style="font-size:13px;opacity:.85;text-shadow:0 1px 4px #000;padding:0 14px">Drag to spin. Scroll or pinch to zoom.</div><button id="globego" style="pointer-events:auto;background:#f7b24a;color:#111;border:0;border-radius:22px;padding:12px 22px;font-size:15px;font-weight:600;cursor:pointer">Enter Bhayander 3D</button><div style="font-size:11px;opacity:.6">Imagery: EOxCloudless (Sentinel-2, 2016) CC BY 4.0 &middot; contains modified Copernicus Sentinel data</div>';
  document.body.appendChild(ui);

  const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);

  // imagery: z3 Web Mercator tiles stitched to one canvas
  const Z = 3, N = 1 << Z, TS = 256;
  const tc = document.createElement('canvas'); tc.width = tc.height = N * TS;
  const tx = tc.getContext('2d'); tx.fillStyle = '#12306a'; tx.fillRect(0, 0, tc.width, tc.height);
  const tex = new THREE.CanvasTexture(tc); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  let loaded = 0, dirty = false;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = () => { tx.drawImage(im, x * TS, y * TS, TS, TS); loaded++; dirty = true; };
    im.src = `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${Z}/${y}/${x}.jpg`;
  }
  const earthMat = new THREE.ShaderMaterial({
    uniforms: { map: { value: tex }, sun: { value: new THREE.Vector3(0.5, 0.35, 0.8).normalize() } },
    vertexShader: 'varying vec3 vN; void main(){ vN = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader: `uniform sampler2D map; uniform vec3 sun; varying vec3 vN;
      void main(){
        vec3 n = normalize(vN);
        float lat = asin(clamp(n.y,-1.,1.)); float lon = atan(n.x, n.z);
        float la = clamp(lat, -1.4844, 1.4844);
        float v = 0.5 - log(tan(0.78539816 + la*0.5)) / 6.2831853;
        float u = lon/6.2831853 + 0.5;
        vec3 c = texture2D(map, vec2(u, 1.0 - v)).rgb;
        float pole = smoothstep(1.4844, 1.5200, abs(lat)); c = mix(c, vec3(0.88,0.92,0.96)*step(0.0,lat) + vec3(0.9,0.93,0.97)*step(lat,0.0), pole);
        float d = dot(n, sun); float lit = smoothstep(-0.25, 0.35, d);
        c *= 0.22 + 0.9*lit;
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const earth = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), earthMat); scene.add(earth);
  const atmo = new THREE.Mesh(new THREE.SphereGeometry(1.07, 64, 48), new THREE.ShaderMaterial({
    transparent: true, side: THREE.BackSide, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vN = normalize(normalMatrix*normal); vec4 mv = modelViewMatrix*vec4(position,1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }',
    fragmentShader: 'varying vec3 vN; varying vec3 vV; void main(){ float i = pow(0.62 - dot(vN, vV), 3.0); gl_FragColor = vec4(0.30,0.55,1.0,1.0)*i*0.9; }',
  }));
  scene.add(atmo);
  const rim = new THREE.Mesh(new THREE.SphereGeometry(1.0, 64, 48), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vN = normalize(normalMatrix*normal); vec4 mv = modelViewMatrix*vec4(position,1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }',
    fragmentShader: 'varying vec3 vN; varying vec3 vV; void main(){ float i = pow(1.0 - max(dot(vN, vV),0.0), 3.5); gl_FragColor = vec4(0.35,0.6,1.0,1.0)*i*0.7; }',
  }));
  scene.add(rim);
  // stars (random sky, decorative)
  const sp = [], sr = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  for (let i = 0; i < 1800; i++) { const u = sr() * 2 - 1, a = sr() * 6.2832, r = Math.sqrt(1 - u * u); sp.push(r * Math.cos(a) * 60, u * 60, r * Math.sin(a) * 60); }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  scene.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 0.12, sizeAttenuation: true, transparent: true, opacity: 0.8 })));
  // Bhayander marker
  const pin = new THREE.Mesh(new THREE.SphereGeometry(0.008, 12, 8), new THREE.MeshBasicMaterial({ color: 0xf7b24a }));
  pin.position.copy(dirOf(target().lat * D2R, target().lon * D2R)).multiplyScalar(1.004); scene.add(pin);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.012, 0.016, 32), new THREE.MeshBasicMaterial({ color: 0xf7b24a, transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
  ring.position.copy(pin.position); ring.lookAt(pin.position.clone().multiplyScalar(2)); scene.add(ring);

  const st = { lat: 12 * D2R, lon: 10 * D2R, dist: 4.6, open: false, anim: null, user: false, auto: false, onEnter: null, t0: 0 };
  const size = () => { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  addEventListener('resize', size); size();

  // input
  const pts = new Map(); let lastPinch = 0;
  cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); st.user = true; st.anim = null; });
  cv.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId); if (!p) return;
    if (pts.size === 1) {
      const k = (st.dist - 0.85) * 0.0021 * (innerHeight > 600 ? 1 : 1.3);
      st.lon -= (e.clientX - p.x) * k; st.lat = Math.max(-1.35, Math.min(1.35, st.lat + (e.clientY - p.y) * k));
    }
    p.x = e.clientX; p.y = e.clientY;
    if (pts.size === 2) {
      const [a, b] = [...pts.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (lastPinch) zoomBy(lastPinch / d); lastPinch = d;
    }
  });
  const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) lastPinch = 0; };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', (e) => { e.preventDefault(); st.user = true; st.anim = null; zoomBy(Math.exp(e.deltaY * 0.0012)); }, { passive: false });
  function zoomBy(f) {
    st.dist = Math.max(1.06, Math.min(8, 1 + (st.dist - 1) * f));
    if (st.dist <= 1.1 && st.open) enter();
  }
  addEventListener('keydown', (e) => { if (st.open && e.key === 'Escape') enter(); });
  ui.querySelector('#globego').onclick = () => enter();

  function enter() {
    if (!st.open || st.entering) return;
    st.entering = true; st.user = true;
    st.anim = { t: 0, dur: 2.6, from: { lat: st.lat, lon: st.lon, dist: st.dist }, to: { lat: target().lat * D2R, lon: target().lon * D2R, dist: 1.012 }, fade: false };
  }
  function frame(ts) {
    if (!st.open) return;
    requestAnimationFrame(frame);
    const dt = Math.min(0.25, (ts - (st.last || ts)) / 1000); st.last = ts;
    if (dirty && (loaded % 8 === 0 || loaded >= N * N)) { tex.needsUpdate = true; dirty = false; }
    if (st.auto && !st.user) {
      st.t0 += dt;
      const k = Math.min(1, st.t0 / 3.2), e = 1 - Math.pow(1 - k, 3);
      st.lat = (12 + (target().lat - 12) * e) * D2R; st.lon = (10 + (target().lon - 10) * e) * D2R; st.dist = 4.6 - 1.9 * e;
      if (st.t0 > 4.2 && !st.entering) enter();
    } else if (!st.user && !st.anim) { st.lon += dt * 0.03; }
    if (st.anim) {
      const a = st.anim; a.t += dt; const k = Math.min(1, a.t / a.dur), e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      st.lat = a.from.lat + (a.to.lat - a.from.lat) * e;
      let dl = a.to.lon - a.from.lon; while (dl > Math.PI) dl -= 2 * Math.PI; while (dl < -Math.PI) dl += 2 * Math.PI;
      st.lon = a.from.lon + dl * e; st.dist = a.from.dist + (a.to.dist - a.from.dist) * e;
      if (k > 0.72 && !a.fade) { a.fade = true; cv.style.opacity = '0'; ui.style.opacity = '0'; setTimeout(close, 1200); }
    }
    const d = dirOf(st.lat, st.lon);
    camera.position.copy(d).multiplyScalar(st.dist); camera.up.set(0, 1, 0); camera.lookAt(0, 0, 0);
    camera.near = Math.max(0.001, (st.dist - 1) * 0.4); camera.updateProjectionMatrix();
    const s = 1 + 0.25 * Math.sin(ts / 500); ring.scale.setScalar(s * (0.6 + (st.dist - 1) * 0.4));
    renderer.render(scene, camera);
  }
  function close() {
    st.open = false; st.entering = false; cv.style.display = 'none'; ui.style.display = 'none';
    if (st.onEnter) st.onEnter();
  }
  return { cv, ui, st, frame, close, N, getLoaded: () => loaded };
}

// opts: { auto: bool } auto = cinematic intro that flies into Bhayander by itself
export function openGlobe(opts = {}, onEnter) {
  try {
    if (!G) G = build();
    const { cv, ui, st } = G;
    if (st.open) return;
    st.open = true; st.entering = false; st.anim = null; st.user = false; st.auto = !!opts.auto; st.t0 = 0; st.last = 0; st.onEnter = onEnter || null;
    if (!opts.auto) { st.lat = target().lat * D2R; st.lon = target().lon * D2R; st.dist = 1.5; st.user = true; st.anim = { t: 0, dur: 2.2, from: { lat: st.lat, lon: st.lon, dist: 1.15 }, to: { lat: 18 * D2R, lon: 60 * D2R, dist: 3.4 }, fade: true }; }
    else { st.lat = 12 * D2R; st.lon = 10 * D2R; st.dist = 4.6; }
    cv.style.display = 'block'; ui.style.display = 'flex'; ui.style.opacity = '1';
    requestAnimationFrame(() => { cv.style.opacity = '1'; });
    requestAnimationFrame(G.frame);
  } catch (e) { console.warn('globe unavailable', e); if (onEnter) onEnter(); }
}
export function globeOpen() { return !!(G && G.st.open); }
