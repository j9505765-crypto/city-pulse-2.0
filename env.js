import * as THREE from './three.module.js';
import { rng } from './city.js?v=6.9';

const C = (h) => new THREE.Color(h);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// colours for the three phases of the day
const SKY = {
  night: { top: C(0x050a1c), hor: C(0x101a3c), fog: C(0x0c142c) },
  dusk: { top: C(0x4a5f92), hor: C(0xffa86a), fog: C(0xd39a76) },
  day: { top: C(0x5b8cc0), hor: C(0xd6e2e6), fog: C(0xd2dcdc) },
};
const RAIN_GREY = C(0x8b95a0), MONSOON_GREY = C(0x4d5661);

export const WEATHER = {
  clear: { grey: 0, fog: 0.00008, rain: 0, sun: 1, wet: 0 },
  rain: { grey: 0.6, fog: 0.00019, rain: 0.55, sun: 0.45, wet: 0.5 },
  monsoon: { grey: 0.88, fog: 0.0003, rain: 1, sun: 0.22, wet: 1 },
};

export function createEnv(scene, camera, U) {
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(30000, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { uTop: { value: new THREE.Color() }, uHor: { value: new THREE.Color() }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color(1, 1, 1) }, uMoon: { value: new THREE.Vector3(0, -1, 0) }, uNight: U.night, uFlash: { value: 0 } },
      vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec3 vD; uniform vec3 uTop,uHor,uSun,uSunCol,uMoon; uniform float uNight,uFlash;
      void main(){
        float h = clamp(vD.y, 0.0, 1.0);
        vec3 c = mix(uHor, uTop, pow(h, 0.55));
        if (vD.y < 0.0) c = uHor;
        float sd = max(dot(vD, uSun), 0.0);
        c += uSunCol * (pow(sd, 900.0) * 3.0 + pow(sd, 24.0) * 0.28);
        float md = max(dot(vD, uMoon), 0.0);
        c += vec3(0.85, 0.9, 1.0) * (pow(md, 2500.0) * 2.0 + pow(md, 60.0) * 0.12) * uNight;
        c += vec3(0.7, 0.75, 0.9) * uFlash;
        gl_FragColor = vec4(c, 1.0);
      }`,
    }));
  sky.renderOrder = -10; sky.frustumCulled = false;
  scene.add(sky);

  // stars
  const r = rng(99), sp = [];
  for (let i = 0; i < 1400; i++) {
    const u = r() * 2 - 1, a = r() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    const y = Math.abs(u) * 0.95 + 0.05;
    sp.push(Math.cos(a) * s * 28000, y * 28000, Math.sin(a) * s * 28000);
  }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  const stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
  stars.frustumCulled = false; stars.renderOrder = -9; scene.add(stars);

  // clouds
  const cvs = document.createElement('canvas'); cvs.width = 256; cvs.height = 128; const cx = cvs.getContext('2d');
  const cr = rng(31);
  for (let i = 0; i < 30; i++) { const x = 30 + cr() * 196, y = 30 + cr() * 68, rr = 26 + cr() * 34; const g = cx.createRadialGradient(x, y, 0, x, y, rr); g.addColorStop(0, 'rgba(255,255,255,0.34)'); g.addColorStop(1, 'rgba(255,255,255,0)'); cx.fillStyle = g; cx.fillRect(0, 0, 256, 128); }
  const cloudTex = new THREE.CanvasTexture(cvs);
  const clouds = [];
  for (let i = 0; i < 14; i++) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: cloudTex, transparent: true, depthWrite: false, fog: false, opacity: 0.55 }));
    const s = 3000 + cr() * 3400; sp.scale.set(s, s * 0.34, 1); sp.renderOrder = -5;
    sp.userData = { ox: (cr() - 0.5) * 24000, oz: (cr() - 0.5) * 24000, y: 1700 + cr() * 1300, sp: 6 + cr() * 8 };
    scene.add(sp); clouds.push(sp);
  }
  const hemi = new THREE.HemisphereLight(0xcddaea, 0x9c8f76, 0.42);
  const sun = new THREE.DirectionalLight(0xffffff, 2.75);
  const moon = new THREE.DirectionalLight(0x7f95ff, 0.0);
  sun.shadow.mapSize.set(4096, 4096);
  const sc = sun.shadow.camera; sc.left = -340; sc.right = 340; sc.top = 340; sc.bottom = -340; sc.near = 1; sc.far = 6000;
  sun.shadow.bias = -0.00008; sun.shadow.normalBias = 0.32;
  let lastR = 0, lastMap = 0;
  scene.add(hemi, sun, moon, sun.target);
  scene.fog = new THREE.FogExp2(0xb9d6e8, 0.0001);

  // rain
  const N = 9000, rp = new Float32Array(N * 3), rs = new Float32Array(N);
  const rr = rng(7);
  for (let i = 0; i < N; i++) { rp[i * 3] = rr() * 600 - 300; rp[i * 3 + 1] = rr() * 300; rp[i * 3 + 2] = rr() * 600 - 300; rs[i] = 0.7 + rr() * 0.6; }
  const rg = new THREE.BufferGeometry();
  rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
  rg.setAttribute('aSpeed', new THREE.BufferAttribute(rs, 1));
  const rainU = { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uAmt: { value: 0 }, uCol: { value: new THREE.Color(0xaec3d6) } };
  const rain = new THREE.Points(rg, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: rainU,
    vertexShader: `uniform float uTime; uniform vec3 uCam; uniform float uAmt; attribute float aSpeed; varying float vA;
      void main(){
        vec3 p = position; float id = float(gl_VertexID);
        p.y = mod(p.y - uTime * 140.0 * aSpeed, 300.0);
        p.x += uTime * 6.0;
        vec3 w = vec3(mod(p.x - uCam.x + 300.0, 600.0) - 300.0, p.y, mod(p.z - uCam.z + 300.0, 600.0) - 300.0) + vec3(uCam.x, max(uCam.y - 150.0, 0.0), uCam.z);
        vA = step(fract(id * 0.0371), uAmt);
        vec4 mv = viewMatrix * vec4(w, 1.0);
        gl_PointSize = clamp(1400.0 / max(-mv.z, 1.0), 1.0, 3.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: 'uniform vec3 uCol; varying float vA; void main(){ if (vA < 0.5) discard; gl_FragColor = vec4(uCol, 0.55); }',
  }));
  rain.frustumCulled = false; rain.visible = false; scene.add(rain);

  const st = { t: 18.2, weather: 'clear', flash: 0, nextFlash: 8, wet: 0 };
  const tmpA = new THREE.Color(), tmpB = new THREE.Color();
  const sunDir = new THREE.Vector3();

  function update(dt, clock) {
    const W = WEATHER[st.weather];
    // Real solar geometry for Bhayandar (19.29 N, 72.85 E) instead of a hand-drawn arc.
    // IST is UTC+5:30 on the 82.5 E meridian, so local solar time runs about 38 minutes behind the clock here.
    const solarTime = st.t - (82.5 - 72.85) / 15;
    const H = ((solarTime - 12) * 15) * Math.PI / 180;
    const LATR = 19.29 * Math.PI / 180, DECR = (st.dec === undefined ? -23.1 : st.dec) * Math.PI / 180;
    const sinAlt = Math.sin(LATR) * Math.sin(DECR) + Math.cos(LATR) * Math.cos(DECR) * Math.cos(H);
    const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
    const cosAz = (Math.sin(DECR) - sinAlt * Math.sin(LATR)) / Math.max(1e-6, Math.cos(alt) * Math.cos(LATR));
    let az = Math.acos(Math.max(-1, Math.min(1, cosAz)));
    if (H > 0) az = Math.PI * 2 - az; // afternoon sun is on the western half of the sky
    const el = sinAlt;
    sunDir.set(Math.sin(az) * Math.cos(alt), Math.sin(alt), -Math.cos(az) * Math.cos(alt)).normalize();
    st.sunAlt = alt * 180 / Math.PI; st.sunAz = az * 180 / Math.PI;
    const a = smooth(-0.18, 0.03, el), b = smooth(0.03, 0.45, el);
    const mix3 = (k) => { tmpA.copy(SKY.night[k]).lerp(SKY.dusk[k], a); return tmpA.lerp(SKY.day[k], b); };
    const top = mix3('top').clone(), hor = mix3('hor').clone(), fog = mix3('fog').clone();
    // weather greying scaled by daylight so storms at night stay dark
    const light = Math.max(0.12, a * 0.5 + b * 0.5);
    for (const col of [top, hor, fog]) {
      tmpB.copy(st.weather === 'monsoon' ? MONSOON_GREY : RAIN_GREY).multiplyScalar(light);
      col.lerp(tmpB, W.grey);
    }
    // lightning
    st.flash = Math.max(0, st.flash - dt * 2.6);
    if (st.weather === 'monsoon') {
      st.nextFlash -= dt;
      if (st.nextFlash < 0) { st.flash = 0.9 + Math.random() * 0.5; st.nextFlash = 7 + Math.random() * 12; }
    }
    // late-afternoon sky sits under the 235 ceiling: a hazy sky at 21.7 deg elevation is bright near the
    // horizon but not blown out overhead, and the top of the frame was what pushed p90 past 200
    sky.material.uniforms.uTop.value.copy(top).multiplyScalar(0.88);
    sky.material.uniforms.uHor.value.copy(hor).multiplyScalar(0.95);
    sky.material.uniforms.uSun.value.copy(sunDir);
    sky.material.uniforms.uMoon.value.copy(sunDir).negate();
    sky.material.uniforms.uSunCol.value.setRGB(1, 0.55 + 0.4 * b, 0.25 + 0.6 * b).multiplyScalar(1 - W.grey * 0.85);
    sky.material.uniforms.uFlash.value = st.flash * 0.5;
    sky.position.copy(camera.position);
    stars.position.copy(camera.position);
    stars.material.opacity = Math.max(0, U.night.value - 0.35) * (1 - W.grey);
    scene.fog.color.copy(fog); scene.fog.density = W.fog * (1 + (1 - b) * 0.25) * (st.fogMul || 1);
    scene.background = null;

    U.night.value = 1 - smooth(-0.12, 0.12, el);
    const fp = st.focus || camera.position;
    // shadow frustum tracks the view so texels stay small where the camera is: sharp contact shadows up close,
    // a wider box for overview shots, always centred on what is being looked at
    const viewDist = camera.position.distanceTo(fp);
    const R = Math.min(1100, Math.max(110, viewDist * 0.62));
    if (Math.abs(R - lastR) > lastR * 0.12) { lastR = R; sc.left = -R; sc.right = R; sc.top = R; sc.bottom = -R; sc.updateProjectionMatrix(); }
    if (st.shadowSize && st.shadowSize !== lastMap) { lastMap = st.shadowSize; sun.shadow.mapSize.set(st.shadowSize, st.shadowSize); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
    sun.position.copy(fp).addScaledVector(sunDir, 2500); sun.target.position.copy(fp); sun.target.updateMatrixWorld();
    // Late afternoon: the sun has to dominate so a 21.7 deg elevation actually throws visible 2.5x shadows.
    // The old curve left ambient at ~1.9 and the sun at ~1.1, so shadows only differed from lit ground by 1.3:1.
    sun.intensity = (0.40 + 4.05 * b) * W.sun * (el > -0.05 ? 1 : 0);
    sun.castShadow = !!st.shadows && sun.intensity > 0.4;
    sun.color.setRGB(1, 0.74 + 0.26 * b, 0.56 + 0.44 * b).multiply(new THREE.Color(1, 0.95, 0.92));
    moon.position.copy(camera.position).addScaledVector(sunDir, -3000); moon.target = sun.target;
    moon.intensity = 0.35 * U.night.value * (1 - W.grey * 0.5);
    // Outdoor shadows on a hazy afternoon are lit by the sky, so they read dark blue-grey, never black.
    // Ambient carries the shadow side; the sun only sets the lit-to-shadow ratio.
    hemi.intensity = 1.62 + 0.55 * (a * 0.35 + b * 0.65) * (1 - W.grey * 0.35) + st.flash * 2.2;
    hemi.color.copy(top).lerp(C(0xffffff), 0.55).multiply(new THREE.Color(0.995, 1.00, 1.033));
    hemi.groundColor.copy(hor).multiplyScalar(0.45);

    st.wet += (W.wet - st.wet) * Math.min(1, dt * 0.4);
    rain.visible = W.rain > 0;
    rainU.uTime.value = clock; rainU.uCam.value.copy(camera.position); rainU.uAmt.value = W.rain;
    rainU.uCol.value.copy(U.night.value > 0.6 ? C(0x7f93b0) : C(0xaec3d6));
    const cloudTint = tmpB.copy(C(0xffffff)).lerp(hor, 0.25).multiplyScalar(0.25 + 0.75 * Math.max(0.12, a * 0.3 + b * 0.7)).lerp(MONSOON_GREY, W.grey * 0.8);
    for (const c of clouds) {
      const u = c.userData; u.ox += u.sp * dt * (1 + W.grey);
      const wx = ((u.ox - camera.position.x + 12000) % 24000 + 24000) % 24000 - 12000;
      const wz = ((u.oz - camera.position.z + 12000) % 24000 + 24000) % 24000 - 12000;
      c.position.set(camera.position.x + wx, u.y * (1 - W.grey * 0.35), camera.position.z + wz);
      c.material.color.copy(cloudTint); c.material.opacity = (0.34 + 0.52 * W.grey) * (1 - 0.35 * U.night.value);
    }
    return { el, sunDir, wet: st.wet };
  }
  return { st, update, sunDir, sun, hemi };
}
