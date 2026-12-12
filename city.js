import * as THREE from './three.module.js';
import { origin as geoOrigin, scale as geoScale } from './geo.js?v=8.3';

export const CH = 500; // chunk size in metres
// these are the roof/type palettes; 2 and 3 were cold blue-greys, which is where the frame's blue cast came from
const TCOL = { 2: [0xcfc0a4, 0xd6c9ae, 0xc2b298], 3: [0xbfb29a, 0xc6b9a0, 0xb3a68e], 4: [0xf4efe6, 0xf2d9b6, 0xe9e3d3], 5: [0xf0e3a8, 0xe6d9a0, 0xd9e6b8] };
const PAL = [0xe0c9a0, 0xd8bf95, 0xe8d3b4, 0xdcae9a, 0xcfa88a, 0xd9b8a0, 0xc9a888, 0xbfae94, 0xe4d6bd, 0xcdb79c, 0xd7a48e, 0xb8a68e];
// west (older) streets lean warm cream/ochre/pink; east (newer) leans cool pastel
const PAL_W = [0xdcc49b, 0xd2b48c, 0xe0c3a4, 0xd9a894, 0xc9a37f, 0xd6b096, 0xbf9a76, 0xcdb08a, 0xdcae9a, 0xc4a58a];
const PAL_E = [0xd8c8a8, 0xc9b79a, 0xdcc9b0, 0xb9a892, 0xcfbfa4, 0xc0b39c, 0xd2bda0, 0xb0a48f];

// small deterministic PRNG so the city looks the same on every load
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const V2 = THREE.Vector2;

// Triangulate a ring (flat [x,y,...] in map metres). Returns {pts, tris} with tris as index triples.
function triangulate(flat) {
  const contour = [];
  for (let i = 0; i < flat.length; i += 2) contour.push(new V2(flat[i], flat[i + 1]));
  // drop duplicate closing point
  if (contour.length > 1 && contour[0].equals(contour[contour.length - 1])) contour.pop();
  let tris;
  try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch (e) { tris = []; }
  return { contour, tris };
}

