// Living City simulation layer for City Pulse.
// Procedural, deterministic, lightweight and geographically anchored to existing map data.
// These are illustrative NPCs/assets, not surveyed individuals or branded vehicle replicas.
import { clone as cloneSkinned } from './SkeletonUtils.js';
export function createLivingCity({ THREE, scene, DATA, BUSSTOPS = [], isTouch = false, GLTFLoader = null }) {
  const rand = (() => { let s = 90421; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
  const clamp = (v,a,b) => Math.max(a,Math.min(b,v));
  const paths = (DATA.r || []).filter(r => r[0] <= 4).map(r => {
    const f=r[2], pts=[]; for(let i=0;i<f.length;i+=2) pts.push([f[i],f[i+1]]);
    let len=0; for(let i=1;i<pts.length;i++) len+=Math.hypot(pts[i][0]-pts[i-1][0],pts[i][1]-pts[i-1][1]);
    return {pts,len,kind:r[0]};
  }).filter(p=>p.len>45);
  const rails=(DATA.tl||[]).map(row=>{
    const f=row, pts=[];
    if(Array.isArray(f)) for(let i=0;i<f.length;i+=2) pts.push([f[i],f[i+1]]);
    let len=0; for(let i=1;i<pts.length;i++) len+=Math.hypot(pts[i][0]-pts[i-1][0],pts[i][1]-pts[i-1][1]);
    return {pts,len};
  }).filter(p=>p.pts.length>1&&p.len>100);
  function at(path,s) {
    let d=((s%path.len)+path.len)%path.len;
    for(let i=1;i<path.pts.length;i++){const a=path.pts[i-1],b=path.pts[i],l=Math.hypot(b[0]-a[0],b[1]-a[1]);if(d<=l||i===path.pts.length-1){const t=l?d/l:0;return{x:a[0]+(b[0]-a[0])*t,y:a[1]+(b[1]-a[1])*t,dx:(b[0]-a[0])/(l||1),dy:(b[1]-a[1])/(l||1)};}d-=l;}
    return{x:0,y:0,dx:1,dy:0};
  }
  let activePaths=[],activeRoadSamples=[];
  function nearestPath(x,y,list) {
    let best=null;
    if(list===activePaths){for(const sample of activeRoadSamples){const d=(sample.q.x-x)**2+(sample.q.y-y)**2;if(!best||d<best.d)best={...sample,d};}}
    else for(const p of list) for(let s=0;s<p.len;s+=Math.max(20,Math.min(45,p.len/30))){const q=at(p,s),d=(q.x-x)**2+(q.y-y)**2;if(!best||d<best.d)best={p,s,q,d};}
    return best;
  }
  const stations=(DATA.pois||[]).filter(p=>p[1]==='station'&&/^(Bhayandar|Mira Road)$/i.test(p[0])).map(p=>({name:p[0],x:p[2],y:p[3]}));
  const crowdZones=[];
  const crowdKinds=['station','marketplace','mall','cinema','hospital','school','bus_station','park','bank','hotel','gym','temple','pharmacy','college','cafe','fuel','police','fire_station','place_of_worship','church','worship','theme_park','hostel'];
  for(const p of [...(DATA.pois||[]),...(DATA.pois2||[])]) if(crowdZones.length<160&&(p[1]!=='station'||/^(Bhayandar|Mira Road)$/i.test(p[0]))&&crowdKinds.includes(p[1])) crowdZones.push({name:p[0],kind:p[1],x:p[2],y:p[3],radius:p[1]==='station'?95:p[1]==='marketplace'?48:p[1]==='school'?34:p[1]==='park'?40:p[1]==='cafe'?16:24});
  for(const [x,y] of BUSSTOPS)crowdZones.push({name:'Bus stop',kind:'bus_stop',x,y,radius:12});
  activePaths=paths.filter(p=>p.kind<=3);
  for(const p of activePaths)for(let s=0;s<p.len;s+=Math.max(20,Math.min(45,p.len/30)))activeRoadSamples.push({p,s,q:at(p,s)});
  // Small public benches at mapped station/park nodes give sitting NPCs a believable anchor.
  const benchGroup=new THREE.Group(), benchSeatMat=new THREE.MeshLambertMaterial({color:0x79563c}), benchMetalMat=new THREE.MeshLambertMaterial({color:0x454b50});
  for(const z of crowdZones.filter(z=>z.kind==='station'||z.kind==='park')) for(let k=0;k<2;k++){
    const g=new THREE.Group(); const seat=new THREE.Mesh(new THREE.BoxGeometry(2.4,.16,.58),benchSeatMat);seat.position.y=.52;g.add(seat);
    const back=new THREE.Mesh(new THREE.BoxGeometry(2.4,.72,.13),benchSeatMat);back.position.set(0,.91,.23);g.add(back);
    for(const x of [-1,1])for(const zz of [-.2,.2]){const leg=new THREE.Mesh(new THREE.BoxGeometry(.12,.52,.12),benchMetalMat);leg.position.set(x,.26,zz);g.add(leg);}
    g.position.set(z.x+(k?13:-13),0,-(z.y+9));g.rotation.y=k?Math.PI:0;benchGroup.add(g);
  }
  scene.add(benchGroup);
  const npcCount=isTouch?250:460, npc=[], zonePathCache=new Map();
  const stationZones=crowdZones.filter(z=>z.kind==='station'), marketZones=crowdZones.filter(z=>['marketplace','mall','cinema','cafe','hotel'].includes(z.kind));
  const skin=[0x9b684d,0xb77e5c,0xd09a75,0x81543e,0xe0b18d];
  const shirts=[0x2364aa,0xd64a3c,0x3c8658,0xe0b83f,0xede7dc,0x7b4c99,0x283846,0xd18b52,0x4e8791,0x9a4d58];
  const bodyGeo=new THREE.CapsuleGeometry(0.19,0.62,3,6);
  const headGeo=new THREE.SphereGeometry(0.145,8,6);
  const legGeo=new THREE.CapsuleGeometry(0.065,0.36,2,5), armGeo=new THREE.CapsuleGeometry(0.055,0.34,2,5), hairGeo=new THREE.SphereGeometry(0.17,7,5);
  const bodyMat=new THREE.MeshLambertMaterial({color:0xffffff}), headMat=new THREE.MeshLambertMaterial({color:0xffffff}), legMat=new THREE.MeshLambertMaterial({color:0xffffff});
  const bodies=new THREE.InstancedMesh(bodyGeo,bodyMat,npcCount), heads=new THREE.InstancedMesh(headGeo,headMat,npcCount), eyes=new THREE.InstancedMesh(new THREE.SphereGeometry(.027,6,5),new THREE.MeshLambertMaterial({color:0xf4eee2}),npcCount*2), pupils=new THREE.InstancedMesh(new THREE.SphereGeometry(.012,5,4),new THREE.MeshLambertMaterial({color:0x17191c}),npcCount*2), legsA=new THREE.InstancedMesh(legGeo,legMat,npcCount), legsB=new THREE.InstancedMesh(legGeo,legMat,npcCount), armsA=new THREE.InstancedMesh(armGeo,legMat,npcCount), armsB=new THREE.InstancedMesh(armGeo,legMat,npcCount), hair=new THREE.InstancedMesh(hairGeo,new THREE.MeshLambertMaterial({color:0x29211d}),npcCount);
  const dummy=new THREE.Object3D(), c=new THREE.Color();
  const ages=['adult','adult','adult','teen','child','elder']; const genders=['woman','man'];
  for(let i=0;i<npcCount;i++){
    const z=(i<Math.ceil(npcCount*.2)&&stationZones.length?stationZones[i%stationZones.length]:i<Math.ceil(npcCount*.4)&&marketZones.length?marketZones[i%marketZones.length]:crowdZones[Math.floor(rand()*Math.max(1,crowdZones.length))])||{x:0,y:0,radius:60,kind:'street'};
    let near=zonePathCache.get(z); if(!near){near=nearestPath(z.x,z.y,activePaths);zonePathCache.set(z,near);}
    const age=ages[Math.floor(rand()*ages.length)], gender=genders[Math.floor(rand()*2)];
    const scale=age==='child'?0.58+rand()*0.12:age==='teen'?0.82+rand()*0.08:age==='elder'?0.86+rand()*0.08:0.92+rand()*0.2;
    let x=z.x+(rand()-.5)*z.radius*2,y=z.y+(rand()-.5)*z.radius*2;
    if(near&&z.kind==='station'){const q=at(near.p,near.s+(rand()-.5)*40);x=q.x+(rand()-.5)*24;y=q.y+(rand()-.5)*24;}
    const p=near?near.p:(activePaths[i%Math.max(1,activePaths.length)]||null);
    const mode=(age==='adult'||age==='elder')&&(z.kind==='park'||z.kind==='station')&&rand()<0.13?'sit':(z.kind==='marketplace'||z.kind==='station')&&rand()<0.1?'talk':rand()<0.22?'idle':'walk';
    if(mode==='sit'){const side=rand()<.5?-13:13;x=z.x+side;y=z.y+9;}
    npc.push({x,y,ox:x,oy:y,scale,age,gender,phase:rand()*6.28,speed:age==='child'?0.8+rand()*0.5:0.45+rand()*0.55,path:p,s:near?near.s:0,mode,idle:mode==='sit'?12+rand()*25:mode==='talk'?3+rand()*7:rand()*5,zone:z});
    dummy.position.set(x,0.98*scale,-y);dummy.scale.set(scale,scale,scale);dummy.rotation.y=rand()*6.28;dummy.updateMatrix();
    bodies.setMatrixAt(i,dummy.matrix);
    dummy.position.y=1.57*scale;dummy.updateMatrix();heads.setMatrixAt(i,dummy.matrix);
    c.set(skin[Math.floor(rand()*skin.length)]);heads.setColorAt(i,c);
    c.set(shirts[Math.floor(rand()*shirts.length)]);bodies.setColorAt(i,c);armsA.setColorAt(i,c);armsB.setColorAt(i,c);
    const hairColor=[0x241b17,0x493326,0x171717,0x68442d][Math.floor(rand()*4)];c.set(hairColor);hair.setColorAt(i,c);
    if(gender==='woman'){dummy.position.set(x,1.67*scale,-y);dummy.scale.set(scale,1.15*scale,scale);}else{dummy.position.set(x,1.72*scale,-y);dummy.scale.set(.92*scale,.72*scale,.92*scale);}dummy.updateMatrix();hair.setMatrixAt(i,dummy.matrix);
    c.set([0x292b30,0x39414d,0x51443c,0x6b6b6b][Math.floor(rand()*4)]);legsA.setColorAt(i,c);legsB.setColorAt(i,c);
  }
  for(const m of [bodies,heads,eyes,pupils,legsA,legsB,armsA,armsB,hair]){m.frustumCulled=false;m.renderOrder=8;m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);scene.add(m);}
  // Animals: compact quadruped silhouettes, individually animated and placed near parks, lanes and markets.
  const animals=[];
  const animalGeo=new THREE.BoxGeometry(0.42,0.38,0.82), animalHead=new THREE.SphereGeometry(0.22,8,6), animalLegGeo=new THREE.BoxGeometry(0.13,0.3,0.15), animalEarGeo=new THREE.ConeGeometry(0.085,0.2,5), animalTailGeo=new THREE.CylinderGeometry(0.035,0.055,0.46,6), animalMat=new THREE.MeshLambertMaterial({color:0xffffff});
  const animalMesh=new THREE.InstancedMesh(animalGeo,animalMat,isTouch?16:34), animalHeads=new THREE.InstancedMesh(animalHead,animalMat,isTouch?16:34), animalLegs=new THREE.InstancedMesh(animalLegGeo,animalMat,(isTouch?16:34)*4), animalEars=new THREE.InstancedMesh(animalEarGeo,animalMat,(isTouch?16:34)*2), animalTails=new THREE.InstancedMesh(animalTailGeo,animalMat,isTouch?16:34);
  const animalN=isTouch?16:34;
  for(let i=0;i<animalN;i++){
    const z=crowdZones[(i*3)%Math.max(1,crowdZones.length)]||{x:0,y:0,radius:70};
    const cat=i%4===0, s=cat?0.58:0.9, x=z.x+(rand()-.5)*z.radius*2,y=z.y+(rand()-.5)*z.radius*2;
    animals.push({x,y,scale:s,cat,phase:rand()*6.28,dx:rand()-.5,dy:rand()-.5,speed:0.2+rand()*0.35});
    c.set(cat?[0x77716a,0xd5c5a6,0x242424][i%3]:[0xb58a62,0x39322c,0xd0b99b,0x777777][i%4]);animalMesh.setColorAt(i,c);animalHeads.setColorAt(i,c);
  }
  for(const m of [animalMesh,animalHeads,animalLegs,animalEars,animalTails]){m.frustumCulled=false;m.renderOrder=8;scene.add(m);}
  // Road traffic: cars, autos, vans and buses are separate proportions, not one repeated cube.
  const vehicleN=isTouch?70:180, vehicles=[];
  const carG=new THREE.BoxGeometry(1.9,1.15,4.25).translate(0,0.55,0), carCabG=new THREE.BoxGeometry(1.55,0.78,2.25).translate(0,0.72,-0.12);
  const autoG=new THREE.BoxGeometry(1.55,1.55,2.65).translate(0,0.78,0), busG=new THREE.BoxGeometry(2.55,3.05,10.5).translate(0,1.6,0), truckG=new THREE.BoxGeometry(2.5,2.2,7.2).translate(0,1.1,0);
  const carMesh=new THREE.InstancedMesh(carG,new THREE.MeshLambertMaterial({color:0xffffff}),vehicleN);
  const cabMesh=new THREE.InstancedMesh(carCabG,new THREE.MeshLambertMaterial({color:0x18232d}),vehicleN);
  const autoMesh=new THREE.InstancedMesh(autoG,new THREE.MeshLambertMaterial({color:0xe8b928}),vehicleN);
  const busMesh=new THREE.InstancedMesh(busG,new THREE.MeshLambertMaterial({color:0xe6e5df}),vehicleN);
  const truckMesh=new THREE.InstancedMesh(truckG,new THREE.MeshLambertMaterial({color:0x8d9ba4}),vehicleN);
  const busWindows=new THREE.InstancedMesh(new THREE.BoxGeometry(2.42,.86,8.4).translate(0,2.25,0),new THREE.MeshLambertMaterial({color:0x203447}),vehicleN);
  const autoWindows=new THREE.InstancedMesh(new THREE.BoxGeometry(1.42,.58,1.75).translate(0,1.08,-.12),new THREE.MeshLambertMaterial({color:0x273b4a}),vehicleN);
  const roadWheels=new THREE.InstancedMesh(new THREE.CylinderGeometry(.34,.34,.2,10).rotateZ(Math.PI/2),new THREE.MeshLambertMaterial({color:0x202225}),vehicleN*6);
  const vehicleColors=[0xf3f1eb,0xc8d1d8,0x2c4054,0xb84235,0x6a8d70,0x202020,0x8b6e9c,0xd8ad45];
  for(let i=0;i<vehicleN;i++){
    const p=activePaths[Math.floor(rand()*Math.max(1,activePaths.length))];
    const type=rand()<0.1?'bus':rand()<0.18?'auto':rand()<0.12?'truck':'car';
    const routeStops=type==='bus'&&p?BUSSTOPS.map(([sx,sy])=>nearestPath(sx,sy,[p])).filter(q=>q&&q.d<85**2).map(q=>q.s).sort((a,b)=>a-b):[];
    vehicles.push({p,s:rand()*(p?.len||1),dir:rand()<.5?1:-1,speed:type==='bus'?5:type==='truck'?7:type==='auto'?8:10,type,routeStops,stopTimer:0});
    c.set(vehicleColors[Math.floor(rand()*vehicleColors.length)]);carMesh.setColorAt(i,c);
  }
  for(const m of [carMesh,cabMesh,autoMesh,busMesh,truckMesh,busWindows,autoWindows,roadWheels]){m.frustumCulled=false;m.renderOrder=7;m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);scene.add(m);}
  // Trains: nine-coach suburban sets with open-looking window bands, seats and sliding door panels.
  const trainSets=[]; let layerVisible=true;
  const coachBodyG=new THREE.BoxGeometry(3.0,0.35,19.5).translate(0,-1.55,0), roofG=new THREE.BoxGeometry(3.0,0.3,19.5).translate(0,1.58,0), lowerWallG=new THREE.BoxGeometry(0.12,1.55,19.5), upperWallG=new THREE.BoxGeometry(0.12,0.72,19.5), windowG=new THREE.BoxGeometry(0.045,1.05,1.55), seatG=new THREE.BoxGeometry(0.65,0.5,1.1), doorG=new THREE.BoxGeometry(0.08,2.15,1.1);
  const coachBodyMat=new THREE.MeshLambertMaterial({color:0xe7e7e3}), windowMat=new THREE.MeshLambertMaterial({color:0x263d54,transparent:true,opacity:0.82}), seatMat=new THREE.MeshLambertMaterial({color:0x244d82}), doorMat=new THREE.MeshLambertMaterial({color:0xd3d6d4});
  const coachCount=Math.max(1,rails.length*2)*12, trainBodies=new THREE.InstancedMesh(coachBodyG,coachBodyMat,coachCount), trainRoofs=new THREE.InstancedMesh(roofG,coachBodyMat,coachCount), trainLowerWalls=new THREE.InstancedMesh(lowerWallG,coachBodyMat,coachCount*2), trainUpperWalls=new THREE.InstancedMesh(upperWallG,coachBodyMat,coachCount*2), trainWindows=new THREE.InstancedMesh(windowG,windowMat,coachCount*12), trainSeats=new THREE.InstancedMesh(seatG,seatMat,coachCount*8), trainDoors=new THREE.InstancedMesh(doorG,doorMat,coachCount*4);
  const trainGlow=new THREE.InstancedMesh(new THREE.BoxGeometry(0.18,0.18,0.18),new THREE.MeshBasicMaterial({color:0xfff2c0}),coachCount), trainWheels=new THREE.InstancedMesh(new THREE.CylinderGeometry(.38,.38,.18,10).rotateZ(Math.PI/2),new THREE.MeshLambertMaterial({color:0x25282b}),coachCount*4);
  const trains=[];
  rails.forEach((p,li)=>{
    for(const dir of [1,-1]) trains.push({p,dir,s:(p.len*(0.18+li*.17+(dir < 0 ? 0.45 : 0)))%p.len,speed:15+li*1.5,phase:rand()*60,stopAt:-1,stopTimer:0,base:trains.length*12});
  });
  let activeTrainCount=trains.length;
  const trainDummy=new THREE.Object3D(); let winIndex=0,seatIndex=0,doorIndex=0;
  for(let ti=0;ti<trains.length;ti++)for(let ci=0;ci<12;ci++){
    const idx=ti*12+ci;
    trainBodies.setColorAt(idx,new THREE.Color(ci===0||ci===8?0xdce5e9:0xe8e8e3));
    // 6 windows on each side, with visible interior seating rows.
    for(const side of [-1,1])for(let w=0;w<6;w++){
      trainDummy.position.set(side*1.505,0.42,-7.7+w*2.65);trainDummy.updateMatrix();trainWindows.setMatrixAt(winIndex++,trainDummy.matrix);
    }
    for(let s=0;s<8;s++){
      trainDummy.position.set((s%2?0.65:-0.65),-0.45,-7.2+Math.floor(s/2)*3.4);trainDummy.updateMatrix();trainSeats.setMatrixAt(seatIndex++,trainDummy.matrix);
    }
    for(const side of [-1,1])for(let d=0;d<2;d++){
      trainDummy.position.set(side*1.53,-0.12,-4.5+d*9);trainDummy.updateMatrix();trainDoors.setMatrixAt(doorIndex++,trainDummy.matrix);
    }
  }
  for(const m of [trainBodies,trainRoofs,trainLowerWalls,trainUpperWalls,trainWindows,trainSeats,trainDoors,trainGlow,trainWheels]){m.frustumCulled=false;m.renderOrder=8;m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);scene.add(m);}
  // Station coordinates are snapped to the closest real rail segment.
  const stops=stations.flatMap(st=>rails.map(p=>{let b=null;for(let s=0;s<p.len;s+=Math.max(5,p.len/180)){const q=at(p,s),d=(q.x-st.x)**2+(q.y-st.y)**2;if(!b||d<b.d)b={p,s,q,d};}return b&&b.d<250**2?b:null;})).filter(Boolean);
  const platformPeople=npc.filter(n=>n.zone.kind==='station').slice(0,Math.min(36,npc.length));
  // distance along the lead train's rail to the Bhayandar platform, used for the deterministic dwell
  let dwellS=-1;
  {
    const bh=stops.filter(st=>st&&st.p===rails[0]).sort((a,b)=>Math.abs(a.q.x-(-241.8))+Math.abs(a.q.y-1679)-Math.abs(b.q.x-(-241.8))-Math.abs(b.q.y-1679))[0];
    if(bh) dwellS=bh.s;
  }
  // Train riders are visible silhouettes behind coach windows.
  const riderBodyGeo=new THREE.CapsuleGeometry(.14,.42,3,6), riderHeadGeo=new THREE.SphereGeometry(.11,7,6), riderBodyMesh=new THREE.InstancedMesh(riderBodyGeo,new THREE.MeshLambertMaterial({color:0xffffff}),coachCount*12), riderHeadMesh=new THREE.InstancedMesh(riderHeadGeo,new THREE.MeshLambertMaterial({color:0xffffff}),coachCount*12);
  riderBodyMesh.frustumCulled=riderHeadMesh.frustumCulled=false;riderBodyMesh.renderOrder=riderHeadMesh.renderOrder=9;scene.add(riderBodyMesh,riderHeadMesh);
  for(let i=0;i<coachCount*12;i++){c.set(shirts[i%shirts.length]);riderBodyMesh.setColorAt(i,c);c.set(skin[i%skin.length]);riderHeadMesh.setColorAt(i,c);}
  const trainRenderMeshes=[trainBodies,trainRoofs,trainLowerWalls,trainUpperWalls,trainWindows,trainSeats,trainDoors,trainGlow,trainWheels], passengerMeshes=[riderBodyMesh,riderHeadMesh];
  let detailedTrainAvailable=false;const detailedRakes=[];const humanActors=[];const animalActors=[];const vehicleActors=[];
  const sharedLoader=GLTFLoader?new GLTFLoader():null;
  const loadOptionalGLB=url=>new Promise(resolve=>{if(!sharedLoader){resolve(null);return;}fetch(url,{method:'HEAD'}).then(res=>{if(!res.ok){resolve(null);return;}sharedLoader.load(url,resolve,undefined,()=>resolve(null));}).catch(()=>resolve(null));});
  if(sharedLoader){
    const vehicleFiles=['car_01','car_02','car_03','auto','bus','truck'];
    Promise.all(vehicleFiles.map(name=>loadOptionalGLB('./assets/living_city/'+name+'.glb'))).then(models=>{
      const templates={};vehicleFiles.forEach((name,i)=>{if(models[i])templates[name]=models[i];});if(!Object.keys(templates).length)return;
      const maxModels=isTouch?3:9;
      for(let i=0;i<Math.min(maxModels,vehicles.length);i++){
        const v=vehicles[i],carKeys=['car_01','car_02','car_03'].filter(k=>templates[k]),key=v.type==='car'?(carKeys.length?carKeys[i%carKeys.length]:null):(templates[v.type]?v.type:null);
        const gltf=key?templates[key]:null;if(!gltf)continue;
        const model=cloneSkinned(gltf.scene),box=new THREE.Box3().setFromObject(model),size=box.getSize(new THREE.Vector3()),length=Math.max(size.x,size.z)||1,target=v.type==='bus'?10.5:v.type==='truck'?7.2:v.type==='auto'?2.65:4.25,scale=target/length;
        model.scale.setScalar(scale);model.position.y=-box.min.y*scale;model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});model.visible=layerVisible;scene.add(model);
        if(v.type==='car'){const TINTS=[0x9aa0a6,0xc8ccd1,0x23272c,0x8a1c22,0x24425f,0xcfc9bd,0x39603a,0x6d2f6e,0xe6e4df,0x15151a];const tint=new THREE.Color(TINTS[i%TINTS.length]);model.traverse(o=>{if(o.isMesh){const mats=Array.isArray(o.material)?o.material:[o.material];o.material=mats.map(m=>{if(!m||!m.color)return m;const mm=m.clone();mm.color=mm.color.clone().lerp(tint,0.55);return mm;});}});}
        v.assetActor={model,scale,minY:box.min.y};vehicleActors.push(v.assetActor);
      }
    });
    loadOptionalGLB('./assets/living_city/western_suburban_rake.glb').then(gltf=>{if(!gltf)return;
      const maxDetailedRakes=isTouch?4:trains.length;
      for(let i=0;i<Math.min(maxDetailedRakes,trains.length);i++){
        const model=gltf.scene.clone(true);model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});model.visible=layerVisible;scene.add(model);
        const doors=[];model.traverse(o=>{if(o.name.startsWith('Door_'))doors.push({obj:o,base:o.position.clone(),side:o.name.includes('_L_')?-1:1});});
        detailedRakes.push({model,train:trains[i],doors});
      }
      detailedTrainAvailable=true;trainRenderMeshes.forEach(m=>m.visible=false);
    });
    const humanFiles=['human_regular_m','human_regular_f','human_teen_m','human_teen_f'];
    Promise.all(humanFiles.map(name=>loadOptionalGLB('./assets/living_city/'+name+'.glb'))).then(models=>{
      const templates={};humanFiles.forEach((name,i)=>{if(models[i])templates[name]=models[i];});
      if(!Object.keys(templates).length)return;
      const maxActors=isTouch?6:18;
      for(let i=0;i<Math.min(maxActors,npc.length);i++){
        const n=npc[i],key=(n.age==='teen'||n.age==='child'?'human_teen_':'human_regular_')+(n.gender==='woman'?'f':'m'),gltf=templates[key]||templates['human_regular_'+(n.gender==='woman'?'f':'m')]||Object.values(templates)[0];if(!gltf.animations||!gltf.animations.length)continue;
        const model=cloneSkinned(gltf.scene),box=new THREE.Box3().setFromObject(model),size=box.getSize(new THREE.Vector3()),scale=1.72*n.scale/(size.y||1);
        model.scale.setScalar(scale);model.position.set(n.x,-box.min.y*scale,-n.y);model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});model.visible=layerVisible;scene.add(model);
        const mixer=gltf.animations.length?new THREE.AnimationMixer(model):null,findClip=re=>gltf.animations.find(c=>re.test(c.name)),clips={walk:findClip(/walk|run/i),idle:findClip(/idle|stand/i),sit:findClip(/sit|bench/i)};
        n.assetActor={model,mixer,scale,minY:box.min.y,clips,current:null,action:null};humanActors.push(n.assetActor);
      }
    });
    Promise.all([loadOptionalGLB('./assets/living_city/dog.glb'),loadOptionalGLB('./assets/living_city/cat.glb')]).then(models=>{
      const templates={dog:models[0],cat:models[1]};if(!templates.dog&&!templates.cat)return;
      const maxActors=isTouch?4:10;
      for(let i=0;i<Math.min(maxActors,animals.length);i++){
        const a=animals[i],gltf=templates[a.cat?'cat':'dog']||templates.dog||templates.cat;if(!gltf||!gltf.animations||!gltf.animations.length)continue;
        const model=cloneSkinned(gltf.scene),box=new THREE.Box3().setFromObject(model),size=box.getSize(new THREE.Vector3()),target=(a.cat ? 0.55 : 0.9)*a.scale,scale=target/(Math.max(size.x,size.y,size.z)||1);
        model.scale.setScalar(scale);model.position.set(a.x,-box.min.y*scale,-a.y);model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});model.visible=layerVisible;scene.add(model);
        const mixer=gltf.animations.length?new THREE.AnimationMixer(model):null,walk=gltf.animations.find(c=>/walk|run/i.test(c.name)),idle=gltf.animations.find(c=>/idle|stand/i.test(c.name));
        a.assetActor={model,mixer,scale,minY:box.min.y,walk,idle,action:null,current:null};animalActors.push(a.assetActor);
      }
    });
  }
  // Walk animation / traffic / train schedule.
  function update(dt, simTime, dayTime=12) {
    const t=simTime||0;
    for(let i=0;i<bodies.count;i++){
      const n=npc[i];n.phase+=dt*(n.mode==='walk'?n.speed*4:0.4);
      if(n.riding){const rt=n.rideTrain, q=at(rt.p,rt.s-n.rideCoach*20.2*rt.dir);n.x=q.x+(n.rideSide||0);n.y=q.y+1.0;n.worldY=0.45;n.rideTime+=dt;if(n.rideTime>34){n.riding=false;n.worldY=0;const destination=stations.length?stations[Math.floor(rand()*stations.length)]:null;n.x=destination?destination.x:q.x;n.y=destination?destination.y:q.y;const exitPath=nearestPath(n.x,n.y,activePaths);if(exitPath){n.path=exitPath.p;n.s=exitPath.s;}n.mode='idle';n.idle=5;}}
      else if(n.mode==='sit'||n.mode==='talk'){n.idle-=dt;if(n.idle<=0){n.mode='walk';n.idle=2+rand()*6;}}
      else if(n.mode==='idle'){n.idle-=dt;if(n.idle<=0){n.mode='walk';n.idle=2+rand()*6;}}
      else if(n.path&&n.path.len>0){n.s+=dt*n.speed*(n.age==='child'?1.1:1);const q=at(n.path,n.s);n.yaw=Math.atan2(q.dx,-q.dy);n.x=q.x+Math.sin(n.phase*.35)*2;n.y=q.y+Math.cos(n.phase*.35)*2;if(n.s>n.path.len-5){n.s=0;n.mode=rand()<.18?'idle':'walk';n.idle=2+rand()*5;}}
      else {n.x+=Math.cos(n.phase)*dt*n.speed;n.y+=Math.sin(n.phase)*dt*n.speed;}
      const yaw=n.yaw??(n.path?Math.atan2(n.path.pts[1][0]-n.path.pts[0][0],n.path.pts[1][1]-n.path.pts[0][1]):0);
      const walking=n.mode==='walk', sitting=n.mode==='sit', bob=walking?Math.abs(Math.sin(n.phase))*0.06:Math.sin(t+n.phase)*0.012;
      if(n.assetActor){const a=n.assetActor;a.model.position.set(n.x,(n.worldY||0)-a.minY*a.scale,-n.y);a.model.rotation.y=yaw;if(a.mixer){const state=sitting?'sit':walking?'walk':'idle',clip=a.clips[state]||a.clips.idle||a.clips.walk;if(clip&&clip!==a.current){if(a.action)a.action.fadeOut(.18);a.action=a.mixer.clipAction(clip);a.action.reset().fadeIn(.18).play();a.current=clip;}a.mixer.update(dt);}dummy.position.set(0,0,0);dummy.scale.set(0,0,0);dummy.updateMatrix();for(const mesh of [bodies,heads,legsA,legsB,armsA,armsB,hair])mesh.setMatrixAt(i,dummy.matrix);for(let e=0;e<2;e++){eyes.setMatrixAt(i*2+e,dummy.matrix);pupils.setMatrixAt(i*2+e,dummy.matrix);}continue;}
      dummy.position.set(n.x,(n.worldY||0)+(sitting?0.82:0.98)*n.scale+bob,-n.y);dummy.rotation.set(0,yaw,0);dummy.scale.set(n.scale,n.scale,n.scale);dummy.updateMatrix();bodies.setMatrixAt(i,dummy.matrix);
      dummy.position.set(n.x,(n.worldY||0)+(sitting?1.36:1.58)*n.scale+bob,-n.y);dummy.updateMatrix();heads.setMatrixAt(i,dummy.matrix);
      if(n.gender==='woman'){dummy.position.set(n.x,(n.worldY||0)+(sitting?1.44:1.67)*n.scale+bob,-n.y);dummy.scale.set(n.scale,1.15*n.scale,n.scale);}else{dummy.position.set(n.x,(n.worldY||0)+1.72*n.scale+bob,-n.y);dummy.scale.set(.92*n.scale,.72*n.scale,.92*n.scale);}dummy.updateMatrix();hair.setMatrixAt(i,dummy.matrix);dummy.scale.set(1,1,1);
      dummy.position.set(n.x,(n.worldY||0)+1.61*n.scale+bob,-n.y);dummy.rotation.set(0,yaw,0);dummy.scale.set(n.scale,n.scale,n.scale);dummy.updateMatrix();for(let e=0;e<2;e++){const localEye=new THREE.Matrix4().makeTranslation(e?0.055:-0.055,0,.13),localPupil=new THREE.Matrix4().makeTranslation(e?0.055:-0.055,0,.155);eyes.setMatrixAt(i*2+e,dummy.matrix.clone().multiply(localEye));pupils.setMatrixAt(i*2+e,dummy.matrix.clone().multiply(localPupil));}
      const swing=walking?Math.sin(n.phase)*0.32:0, gesture=n.mode==='talk'?Math.sin(t*3+n.phase)*0.55:walking?swing*.45:0;
      dummy.position.set(n.x+Math.sin(swing)*.16,(n.worldY||0)+(sitting ? 0.34 : 0.42)*n.scale,-n.y+(sitting ? 0.22 : Math.cos(swing)*0.1));dummy.rotation.set(sitting?1.12:swing, yaw, 0);dummy.updateMatrix();legsA.setMatrixAt(i,dummy.matrix);
      dummy.position.set(n.x-Math.sin(swing)*.16,(n.worldY||0)+(sitting ? 0.34 : 0.42)*n.scale,-n.y+(sitting ? 0.22 : -Math.cos(swing)*0.1));dummy.rotation.set(sitting?1.12:-swing,yaw,0);dummy.updateMatrix();legsB.setMatrixAt(i,dummy.matrix);
      dummy.position.set(n.x+.2*n.scale,(n.worldY||0)+.91*n.scale,-n.y);dummy.rotation.set(gesture,yaw,0);dummy.updateMatrix();armsA.setMatrixAt(i,dummy.matrix);
      dummy.position.set(n.x-.2*n.scale,(n.worldY||0)+.91*n.scale,-n.y);dummy.rotation.set(-gesture,yaw,0);dummy.updateMatrix();armsB.setMatrixAt(i,dummy.matrix);
    }
    for(const m of [bodies,heads,eyes,pupils,legsA,legsB,armsA,armsB,hair])m.instanceMatrix.needsUpdate=true;
    for(let i=0;i<animalMesh.count;i++){
      const a=animals[i];a.phase+=dt*a.speed; if(Math.sin(a.phase*.13)>0.995){a.dx=rand()-.5;a.dy=rand()-.5;}
      a.x+=a.dx*dt*a.speed*2;a.y+=a.dy*dt*a.speed*2;
      if(a.assetActor){const m=a.assetActor;m.model.position.set(a.x,-m.minY*m.scale,-a.y);m.model.rotation.y=Math.atan2(a.dx,-a.dy);if(m.mixer){const clip=m.walk||m.idle;if(clip&&clip!==m.current){if(m.action)m.action.fadeOut(.15);m.action=m.mixer.clipAction(clip);m.action.reset().fadeIn(.15).play();m.current=clip;}m.mixer.update(dt);}dummy.position.set(0,0,0);dummy.scale.set(0,0,0);dummy.updateMatrix();animalMesh.setMatrixAt(i,dummy.matrix);animalHeads.setMatrixAt(i,dummy.matrix);for(let k=0;k<4;k++)animalLegs.setMatrixAt(i*4+k,dummy.matrix);for(let k=0;k<2;k++)animalEars.setMatrixAt(i*2+k,dummy.matrix);animalTails.setMatrixAt(i,dummy.matrix);continue;}
      dummy.position.set(a.x,.28*a.scale+Math.abs(Math.sin(a.phase))*0.04,-a.y);dummy.rotation.set(0,Math.atan2(a.dx,a.dy),0);dummy.scale.set(a.scale,a.scale,a.scale);dummy.updateMatrix();animalMesh.setMatrixAt(i,dummy.matrix);
      dummy.position.set(a.x,.43*a.scale,-a.y-.39*a.scale);dummy.updateMatrix();animalHeads.setMatrixAt(i,dummy.matrix);
      for(let leg=0;leg<4;leg++){dummy.position.set(a.x+(leg % 2 ? 0.13 : -0.13)*a.scale,.05*a.scale+Math.abs(Math.sin(a.phase+leg))*0.035,-a.y+(leg<2?-.25:.25)*a.scale);dummy.scale.set(a.scale,a.scale,a.scale);dummy.rotation.set(0,Math.atan2(a.dx,a.dy),0);dummy.updateMatrix();animalLegs.setMatrixAt(i*4+leg,dummy.matrix);}
      for(let ear=0;ear<2;ear++){dummy.position.set(a.x+(ear ? 0.12 : -0.12)*a.scale,.62*a.scale,-a.y-.48*a.scale);dummy.scale.set(a.cat ? 0.9 : 0.55,a.cat ? 1.1 : 0.65,a.cat ? 0.9 : 0.55);dummy.updateMatrix();animalEars.setMatrixAt(i*2+ear,dummy.matrix);}
      dummy.position.set(a.x,.45*a.scale,-a.y+.43*a.scale);dummy.rotation.set(Math.PI*.38,Math.atan2(a.dx,a.dy),Math.sin(a.phase)*.2);dummy.scale.set(a.scale,a.scale,a.scale);dummy.updateMatrix();animalTails.setMatrixAt(i,dummy.matrix);
    }
    for(const m of [animalMesh,animalHeads,animalLegs,animalEars,animalTails])m.instanceMatrix.needsUpdate=true;
    const vis={car:0,auto:0,bus:0,truck:0};
    for(let i=0;i<carMesh.count;i++){
      const v=vehicles[i]; if(!v||!v.p)continue;
      if(v.type==='bus'&&v.stopTimer>0)v.stopTimer-=dt;
      else if(v.type==='bus'&&v.routeStops.length){const ahead=v.dir>0?v.routeStops.find(x=>x>=v.s)??v.routeStops[0]:[...v.routeStops].reverse().find(x=>x<=v.s)??v.routeStops[v.routeStops.length-1],distance=v.dir>0?(ahead-v.s+v.p.len)%v.p.len:(v.s-ahead+v.p.len)%v.p.len;if(distance<13&&ahead!==v.lastStop){v.s=ahead;v.lastStop=ahead;v.stopTimer=6+rand()*8;}else{v.s=(v.s+v.speed*dt*v.dir)%v.p.len;if(v.s<0)v.s+=v.p.len;if(distance>30)v.lastStop=null;}}
      else{v.s=(v.s+v.speed*dt*v.dir)%v.p.len;if(v.s<0)v.s+=v.p.len;}
      const q=at(v.p,v.s),yaw=Math.atan2(q.dx,-q.dy);
      if(v.assetActor){const a=v.assetActor;a.model.position.set(q.x,-a.minY*a.scale,-q.y);a.model.rotation.y=yaw;dummy.position.set(0,0,0);dummy.scale.set(0,0,0);dummy.updateMatrix();for(const mesh of [carMesh,cabMesh,autoMesh,busMesh,truckMesh,busWindows,autoWindows])mesh.setMatrixAt(i,dummy.matrix);for(let wi=0;wi<6;wi++)roadWheels.setMatrixAt(i*6+wi,dummy.matrix);continue;}
      dummy.position.set(q.x,.2,-q.y);dummy.rotation.set(0,yaw,0);dummy.scale.set(1,1,1);dummy.updateMatrix();const vehicleM=dummy.matrix.clone();
      const set=(mesh,scale)=>{dummy.scale.set(...scale);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix);};
      set(carMesh,v.type==='car'?[1,1,1]:[0,0,0]);set(cabMesh,v.type==='car'?[1,1,1]:[0,0,0]);
      set(autoMesh,v.type==='auto'?[1,1,1]:[0,0,0]);
      set(busMesh,v.type==='bus'?[1,1,1]:[0,0,0]);
      set(truckMesh,v.type==='truck'?[1,1,1]:[0,0,0]);
      set(busWindows,v.type==='bus'?[1,1,1]:[0,0,0]);set(autoWindows,v.type==='auto'?[1,1,1]:[0,0,0]);
      const wheelScale=v.type==='bus'||v.type==='truck'?1.25:v.type==='auto' ? 0.78 : 1;
      const wp=v.type==='bus'||v.type==='truck'?[[1.1,-3.7],[-1.1,-3.7],[1.1,0],[-1.1,0],[1.1,3.7],[-1.1,3.7]]:v.type==='auto'?[[0,.9],[.62,-.55],[-.62,-.55]]:[[.82,-1.3],[-.82,-1.3],[.82,1.3],[-.82,1.3]];
      for(let wi=0;wi<6;wi++){const p=wp[wi]||[0,0],wm=vehicleM.clone().multiply(new THREE.Matrix4().makeTranslation(p[0],.2,p[1]));if(wi>=wp.length)wm.multiply(new THREE.Matrix4().makeScale(0,0,0));else wm.multiply(new THREE.Matrix4().makeScale(wheelScale,wheelScale,wheelScale));roadWheels.setMatrixAt(i*6+wi,wm);}
      vis[v.type]++;
    }
    for(const m of [carMesh,cabMesh,autoMesh,busMesh,truckMesh,busWindows,autoWindows,roadWheels])m.instanceMatrix.needsUpdate=true;
    const counts={car:0,auto:0,bus:0,truck:0};
    vehicles.forEach(v=>{if(v)counts[v.type]++;});
    if(!detailedTrainAvailable)for(const m of trainRenderMeshes)m.visible=true;
    for(let ti=0;ti<activeTrainCount;ti++){
      const tr=trains[ti];
      const near=stops.filter(s=>s.p===tr.p).map(s=>({s,d:Math.abs(s.s-tr.s)})).sort((a,b)=>a.d-b.d)[0];
      // The lead train keeps a dwell at Bhayandar that is a function of the clock, not of when the page
      // loaded: a 3 minute cycle where it stands at the platform for the first 62 seconds, then runs on and
      // wraps. Deterministic, so at any given time of day you can say exactly where it is.
      if(ti===0&&dwellS>=0){
        const CYC=180,HOLD=62,phase=((dayTime*3600)%CYC+CYC)%CYC;
        if(phase<HOLD){tr.s=dwellS;tr.stopTimer=Math.max(tr.stopTimer,0.5);}
        else {tr.s=(dwellS+(phase-HOLD)*15)%tr.p.len;tr.stopTimer=0;}
        tr.stopAt=dwellS;
      } else if(tr.stopTimer>0)tr.stopTimer-=dt;
      else if(near&&near.d<20&&tr.stopAt!==near.s){tr.s=near.s;tr.stopAt=near.s;tr.stopTimer=18+rand()*8;}
      else {tr.s+=tr.speed*dt*tr.dir;if(tr.s>tr.p.len-30){tr.s=0;tr.stopAt=-1;}if(tr.s<0)tr.s=tr.p.len; if(tr.stopTimer<=0&&near&&near.d>90)tr.stopAt=-1;}
      for(let ci=0;ci<12;ci++){
        const s=tr.s-ci*20.4*tr.dir,q=at(tr.p,s),yaw=Math.atan2(q.dx*tr.dir,-q.dy*tr.dir),idx=tr.base+ci;
        dummy.position.set(q.x,2.0,-q.y);dummy.rotation.set(0,yaw,0);dummy.scale.set(1,1,1);dummy.updateMatrix();trainBodies.setMatrixAt(idx,dummy.matrix);
        // windows, seats and door panels use the same coach transform with side offsets
        const coachM=dummy.matrix.clone();trainRoofs.setMatrixAt(idx,coachM);for(let w=0;w<4;w++){const wm=coachM.clone().multiply(new THREE.Matrix4().makeTranslation(w%2?1.12:-1.12,-1.58,w<2?-6.6:6.6));trainWheels.setMatrixAt(idx*4+w,wm);}for(let side=0;side<2;side++){const x=side===0?-1.46:1.46;const low=coachM.clone().multiply(new THREE.Matrix4().makeTranslation(x,-.95,0));const high=coachM.clone().multiply(new THREE.Matrix4().makeTranslation(x,1.35,0));trainLowerWalls.setMatrixAt(idx*2+side,low);trainUpperWalls.setMatrixAt(idx*2+side,high);}const apply=(mesh,base,count,offset)=>{for(let j=0;j<count;j++){const local=new THREE.Matrix4().makeTranslation(offset(j).x,offset(j).y,offset(j).z);mesh.setMatrixAt(base+j,coachM.clone().multiply(local));}};
        apply(trainWindows,idx*12,12,j=>({x:(j<6?-1:1)*1.505,y:.42,z:-7.7+(j%6)*2.65}));
        apply(trainSeats,idx*8,8,j=>({x:(j%2?0.65:-0.65),y:-.45,z:-7.2+Math.floor(j/2)*3.4}));
        apply(trainDoors,idx*4,4,j=>({x:(j<2?-1:1)*1.53,y:-.12,z:-4.5+(j%2)*9+(tr.stopTimer>0?(j%2?0.6:-0.6):0)}));
        for(let j=0;j<12;j++){const seated=j<8,x=seated?(j%2?0.65:-0.65):(j%2?0.45:-0.45),z=seated?-7.2+Math.floor(j/2)*3.4:[-6.7,-2.2,2.2,6.7][j-8],bodyLocal=new THREE.Matrix4().makeTranslation(x,seated?-.12:.22,z),headLocal=new THREE.Matrix4().makeTranslation(x,seated ? 0.42 : 0.92,z);riderBodyMesh.setMatrixAt(idx*12+j,coachM.clone().multiply(bodyLocal));riderHeadMesh.setMatrixAt(idx*12+j,coachM.clone().multiply(headLocal));}
        if(ci===0){trainGlow.setMatrixAt(tr.base+ci,dummy.matrix);}
      }
    }
    for(const m of [...trainRenderMeshes,...passengerMeshes])m.instanceMatrix.needsUpdate=true;
    if(detailedTrainAvailable){
      detailedRakes.forEach((entry,i)=>{const tr=entry.train;entry.model.visible=i<activeTrainCount;if(i>=activeTrainCount)return;const q=at(tr.p,tr.s-5.5*20.4*tr.dir);entry.model.position.set(q.x,0.02,-q.y);entry.model.rotation.set(0,Math.atan2(q.dx*tr.dir,-q.dy*tr.dir),0);entry.doors.forEach(d=>{d.obj.position.z=d.base.z+(tr.stopTimer>0?d.side*.48:0);});});
    }
    // Boarding crowd: station pedestrians cluster at platforms during dwell, then disperse after departure.
    platformPeople.forEach((n,i)=>{const tr=trains[i%Math.max(1,activeTrainCount)];if(!tr||!stops.length||n.riding)return;const st=stops.filter(s=>s.p===tr.p).sort((a,b)=>Math.abs(a.s-tr.s)-Math.abs(b.s-tr.s))[0];if(!st)return;const q=at(st.p,st.s+((i%5)-2)*5);if(tr.stopTimer>0){n.x+=(q.x-n.x)*Math.min(1,dt*.45);n.y+=(q.y+14-n.y)*Math.min(1,dt*.45);n.boardTimer=(n.boardTimer||0)+dt;if(n.boardTimer>6){n.riding=true;n.rideTrain=tr;n.rideCoach=i%12;n.rideSide=(i%2?0.45:-0.45);n.rideTime=0;n.boardTimer=0;}} });
  }
  let lastQ = 'high', hourFactor = 1;
  // Bhayandar is a commuter station: heavy 06-11 and 17-21:30, quiet mid-afternoon, near empty at night.
  function hourWeight(h) {
    if (h < 5.5) return 0.22;
    if (h < 6.5) return 0.45;
    if (h < 11) return 1.0;
    if (h < 16) return 0.6;
    if (h < 21.5) return 1.0;
    if (h < 23) return 0.5;
    return 0.28;
  }
  function setHour(h) {
    const w = hourWeight(((h % 24) + 24) % 24);
    if (Math.abs(w - hourFactor) < 0.06) return;
    hourFactor = w;
    applyCounts();
  }
  function applyCounts() {
    const q = lastQ;
    const cfg = ({low:{people:Math.min(npcCount,isTouch?55:85),animals:Math.min(animalN,8),vehicles:Math.min(vehicleN,18),trains:2},med:{people:Math.min(npcCount,isTouch?110:190),animals:Math.min(animalN,16),vehicles:Math.min(vehicleN,42),trains:Math.min(4,trains.length)},high:{people:npcCount,animals:animalN,vehicles:vehicleN,trains:trains.length}}[q]||{people:npcCount,animals:animalN,vehicles:vehicleN,trains:trains.length});
    const people = Math.max(6, Math.round(cfg.people * hourFactor));
    const animals = Math.max(2, Math.round(cfg.animals * (0.5 + 0.5 * hourFactor)));
    const vehicles = Math.max(4, Math.round(cfg.vehicles * hourFactor));
    bodies.count=heads.count=legsA.count=legsB.count=armsA.count=armsB.count=hair.count=people;eyes.count=pupils.count=people*2;
    animalMesh.count=animalHeads.count=animalTails.count=animals;animalLegs.count=animals*4;animalEars.count=animals*2;
    carMesh.count=cabMesh.count=autoMesh.count=busMesh.count=truckMesh.count=busWindows.count=autoWindows.count=vehicles;roadWheels.count=vehicles*6;
    activeTrainCount=Math.min(cfg.trains,trains.length,detailedTrainAvailable?detailedRakes.length:trains.length);trainBodies.count=trainRoofs.count=activeTrainCount*12;trainLowerWalls.count=trainUpperWalls.count=activeTrainCount*24;trainWindows.count=activeTrainCount*144;trainSeats.count=activeTrainCount*96;trainDoors.count=activeTrainCount*48;trainGlow.count=activeTrainCount*12;trainWheels.count=activeTrainCount*48;riderBodyMesh.count=riderHeadMesh.count=activeTrainCount*144;
  }
  function setQuality(q='high'){ lastQ = q; applyCounts(); }
  setQuality(isTouch?'med':'high');
  function setVisible(visible){layerVisible=visible;for(const o of [benchGroup,bodies,heads,eyes,pupils,legsA,legsB,armsA,armsB,hair,animalMesh,animalHeads,animalLegs,animalEars,animalTails,carMesh,cabMesh,autoMesh,busMesh,truckMesh,busWindows,autoWindows,roadWheels,...passengerMeshes])o.visible=visible;for(const o of trainRenderMeshes)o.visible=visible&&!detailedTrainAvailable;for(const a of [...humanActors,...animalActors,...vehicleActors])a.model.visible=visible;for(const a of detailedRakes)a.model.visible=visible;}
  return {update,setQuality,setHour,setVisible,stats:()=>({pedestrians:bodies.count,animals:animalMesh.count,vehicles:carMesh.count,trains:activeTrainCount,stops:stops.length,detailedTrain:detailedTrainAvailable,animatedHumans:humanActors.length,animatedAnimals:animalActors.length,detailedVehicles:vehicleActors.length})};
}