// ---------- BUILDINGS (chunked, indexed, merged) ----------
export function buildBuildings(list, onProgress, baseY) {
  const chunks = new Map();
  const rand = rng(1234);
  for (let bi = 0; bi < list.length; bi++) {
    const [h0, known, flat, ty] = list[bi];
    const n = flat.length / 2;
    if (n < 3) continue;
    let cx = 0, cy = 0;
    for (let i = 0; i < flat.length; i += 2) { cx += flat[i]; cy += flat[i + 1]; }
    cx /= n; cy /= n;
    // per-building height variation: the source gives one height per footprint and a real roofline breaks
    // up, so each building gets a deterministic 0.82 to 1.28 multiplier. Generated, not surveyed.
    const hMul = 0.82 + ((Math.sin(cx * 0.073 + cy * 0.041) * 0.5 + 0.5) * 0.46);
    const h = h0 * hMul;
    // sit the footprint on the terrain instead of at y=0, so buildings on the hills are not buried
    const gy = baseY ? baseY(cx, cy) : 0;
    const key = Math.floor(cx / CH) + ',' + Math.floor(cy / CH);
    let c = chunks.get(key);
    if (!c) { c = { pos: [], nor: [], col: [], lit: [], idx: [], cx: (Math.floor(cx / CH) + 0.5) * CH, cy: (Math.floor(cy / CH) + 0.5) * CH }; chunks.set(key, c); }
    const pal = cx < -60 ? PAL_W : cx > 100 ? PAL_E : PAL;
    const base = new THREE.Color(pal[Math.floor(rand() * pal.length)]);
    // taller buildings drift toward concrete grey/blue
    const tall = Math.min(1, Math.max(0, (h - 15) / 40));
    base.lerp(new THREE.Color(0xb0a89a), tall * 0.45);
    if (ty === 2) base.set(TCOL[2][Math.floor(rand() * TCOL[2].length)]);
    else if (ty === 3) base.set(TCOL[3][Math.floor(rand() * TCOL[3].length)]);
    else if (ty === 4) base.set(TCOL[4][Math.floor(rand() * TCOL[4].length)]);
    else if (ty === 5) base.set(TCOL[5][Math.floor(rand() * TCOL[5].length)]);
    const shade = 0.88 + rand() * 0.18;
    const litv = rand() < 0.68 ? 0.5 + rand() * 0.5 : 0;
    const { contour, tris } = triangulate(flat);
    const m = contour.length;
    // walls
    for (let i = 0; i < m; i++) {
      const p = contour[i], q = contour[(i + 1) % m];
      const dx = q.x - p.x, dy = q.y - p.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.05) continue;
      const nx = dy / len, nz = dx / len;
      const v0 = c.pos.length / 3;
      c.pos.push(p.x, gy, -p.y, q.x, gy, -q.y, q.x, gy + h, -q.y, p.x, gy + h, -p.y);
      for (let k = 0; k < 4; k++) { c.nor.push(nx, 0, nz); c.col.push(base.r * shade, base.g * shade, base.b * shade); c.lit.push(litv); }
      c.idx.push(v0, v0 + 1, v0 + 3, v0 + 1, v0 + 2, v0 + 3);
    }
    // roof
    const r0 = c.pos.length / 3;
    let roof = base.clone().multiplyScalar(0.8 + rand() * 0.15);
    let ar = 0; for (let i = 0; i < m; i++) { const q = contour[(i + 1) % m]; ar += contour[i].x * q.y - q.x * contour[i].y; } ar = Math.abs(ar) / 2;
    const gable = h < 7 && ar < 110 && ar >= 25 && ty !== 4 && rand() < 0.45;
    if (h < 7 && ar < 110 && ty !== 4) {
      const rr = rand();
      // the low-rise roof palette: 16 percent of these were a saturated blue sheet, which is what put the
      // blue cast into every wide view. Terracotta, brown, weathered grey and khaki instead.
      roof = new THREE.Color(rr < 0.34 ? 0x9b4f38 : rr < 0.5 ? 0x8a6a4f : rr < 0.7 ? 0x9c8f7a : rr < 0.85 ? 0xb29a84 : 0x7a6f52).multiplyScalar(0.85 + rand() * 0.25);
    } else if (h >= 7) roof = new THREE.Color(0x9a948a).lerp(base, 0.55).multiplyScalar(0.8 + rand() * 0.3);
    if (gable) {
      // sloped tile roof: triangular prism over the footprint's oriented bounding box
      let bx = 1, by = 0, bl = 0;
      for (let i = 0; i < m; i++) {
        const p = contour[i], q = contour[(i + 1) % m];
        const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy);
        if (len > bl) { bl = len; bx = dx / len; by = dy / len; }
      }
      let amin = 1e9, amax = -1e9, pmin = 1e9, pmax = -1e9;
      for (const pt of contour) {
        const da = pt.x * bx + pt.y * by, dp = pt.x * -by + pt.y * bx;
        if (da < amin) amin = da; if (da > amax) amax = da;
        if (dp < pmin) pmin = dp; if (dp > pmax) pmax = dp;
      }
      const pmid = (pmin + pmax) / 2, rise = Math.min(2.0, (pmax - pmin) * 0.35 + 0.3);
      const pt2 = (a, pp) => [bx * a - by * pp, by * a + bx * pp];
      const E = [pt2(amin, pmin), pt2(amax, pmin), pt2(amax, pmax), pt2(amin, pmax)];
      const R1 = pt2(amin, pmid), R2 = pt2(amax, pmid);
      const w = (p2, hh) => [p2[0], hh + gy, -p2[1]];
      const rcol = new THREE.Color([0xa14a2e, 0x8f3f28, 0x7a6a58, 0x9b5f3c][Math.floor(rand() * 4)]).multiplyScalar(0.85 + rand() * 0.25);
      const rcx = (R1[0] + R2[0]) / 2, rcz = -(R1[1] + R2[1]) / 2;
      const face = (verts, flat) => {
        const A = verts[0], B = verts[1], D = verts[2];
        let nx = (B[1] - A[1]) * (D[2] - A[2]) - (B[2] - A[2]) * (D[1] - A[1]), ny = (B[2] - A[2]) * (D[0] - A[0]) - (B[0] - A[0]) * (D[2] - A[2]), nz = (B[0] - A[0]) * (D[1] - A[1]) - (B[1] - A[1]) * (D[0] - A[0]);
        const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        let vs = verts;
        const outw = flat ? ny < 0 : (nx * (verts[0][0] - rcx) + nz * (verts[0][2] - rcz)) < 0;
        if (outw) { vs = verts.length === 4 ? [verts[0], verts[3], verts[2], verts[1]] : [verts[0], verts[2], verts[1]]; nx = -nx; ny = -ny; nz = -nz; }
        const b0 = c.pos.length / 3;
        for (const v of vs) { c.pos.push(v[0], v[1], v[2]); c.nor.push(nx, ny, nz); c.col.push(rcol.r, rcol.g, rcol.b); c.lit.push(0); }
        if (vs.length === 4) c.idx.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3); else c.idx.push(b0, b0 + 1, b0 + 2);
      };
      face([w(E[0], h), w(E[1], h), w(R2, h + rise), w(R1, h + rise)], true);
      face([w(E[3], h), w(R1, h + rise), w(R2, h + rise), w(E[2], h)], true);
      face([w(E[0], h), w(R1, h + rise), w(E[3], h)], false);
      face([w(E[1], h), w(E[2], h), w(R2, h + rise)], false);
    } else {
    for (let i = 0; i < m; i++) { c.pos.push(contour[i].x, gy + h, -contour[i].y); c.nor.push(0, 1, 0); c.col.push(roof.r, roof.g, roof.b); c.lit.push(0); }
    for (const t of tris) {
      const a = contour[t[0]], b = contour[t[1]], d = contour[t[2]];
      // map CCW stays CCW seen from +Y (Z=-y mirror cancels the top view), so it faces up
      const cr = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
      if (cr > 0) c.idx.push(r0 + t[0], r0 + t[1], r0 + t[2]); else c.idx.push(r0 + t[0], r0 + t[2], r0 + t[1]);
    }
    }
    // cheap parapet: flat rim strip at h+0.7 around the footprint, plus an outer face on bigger roofs
    if (!gable && h <= 20 && ar >= 45 && ty !== 4) {
      const ph = gy + h + 0.7, pout = 0.18, inn = 0.4;
      const pcol = base.clone().multiplyScalar(shade * 0.8);
      for (let i = 0; i < m; i++) {
        const p = contour[i], q = contour[(i + 1) % m];
        const dx = q.x - p.x, dy = q.y - p.y;
        const len = Math.hypot(dx, dy);
        if (len < 0.05) continue;
        const ox = dy / len, oy = dx / len;
        const v0 = c.pos.length / 3;
        c.pos.push(p.x + ox * pout, ph, -(p.y + oy * pout), q.x + ox * pout, ph, -(q.y + oy * pout), q.x - ox * inn, ph, -(q.y - oy * inn), p.x - ox * inn, ph, -(p.y - oy * inn));
        for (let k = 0; k < 4; k++) { c.nor.push(0, 1, 0); c.col.push(pcol.r, pcol.g, pcol.b); c.lit.push(0); }
        const ux = q.x - p.x, uy = q.y - p.y, wx = q.x - ox * inn - (p.x + ox * pout), wy = q.y - oy * inn - (p.y + oy * pout);
        const cr2 = ux * wy - uy * wx;
        if (cr2 > 0) c.idx.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3); else c.idx.push(v0, v0 + 2, v0 + 1, v0, v0 + 3, v0 + 2);
        if (ar >= 180) {
          const v1 = c.pos.length / 3;
          c.pos.push(p.x + ox * pout, gy + h, -(p.y + oy * pout), q.x + ox * pout, gy + h, -(q.y + oy * pout), q.x + ox * pout, ph, -(q.y + oy * pout), p.x + ox * pout, ph, -(p.y + oy * pout));
          for (let k = 0; k < 4; k++) { c.nor.push(ox, 0, oy); c.col.push(pcol.r, pcol.g, pcol.b); c.lit.push(0); }
          c.idx.push(v1, v1 + 1, v1 + 3, v1 + 1, v1 + 2, v1 + 3);
        }
      }
    }
  }
  const out = [];
  for (const c of chunks.values()) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(c.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(c.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(c.col, 3));
    g.setAttribute('lit', new THREE.Float32BufferAttribute(c.lit, 1));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(c.idx), 1));
    g.computeBoundingSphere();
    out.push({ geom: g, cx: c.cx, cz: -c.cy });
  }
  return out;
}

export function makeBuildingMaterial(U) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = U.night;
    if (mat.userData.sat) Object.assign(sh.uniforms, mat.userData.sat);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float lit;\nvarying float vLit;\nvarying vec3 vWp;\nvarying vec3 vNn;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLit = lit; vWp = position; vNn = normal;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying float vLit;\nvarying vec3 vWp;\nvarying vec3 vNn;\nuniform sampler2D uSat; uniform vec4 uTile; uniform vec2 uOrg; uniform vec2 uK; uniform float uOn; uniform float uTer; uniform sampler2D uAtlas; uniform float uDetail;')
      .replace('#include <color_fragment>', `#include <color_fragment>
      float wall = step(abs(vNn.y), 0.5);
      float along = vWp.x * (-vNn.z) + vWp.z * vNn.x;
      float fx = fract(along / 3.2);
      float fy = fract(vWp.y / 3.3);
      float win = wall * step(0.2, fx) * step(fx, 0.75) * step(0.3, fy) * step(fy, 0.8) * step(3.0, vWp.y);
      vec2 wid = vec2(floor(along / 3.2), floor(vWp.y / 3.3));
      float wh = fract(sin(dot(wid + floor(vWp.xz / 40.0), vec2(12.9898, 78.78))) * 43758.5453);
      vec3 glass = mix(vec3(0.10, 0.11, 0.13), vec3(0.30, 0.40, 0.53), step(0.55, wh));
      glass *= 0.85 + 0.3 * fract(wh * 7.31);
      diffuseColor.rgb = mix(diffuseColor.rgb, glass, win * (1.0 - uNight) * (1.0 - uDetail));
      if (uDetail > 0.5 && wall > 0.5 && vWp.y > 3.3) {
        // Detail look: facade tiles rendered in Blender (stylized, not measured), 4 variants picked by hash
        vec2 g = vec2(along / 3.2, vWp.y / 3.3);
        vec2 f = fract(g);
        float fvar = floor(wh * 4.0);
        vec2 auv = vec2((fvar + 0.03 + 0.94 * f.x) * 0.25, 0.03 + 0.94 * f.y);
        vec3 at = textureGrad(uAtlas, auv, dFdx(g) * vec2(0.235, 0.94), dFdy(g) * vec2(0.235, 0.94)).rgb;
        float gm = smoothstep(0.06, 0.16, at.b - at.r);
        vec3 wallc = diffuseColor.rgb * clamp(at / 0.74, 0.0, 1.25);
        vec3 gl2 = at * mix(vec3(0.75, 0.85, 1.0), vec3(1.0), step(0.55, wh));
        diffuseColor.rgb = mix(wallc, mix(gl2, gl2 * 0.35, uNight), gm);
        win = gm;
      }
      diffuseColor.rgb *= mix(1.0, mix(0.52, 1.0, smoothstep(0.0, 2.5, vWp.y)), wall);
      // floor-slab shadow lines and low-frequency grime so walls stop reading flat
      float slab = wall * step(0.82, fy) * step(fy, 0.97) * step(3.0, vWp.y);
      diffuseColor.rgb *= 1.0 - 0.13 * slab;
      float gr = fract(sin(dot(floor(vWp.xz * 0.21 + vWp.y * 0.13), vec2(12.9898, 78.78))) * 43758.5453);
      diffuseColor.rgb *= mix(1.0, 0.92 + 0.14 * gr, wall);
      // ground-floor shopfronts with coloured signboards, one per ~6.4 m of facade
      float gf = wall * step(0.15, vWp.y) * step(vWp.y, 3.38);
      vec2 sh2 = vec2(floor(along / 6.4), dot(floor(vWp.xz / 34.0), vec2(1.0, 37.0)));
      float sh3 = fract(sin(dot(sh2, vec2(12.9898, 78.78))) * 43758.5453);
      float shop = gf * step(sh3, 0.5);
      float signB = shop * step(0.66, fy) * step(fy, 0.9);
      float csel = fract(sh3 * 91.7);
      vec3 scol = csel < 0.2 ? vec3(0.82, 0.16, 0.12) : csel < 0.4 ? vec3(0.12, 0.32, 0.78) : csel < 0.55 ? vec3(0.93, 0.72, 0.14) : csel < 0.7 ? vec3(0.16, 0.55, 0.28) : csel < 0.85 ? vec3(0.9, 0.88, 0.84) : vec3(0.75, 0.3, 0.08);
      diffuseColor.rgb = mix(diffuseColor.rgb, scol, signB * 0.9);
      float gfr = shop * step(0.1, fy) * step(fy, 0.6) * step(0.12, fx) * step(fx, 0.88);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.15, 0.18), gfr * 0.85);
      float roofM = step(0.5, vNn.y);
      float rn = fract(sin(dot(floor(vWp.xz * 1.7), vec2(12.9898, 78.78))) * 43758.5453);
      float rn2 = fract(sin(dot(floor(vWp.xz * 0.31), vec2(26.651, 14.113))) * 24634.6345);
      diffuseColor.rgb *= mix(1.0, 0.84 + 0.1 * rn + 0.12 * rn2, roofM);
      // roof surface detail: concrete screed patches, weathering streaks and a per-slab tint, so a roof
      // stops being one flat slab of colour when the camera looks straight down at it
      if (roofM > 0.5) {
        float rp1 = fract(sin(dot(floor(vWp.xz * 1.6), vec2(12.9898, 78.78))) * 43758.5453);
        float rp2 = fract(sin(dot(floor(vWp.xz * 5.3), vec2(26.651, 14.113))) * 24634.6345);
        float rp3 = fract(sin(dot(floor(vWp.xz * 0.42), vec2(41.7, 9.13))) * 15731.743);
        diffuseColor.rgb *= 1.0 + (rp1 - 0.5) * 0.26 + (rp2 - 0.5) * 0.16;
        diffuseColor.rgb *= mix(1.0, 0.86 + 0.28 * rp3, 0.8);
        // damp streaks and staining near one edge, which is what every flat roof here actually looks like
        float streak = smoothstep(0.55, 0.95, fract(vWp.x * 0.11 + vWp.z * 0.07 + rp3 * 3.0));
        diffuseColor.rgb *= 1.0 - 0.12 * streak;
      }
      // real colour from the Sentinel-2 imagery under each building: roofs take it strongly, walls only a hint
      if (uOn > 0.5 && uTer < 0.5) {
        float slon = uOrg.x + vWp.x / uK.x; float slat = uOrg.y - vWp.z / uK.y;
        float stx = (slon + 180.0) / 360.0 * 16384.0;
        float sty = (1.0 - log(tan(radians(slat)) + 1.0 / cos(radians(slat))) / 3.14159265) * 0.5 * 16384.0;
        vec2 suv = vec2((stx - uTile.x) / uTile.z, 1.0 - (sty - uTile.y) / uTile.w);
        if (suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0) {
          vec3 sc = texture2D(uSat, suv).rgb;
          sc = mix(vec3(dot(sc, vec3(0.3, 0.59, 0.11))), sc, 1.3);
          sc = pow(sc, vec3(0.9)); sc = (sc - 0.5) * 1.15 + 0.62;
          float sl = dot(sc, vec3(0.3, 0.59, 0.11));
          vec3 chroma = sc / max(sl, 0.05);
          diffuseColor.rgb = mix(diffuseColor.rgb, clamp(sc, 0.0, 1.0) * (0.9 + 0.22 * rn) * (0.94 + 0.12 * rn2), 0.45 * roofM);
          float wl = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
          diffuseColor.rgb = mix(diffuseColor.rgb, wl * mix(vec3(1.0), clamp(chroma, 0.6, 1.5), 0.55), 0.2 * wall * (1.0 - win));
          diffuseColor.rgb *= mix(1.0, 0.9, wall);
        }
      }
      // Pale concrete roofs and walls were sitting near the top of the range and driving the brightest
      // tenth to 200. A small albedo cut keeps the lit tenth around 180 without touching the shadow end.
      diffuseColor.rgb *= 0.78;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      totalEmissiveRadiance += vec3(1.0, 0.76, 0.42) * win * step(0.42, fract(wh * 5.17)) * vLit * uNight * (0.9 + 0.5 * fract(wh * 9.7));
      totalEmissiveRadiance += scol * signB * uNight * 0.45;
      totalEmissiveRadiance += vec3(1.0, 0.8, 0.5) * gfr * uNight * 0.3 * step(0.5, fract(sh3 * 7.7));`);
  };
  return mat;
}

// ---------- FLAT LAYERS (water, landuse, sea) ----------
export function flatPolys(items, y, colorOf) {
  const pos = [], col = [], idx = [];
  for (const it of items) {
    const flat = it.f;
    const { contour, tris } = triangulate(flat);
    if (!tris.length) continue;
    const c = new THREE.Color(colorOf(it));
    const b = pos.length / 3;
    for (const p of contour) { pos.push(p.x, y, -p.y); col.push(c.r, c.g, c.b); }
    for (const t of tris) {
      const a = contour[t[0]], bb = contour[t[1]], d = contour[t[2]];
      const cr = (bb.x - a.x) * (d.y - a.y) - (bb.y - a.y) * (d.x - a.x);
      if (cr > 0) idx.push(b + t[0], b + t[1], b + t[2]); else idx.push(b + t[0], b + t[2], b + t[1]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const nrm = new Float32Array(pos.length); for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
  g.computeBoundingSphere();
  return g;
}

// ---------- RIBBONS (roads, rails, rivers) ----------
function ribbonInto(o, flat, w, y, color) {
  const n = flat.length / 2;
  if (n < 2) return;
  const hw = w / 2;
  const base = o.pos.length / 3;
  for (let i = 0; i < n; i++) {
    const x = flat[2 * i], yy = flat[2 * i + 1];
    let tx = 0, ty = 0;
    if (i > 0) { const dx = x - flat[2 * i - 2], dy = yy - flat[2 * i - 1]; const l = Math.hypot(dx, dy) || 1; tx += dx / l; ty += dy / l; }
    if (i < n - 1) { const dx = flat[2 * i + 2] - x, dy = flat[2 * i + 3] - yy; const l = Math.hypot(dx, dy) || 1; tx += dx / l; ty += dy / l; }
    const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
    const nx = -ty, ny = tx;
    o.pos.push(x + nx * hw, y, -(yy + ny * hw), x - nx * hw, y, -(yy - ny * hw));
    o.col.push(color.r, color.g, color.b, color.r, color.g, color.b);
  }
  for (let i = 0; i < n - 1; i++) {
    const a = base + 2 * i;
    // CCW seen from above in 3D => (a, a+1, a+2) must face +Y; verify by cross product sign assumptions below
    o.idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
}

function finishRibbon(o) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(o.pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(o.col, 3));
  const nrm = new Float32Array(o.pos.length); for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(o.idx), 1));
  g.computeBoundingSphere();
  return g;
}

function offsetFlat(flat, off) {
  const n = flat.length / 2, out = new Array(flat.length);
  for (let i = 0; i < n; i++) {
    const x = flat[2 * i], yy = flat[2 * i + 1]; let tx = 0, ty = 0;
    if (i > 0) { const dx = x - flat[2 * i - 2], dy = yy - flat[2 * i - 1]; const l = Math.hypot(dx, dy) || 1; tx += dx / l; ty += dy / l; }
    if (i < n - 1) { const dx = flat[2 * i + 2] - x, dy = flat[2 * i + 3] - yy; const l = Math.hypot(dx, dy) || 1; tx += dx / l; ty += dy / l; }
    const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
    out[2 * i] = x - ty * off; out[2 * i + 1] = yy + tx * off;
  }
  return out;
}

// dashed centre line: quads only for the on-portions of a dash cycle
function dashInto(o, flat, w, y, color, dash, gap) {
  const n = flat.length / 2;
  if (n < 2) return;
  const cycle = dash + gap, hw = w / 2;
  let acc = 0;
  for (let i = 0; i < n - 1; i++) {
    const x0 = flat[2 * i], y0 = flat[2 * i + 1], x1 = flat[2 * i + 2], y1 = flat[2 * i + 3];
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
    if (!len) continue;
    const ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
    let s = 0;
    while (s < len) {
      const ph = (acc + s) % cycle;
      const e = Math.min(len, s + (cycle - ph));
      if (ph < dash) {
        const se = Math.min(e, s + (dash - ph));
        const ax = x0 + ux * s, ay = y0 + uy * s, bx = x0 + ux * se, by = y0 + uy * se;
        const bq = o.pos.length / 3;
        o.pos.push(ax + nx * hw, y, -(ay + ny * hw), ax - nx * hw, y, -(ay - ny * hw), bx + nx * hw, y, -(by + ny * hw), bx - nx * hw, y, -(by - ny * hw));
        for (let q = 0; q < 4; q++) o.col.push(color.r, color.g, color.b);
        o.idx.push(bq, bq + 1, bq + 2, bq + 1, bq + 3, bq + 2);
      }
      s = e;
    }
    acc += len;
  }
}

export const ROAD_W = [18, 15, 12, 9.5, 6.5, 3.8, 1.8];
export const ROAD_C = [0x5f5e5a, 0x64625e, 0x696762, 0x716f69, 0x7c7972, 0x88857d, 0xc9bea8];

export function buildRoads(roads) {
  const chunks = new Map();
  for (const [k, br, f] of roads) {
    const key = Math.floor(f[0] / CH) + ',' + Math.floor(f[1] / CH);
    let c = chunks.get(key);
    if (!c) { c = { pos: [], col: [], idx: [], cx: (Math.floor(f[0] / CH) + 0.5) * CH, cy: (Math.floor(f[1] / CH) + 0.5) * CH }; chunks.set(key, c); }
    const w = ROAD_W[k];
    const col = new THREE.Color(ROAD_C[k]);
    const y = 0.3 + (6 - k) * 0.03 + (br ? 0.6 : 0);
    ribbonInto(c, f, w, y, col);
    // dashed centre line on major roads, pale edge lines on the widest
    if (k <= 3) dashInto(c, f, 0.28, y + 0.03, new THREE.Color(0xe6e0c2), 4.5, 5.5);
    if (k <= 1) for (const s of [-1, 1]) ribbonInto(c, offsetFlat(f, s * (w / 2 - 0.5)), 0.26, y + 0.02, new THREE.Color(0xcac4ac));
    // sidewalks on the biggest roads
    if (k <= 2) for (const s of [-1, 1]) ribbonInto(c, offsetFlat(f, s * (w / 2 + 1.3)), 2.4, y - 0.06, new THREE.Color(0xb5ae9e));
  }
  const out = [];
  for (const c of chunks.values()) out.push({ geom: finishRibbon(c), cx: c.cx, cz: -c.cy });
  return out;
}

export function buildLines(items, widthOf, colorOf, yOf) {
  const o = { pos: [], col: [], idx: [] };
  for (const it of items) ribbonInto(o, it.f, widthOf(it), yOf(it), new THREE.Color(colorOf(it)));
  return finishRibbon(o);
}

// ---------- helpers for moving things along polylines ----------
export function makePath(flat) {
  const pts = [];
  for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, cum, len: cum[cum.length - 1] };
}

// returns x,y (map) and heading dx,dy for distance s along path; seg is an in/out hint
export function sampleAt(path, s, out) {
  const { pts, cum } = path;
  let i = out.seg || 0;
  if (i >= pts.length - 1) i = 0;
  while (i > 0 && cum[i] > s) i--;
  while (i < pts.length - 2 && cum[i + 1] < s) i++;
  out.seg = i;
  const l = cum[i + 1] - cum[i] || 1;
  const t = (s - cum[i]) / l;
  out.x = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t;
  out.y = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t;
  out.dx = (pts[i + 1][0] - pts[i][0]) / l;
  out.dy = (pts[i + 1][1] - pts[i][1]) / l;
  return out;
}

// ground with large-scale tint variation so the plain land does not look like a flat sheet
export function makeGroundMaterial() {
  const mat = new THREE.MeshLambertMaterial({ color: 0xc9c2a6, depthWrite: false });
  const [gLat, gLon] = geoOrigin(); const [gKx, gKy] = geoScale(); // geo.js holds the one copy of the origin; loadSatellite() refreshes these on tile load
  mat.userData.sat = { uSat: { value: null }, uTile: { value: new THREE.Vector4(0, 0, 1, 1) }, uOrg: { value: new THREE.Vector2(gLon, gLat) }, uK: { value: new THREE.Vector2(gKx, gKy) }, uOn: { value: 0 }, uTer: { value: 0 }, uAO: { value: null }, uAOBox: { value: new THREE.Vector4(0, 0, 1, 1) }, uAOOn: { value: 0 }, uCreek: { value: null }, uCreekTile: { value: new THREE.Vector4(0, 0, 1, 1) }, uCreekOn: { value: 0 }, uAtlas: { value: null }, uDetail: { value: 0 }, uCam: { value: new THREE.Vector3() } };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, mat.userData.sat);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGp;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGp = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vGp;
      uniform sampler2D uSat; uniform vec4 uTile; uniform vec2 uOrg; uniform vec2 uK; uniform float uOn; uniform float uTer;
      uniform sampler2D uAO; uniform vec4 uAOBox; uniform float uAOOn; uniform vec3 uCam;
      uniform sampler2D uCreek; uniform vec4 uCreekTile; uniform float uCreekOn;
      float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
        return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      float n = vn(vGp.xz * 0.0012) * 0.5 + vn(vGp.xz * 0.006) * 0.3 + vn(vGp.xz * 0.04) * 0.2;
      float grain = vn(vGp.xz * 0.55) * 0.6 + vn(vGp.xz * 1.7) * 0.4; // breaks up the 10 m/px flatness at street scale
      diffuseColor.rgb *= 0.86 + 0.26 * n;
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.02, 0.99, 0.93), smoothstep(0.55, 0.8, n));
      float aoShade = 1.0;
      if (uAOOn > 0.5) {
        vec2 auv = vec2((vGp.x - uAOBox.x) / uAOBox.z, 1.0 - ((-vGp.z) - uAOBox.y) / uAOBox.w);
        if (auv.x > 0.0 && auv.x < 1.0 && auv.y > 0.0 && auv.y < 1.0) aoShade = 1.0 - 0.35 * texture2D(uAO, auv).r;
      }
      if (uTer > 0.5) {
        float hh = clamp(vGp.y / 140.0, 0.0, 1.0);
        vec3 lo = vec3(0.68, 0.65, 0.52), mid = vec3(0.76, 0.66, 0.47), hi = vec3(0.93, 0.92, 0.90);
        vec3 tc = hh < 0.5 ? mix(lo, mid, hh * 2.0) : mix(mid, hi, (hh - 0.5) * 2.0);
        diffuseColor.rgb = tc * (0.92 + 0.16 * n);
      } else if (uOn > 0.5) {
        float lon = uOrg.x + vGp.x / uK.x; float lat = uOrg.y - vGp.z / uK.y;
        float tx = (lon + 180.0) / 360.0 * 16384.0;
        float ty = (1.0 - log(tan(radians(lat)) + 1.0 / cos(radians(lat))) / 3.14159265) * 0.5 * 16384.0;
        vec2 uv = vec2((tx - uTile.x) / uTile.z, 1.0 - (ty - uTile.y) / uTile.w);
        if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
          // Sentinel-2 cloudless is a 10 m/px mosaic, so at street scale it is colour, not detail. Grade it in
          // display space (the texture is sampled as display values) and only then convert to linear, because
          // mixing display values straight into diffuseColor is what washed the ground out to flat sand.
          vec3 s = texture2D(uSat, uv).rgb * vec3(1.03, 1.0, 0.97);
          s = mix(vec3(dot(s, vec3(0.3, 0.59, 0.11))), s, 1.6);
          s = clamp((s - 0.5) * 0.90 + 0.50, 0.0, 1.0) * 1.00;
          // Sentinel 2016 paints every unpaved plot and verge saturated green; December ground here is dust,
          // dry grass and grey paving, so green pixels are pulled toward warm khaki at similar luminance.
          float gg = dot(s, vec3(0.3, 0.59, 0.11));
          float grn = clamp((s.g - (s.r * 0.5 + s.b * 0.5)) * 6.0, 0.0, 1.0);
          s = mix(s, vec3(gg * 1.05, gg * 1.0, gg * 0.94), grn * 0.5);
          s = pow(clamp(s, 0.0, 1.0), vec3(2.2));
          float edge = smoothstep(0.0, 0.03, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
          diffuseColor.rgb = mix(diffuseColor.rgb, clamp(s, 0.0, 1.0) * (0.86 + 0.2 * n) * (0.93 + 0.14 * grain), 0.9 * edge);
        }
      }
      // Street-scale ground, near field only. The satellite mosaic is 10 m per pixel, so inside about
      // 220 m it is colour without scale, and its dry-grass green reads as lawn from 95 m up. This adds
      // surface scale and takes the green toward dirt and gravel, then fades out completely by 220 m so
      // the far field keeps the real imagery with no visible seam.
      {
        float camD = length(vGp.xz - uCam.xz);
        float nearF = 1.0 - smoothstep(150.0, 220.0, camD);
        if (nearF > 0.01) {
          float g1 = vn(vGp.xz * 1.7);
          float g2 = vn(vGp.xz * 5.3);
          float g3 = vn(vGp.xz * 0.38);
          float worn = smoothstep(0.58, 0.78, g3);
          float gl = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
          float grn2 = clamp((diffuseColor.rgb.g - (diffuseColor.rgb.r * 0.5 + diffuseColor.rgb.b * 0.5)) * 5.0, 0.0, 1.0);
          // dirt where the imagery says grass: dry earth and gravel, at matched luminance
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.235, 0.192, 0.140), (0.42 + 0.25 * grn2) * nearF);
          diffuseColor.rgb *= 1.0 + ((g1 - 0.5) * 0.30 + (g2 - 0.5) * 0.18) * nearF;
          diffuseColor.rgb *= 1.0 - 0.20 * worn * nearF;
        }
      }
      if (uCreekOn > 0.5 && uOn < 0.5) {
        float clon = uOrg.x + vGp.x / uK.x; float clat = uOrg.y - vGp.z / uK.y;
        float ctx = (clon + 180.0) / 360.0 * 16384.0;
        float cty = (1.0 - log(tan(radians(clat)) + 1.0 / cos(radians(clat))) / 3.14159265) * 0.5 * 16384.0;
        vec2 cuv = vec2((ctx - uCreekTile.x) / uCreekTile.z, 1.0 - (cty - uCreekTile.y) / uCreekTile.w);
        if (cuv.x > 0.0 && cuv.x < 1.0 && cuv.y > 0.0 && cuv.y < 1.0) {
          float cm = smoothstep(0.35, 0.65, texture2D(uCreek, cuv).r);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.31, 0.56, 0.71), cm);
          aoShade = mix(aoShade, 1.0, cm);
        }
      }
      diffuseColor.rgb *= aoShade;`);
  };
  return mat;
}
// Sentinel-2 cloudless 2016 by EOX (CC BY 4.0): stitched in the browser, never stored in the repo
export function loadSatellite(mat, origin, win, K, done) {
  const Z = 14, N = 16384;
  const lon = (x) => origin[1] + x / K[0], lat = (y) => origin[0] + y / K[1];
  const tx = (lo) => ((lo + 180) / 360) * N;
  const ty = (la) => ((1 - Math.asinh(Math.tan((la * Math.PI) / 180)) / Math.PI) / 2) * N;
  const x0 = Math.floor(tx(lon(win[0]))) - 1, x1 = Math.floor(tx(lon(win[2]))) + 1;
  const y0 = Math.floor(ty(lat(win[3]))) - 1, y1 = Math.floor(ty(lat(win[1]))) + 1;
  const nx = x1 - x0 + 1, ny = y1 - y0 + 1;
  if (nx * ny > 140) return;
  const cv = document.createElement('canvas'); cv.width = nx * 256; cv.height = ny * 256;
  const cx = cv.getContext('2d'); let left = nx * ny, ok = 0;
  const fin = () => {
    if (--left > 0 || ok < nx * ny * 0.6) return;
    // Sample the stitched imagery in display space: the colour grading below was written for 0-1 sRGB values.
    // Declaring the texture sRGB made texture2D return linear values (~0.03-0.13), which the pow/contrast curve
    // then crushed into a flat olive wash with no visible imagery detail.
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.LinearSRGBColorSpace; tex.anisotropy = 8; tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter;
    const u = mat.userData.sat; u.uSat.value = tex; u.uTile.value.set(x0, y0, nx, ny); u.uOrg.value.set(origin[1], origin[0]); u.uK.value.set(K[0], K[1]); u.uOn.value = 1;
    if (done) done();
  };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = () => { cx.drawImage(im, i * 256, j * 256); ok++; fin(); };
    im.onerror = fin;
    setTimeout(() => { im.src = `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${Z}/${y0 + j}/${x0 + i}.jpg`; }, (j * nx + i) * 15);
  }
}

// ---------- trees ----------
function polyArea(f) { let a = 0; const n = f.length / 2; for (let i = 0; i < n; i++) { const j = (i + 1) % n; a += f[2 * i] * f[2 * j + 1] - f[2 * j] * f[2 * i + 1]; } return Math.abs(a) / 2; }
function inPoly(f, x, y) { let ins = false; const n = f.length / 2; for (let i = 0, j = n - 1; i < n; j = i++) { const xi = f[2 * i], yi = f[2 * i + 1], xj = f[2 * j], yj = f[2 * j + 1]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins; } return ins; }

export function treePositions(DATA, max) {
  const r = rng(555), out = [];
  const dens = { 1: 1 / 90, 2: 1 / 220, 3: 1 / 700 };
  for (const [k, f] of DATA.lu) {
    const d = dens[k]; if (!d) continue;
    const a = polyArea(f); let n = Math.min(Math.floor(a * d), 900);
    let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
    for (let i = 0; i < f.length; i += 2) { minx = Math.min(minx, f[i]); maxx = Math.max(maxx, f[i]); miny = Math.min(miny, f[i + 1]); maxy = Math.max(maxy, f[i + 1]); }
    let tries = 0;
    while (n > 0 && tries < n * 8) { tries++; const x = minx + r() * (maxx - minx), y = miny + r() * (maxy - miny); if (inPoly(f, x, y)) { out.push([x, y, 0.8 + r() * 0.9, k === 1 ? 1 : 0]); n--; } }
  }
  // roadside trees on bigger roads
  for (const [k, , f] of DATA.r) {
    if (k > 3) continue;
    const p = makePath(f); const o = {};
    for (let s = 12; s < p.len; s += 24) {
      if (r() < 0.45) continue;
      sampleAt(p, s, o); const side = r() < 0.5 ? 1 : -1; const off = ROAD_W[k] / 2 + 3.2;
      out.push([o.x - o.dy * off * side, o.y + o.dx * off * side, 0.7 + r() * 0.6, 0]);
    }
  }
  // mangrove fringe along the coast, on the land side of the shoreline
  const sea = DATA.sea && DATA.sea[0];
  if (sea) {
    const nv = sea.length / 2;
    for (let i = 0; i < nv; i++) {
      const x = sea[2 * i], y = sea[2 * i + 1];
      const x2 = sea[2 * ((i + 1) % nv)], y2 = sea[2 * ((i + 1) % nv)];
      const dx = x2 - x, dy = y2 - y, l = Math.hypot(dx, dy) || 1;
      const nx = -dy / l, ny = dx / l;
      for (const s of [1, -1]) {
        const px = x + nx * s * 16, py = y + ny * s * 16;
        if (!inPoly(sea, px, py)) {
          if (r() < 0.62) {
            const cnt = 2 + ((r() * 5) | 0);
            for (let j = 0; j < cnt; j++) out.push([px + (r() - 0.5) * 38, py + (r() - 0.5) * 38, 0.5 + r() * 0.7, 2]);
          }
          break;
        }
      }
    }
  }
  for (let i = out.length - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0; [out[i], out[j]] = [out[j], out[i]]; }
  return out.slice(0, max);
}

// ---------- BOATS ----------
export function boatPositions(DATA, max) {
  const r = rng(99), out = [];
  const polys = DATA.sea.filter((f) => polyArea(f) > 40000);
  if (!polys.length) return out;
  const tot = polys.reduce((a, f) => a + polyArea(f), 0);
  for (const f of polys) {
    let n = Math.max(1, Math.round((polyArea(f) / tot) * max * 1.8));
    let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
    for (let i = 0; i < f.length; i += 2) { minx = Math.min(minx, f[i]); maxx = Math.max(maxx, f[i]); miny = Math.min(miny, f[i + 1]); maxy = Math.max(maxy, f[i + 1]); }
    let tries = 0;
    while (n > 0 && tries < n * 10) {
      tries++;
      const x = minx + r() * (maxx - minx), y = miny + r() * (maxy - miny);
      if (!inPoly(f, x, y)) continue;
      const a = r() * 6.283;
      if (!inPoly(f, x + Math.cos(a) * 18, y + Math.sin(a) * 18)) continue; // keep off the waterline
      if (x < -3300 && r() < 0.85) continue; // cluster near the coast, few out at sea
      out.push([x, y, 1.2 + r() * 1.5, r() * 6.283]);
      n--;
    }
  }
  return out.slice(0, max);
}

export function mergeGeoms(gs) {
  const pos = [], col = [], nor = [], idx = []; let off = 0;
  for (const g of gs) {
    const p = g.attributes.position, n = g.attributes.normal, cc = g.attributes.color;
    for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)); col.push(cc.getX(i), cc.getY(i), cc.getZ(i)); }
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(g.index.getX(i) + off); else for (let i = 0; i < p.count; i++) idx.push(i + off);
    off += p.count;
  }
  const m = new THREE.BufferGeometry();
  m.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  m.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  m.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  m.setIndex(idx);
  return m;
}

export function paintGeom(g, col, jit) {
  const n = g.attributes.position.count, a = new Float32Array(n * 3);
  const c = new THREE.Color(col), p = g.attributes.position;
  for (let i = 0; i < n; i++) {
    const j = jit ? 0.72 + 0.5 * Math.abs(Math.sin(p.getX(i) * 12.3 + p.getY(i) * 7.7 + p.getZ(i) * 5.1)) : 1;
    a[i * 3] = c.r * j; a[i * 3 + 1] = c.g * j; a[i * 3 + 2] = c.b * j;
  }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}

// Compound walls: the thing that turns a field of buildings into plots, lanes and frontages.
// Built as one merged vertex-coloured mesh (3 quads per segment: outer face, inner face, top) so the
// whole town is a single draw call. Heights, colours and gate positions vary per plot; some sides are
// broken and some plots have no wall at all, which is how Indian plots actually read from above.
export function compoundWalls(BLIST, terrainH, seed = 4242) {
  const r = rng(seed);
  const pos = [], nor = [], col = [];
  const PAL = [0xe2dccd, 0xd9d3c6, 0xb9b1a3, 0xd8cdb4, 0x9c968c, 0xd2b0a2, 0xaab2b6, 0x8f7a66, 0xbfc4b8, 0xb3ac9e];
  const tmp = new THREE.Color();
  const push = (x, y, z, nx, ny, nz, c) => { pos.push(x, y, z); nor.push(nx, ny, nz); col.push(c.r, c.g, c.b); };
  const quad = (a, b, c2, d, n, c) => {
    push(a[0], a[1], a[2], n[0], n[1], n[2], c); push(b[0], b[1], b[2], n[0], n[1], n[2], c); push(c2[0], c2[1], c2[2], n[0], n[1], n[2], c);
    push(a[0], a[1], a[2], n[0], n[1], n[2], c); push(c2[0], c2[1], c2[2], n[0], n[1], n[2], c); push(d[0], d[1], d[2], n[0], n[1], n[2], c);
  };
  const seg = (ax, az, bx, bz, yb, h, c, th) => {
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
    if (L < 0.04) return;
    const ux = dx / L, uz = dz / L, nx = -uz, nz = ux, hx = nx * th * 0.5, hz = nz * th * 0.5;
    const y1 = yb + h;
    quad([ax + hx, yb, az + hz], [bx + hx, yb, bz + hz], [bx + hx, y1, bz + hz], [ax + hx, y1, az + hz], [nx, 0, nz], c);
    quad([bx - hx, yb, bz - hz], [ax - hx, yb, az - hz], [ax - hx, y1, az - hz], [bx - hx, y1, bz - hz], [-nx, 0, -nz], c);
    quad([ax + hx, y1, az + hz], [bx + hx, y1, bz + hz], [bx - hx, y1, bz - hz], [ax - hx, y1, az - hz], [0, 1, 0], c);
  };
  let plots = 0;
  for (const b of BLIST) {
    const f = b[2]; if (!f || f.length < 8) continue;
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (let i = 0; i < f.length; i += 2) { const X = f[i], Y = f[i + 1]; if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; }
    const w = x1 - x0, d = y1 - y0, area = w * d;
    if (area < 40 || area > 5000) continue;
    if (r() > 0.70) continue;
    // the wall runs around the plot, not around the building: a 4-13 m yard keeps the building inside
    // the compound instead of hiding the wall behind itself when seen from above
    const m = 4 + r() * 9;
    const ax0 = x0 - m, ax1 = x1 + m, ay0 = y0 - m, ay1 = y1 + m;
    const h = (r() < 0.10 ? 1.05 : 1.6) + r() * 0.8;
    const c = tmp.clone().setHex(PAL[Math.floor(r() * PAL.length)]).offsetHSL(0, (r() - 0.5) * 0.06, (r() - 0.5) * 0.06);
    // buildings sit on the flat ground plane (their roof height is the raw footprint height), so the wall
    // base follows the same datum. Adding terrain height here floated props and walls above their roofs.
    const yb = -0.1;
    const th = 0.18;
    const sides = [[ax0, -ay0, ax1, -ay0], [ax1, -ay0, ax1, -ay1], [ax1, -ay1, ax0, -ay1], [ax0, -ay1, ax0, -ay0]];
    const gate = Math.floor(r() * 4);
    plots++;
    for (let si = 0; si < 4; si++) {
      if (si !== gate && r() < 0.14) continue;
      const [sx0, sz0, sx1, sz1] = sides[si];
      if (si === gate) {
        const L = Math.hypot(sx1 - sx0, sz1 - sz0), t = 0.25 + r() * 0.5, gw = 1.3 + r() * 1.1;
        const g0 = Math.max(0.02, t - gw / (2 * L)), g1 = Math.min(0.98, t + gw / (2 * L));
        const at = (u) => [sx0 + (sx1 - sx0) * u, sz0 + (sz1 - sz0) * u];
        const p0 = at(0), p1 = at(g0), p2 = at(g1), p3 = at(1);
        seg(p0[0], p0[1], p1[0], p1[1], yb, h, c, th);
        seg(p2[0], p2[1], p3[0], p3[1], yb, h, c, th);
        seg(p1[0], p1[1], p1[0] + 0.03, p1[1] + 0.03, yb, h + 0.45, c, 0.36);
        seg(p2[0], p2[1], p2[0] + 0.03, p2[1] + 0.03, yb, h + 0.45, c, 0.36);
      } else seg(sx0, sz0, sx1, sz1, yb, h, c, th);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.userData.plots = plots;
  return g;
}

export function makeBoatGeometry() {
  // fishing boat: tapered hull + small wheelhouse
  const hull = new THREE.BoxGeometry(1.15, 0.55, 3.8, 1, 1, 4);
  const hp = hull.attributes.position;
  for (let i = 0; i < hp.count; i++) {
    const z = hp.getZ(i), t = Math.abs(z) / 1.9;
    hp.setX(i, hp.getX(i) * (1 - 0.62 * t * t) * (hp.getY(i) > 0 ? 1.12 : 1));
  }
  hull.translate(0, 0.24, 0);
  hull.computeVertexNormals();
  const cab = new THREE.BoxGeometry(0.8, 0.5, 1.0); cab.translate(0, 0.76, -0.55);
  const mast = new THREE.CylinderGeometry(0.05, 0.06, 1.6, 4); mast.translate(0, 1.5, 0.35);
  paintGeom(hull, 0xf0ede6); paintGeom(cab, 0xdcd6c6); paintGeom(mast, 0x8a7a5c);
  return mergeGeoms([hull, cab, mast]);
}

export function makeTreeGeometry() {
  const trunk = new THREE.CylinderGeometry(0.22, 0.34, 3.2, 5); trunk.translate(0, 1.6, 0);
  const c1 = new THREE.IcosahedronGeometry(2.6, 0); c1.translate(0, 4.7, 0);
  const c2 = new THREE.IcosahedronGeometry(1.7, 0); c2.translate(1.2, 3.7, 0.5);
  const c3 = new THREE.IcosahedronGeometry(1.4, 0); c3.translate(-1.0, 4.0, -0.5);
  const paint = (g, col, jit) => { const n = g.attributes.position.count, a = new Float32Array(n * 3); const c = new THREE.Color(col); const p = g.attributes.position; for (let i = 0; i < n; i++) { const j = jit ? 0.72 + 0.5 * Math.abs(Math.sin(p.getX(i) * 12.3 + p.getY(i) * 7.7 + p.getZ(i) * 5.1)) : 1; a[i * 3] = c.r * j; a[i * 3 + 1] = c.g * j; a[i * 3 + 2] = c.b * j; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); };
  paint(trunk, 0x6f5136); paint(c1, 0x4d7a3c, 1); paint(c2, 0x568440, 1); paint(c3, 0x446d34, 1);
  const merge = (gs) => { const pos = [], col = [], nor = [], idx = []; let off = 0; for (const g0 of gs) { const g = g0.index ? g0 : g0; const p = g.attributes.position, n = g.attributes.normal, cc = g.attributes.color; for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)); col.push(cc.getX(i), cc.getY(i), cc.getZ(i)); } if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(g.index.getX(i) + off); else for (let i = 0; i < p.count; i++) idx.push(i + off); off += p.count; } const m = new THREE.BufferGeometry(); m.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); m.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); m.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); m.setIndex(idx); return m; };
  return merge([trunk, c1, c2, c3]);
}

// Baked contact shadow: building footprints rasterised once, blurred, and used to darken the ground beside walls.
export function bakeAO(mat, B, win) {
  const S = 0.25, w = Math.ceil((win[2] - win[0]) * S), h = Math.ceil((win[3] - win[1]) * S);
  const a = document.createElement('canvas'); a.width = w; a.height = h;
  const c = a.getContext('2d'); c.fillStyle = '#000'; c.fillRect(0, 0, w, h); c.fillStyle = '#fff';
  for (const b of B) {
    const f = b[2], n = f.length / 2; if (n < 3) continue;
    c.beginPath();
    for (let i = 0; i < n; i++) { const X = (f[2 * i] - win[0]) * S, Y = (win[3] - f[2 * i + 1]) * S; if (i) c.lineTo(X, Y); else c.moveTo(X, Y); }
    c.closePath(); c.fill();
  }
  const o = document.createElement('canvas'); o.width = w; o.height = h;
  const oc = o.getContext('2d'); oc.filter = 'blur(1px)'; oc.drawImage(a, 0, 0);
  const tex = new THREE.CanvasTexture(o); tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
  const u = mat.userData.sat; u.uAO.value = tex; u.uAOBox.value.set(win[0], win[1], win[2] - win[0], win[3] - win[1]); u.uAOOn.value = 1;
}
