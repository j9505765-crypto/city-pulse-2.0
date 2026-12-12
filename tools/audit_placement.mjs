import fs from 'node:fs';
const D = JSON.parse(fs.readFileSync('/tmp/cp2/city.json', 'utf8'));
function ring(f){const p=[];for(let i=0;i<f.length;i+=2)p.push([f[i],f[i+1]]);return p;}
function bbox(p){let a=1e18,b=1e18,c=-1e18,d=-1e18;for(const [x,y] of p){if(x<a)a=x;if(y<b)b=y;if(x>c)c=x;if(y>d)d=y;}return [a,b,c,d];}
function inPoly(x,y,p){let ins=false;for(let i=0,j=p.length-1;i<p.length;j=i++){const [xi,yi]=p[i],[xj,yj]=p[j];if((yi>y)!==(yj>y)&&x<((xj-xi)*(y-yi))/(yj-yi)+xi)ins=!ins;}return ins;}
const creek=[],rivers=[];
for(const [k,f] of D.w) if(k===1) creek.push(ring(f));
for(const f of D.sea) creek.push(ring(f));
for(const [k,f] of D.rv) rivers.push(ring(f));
const mk=(arr)=>arr.map(p=>({p,b:bbox(p)}));
const C=mk(creek), R=mk(rivers);
const roads=D.r.map(([k,br,f])=>({k,p:ring(f),b:null}));
for(const r of roads) r.b=bbox(r.p);
const res={inCreek:[],inRiver:[],fullyOnRoad:[],onRoad:[]};
for(let i=0;i<D.b.length;i++){
  const [, , flat]=D.b[i];
  const n=flat.length/2; let cx=0,cy=0;
  for(let k=0;k<flat.length;k+=2){cx+=flat[k];cy+=flat[k+1];}
  cx/=n;cy/=n;
  for(const w of C){ if(cx<w.b[0]||cx>w.b[2]||cy<w.b[1]||cy>w.b[3])continue; if(inPoly(cx,cy,w.p)){res.inCreek.push(i);break;} }
  for(const w of R){ if(cx<w.b[0]||cx>w.b[2]||cy<w.b[1]||cy>w.b[3])continue; if(inPoly(cx,cy,w.p)){res.inRiver.push(i);break;} }
  let onR=false, fullR=false;
  for(const r of roads){
    let anyOut=false, allIn=true, anyIn=false;
    for(let k=0;k<flat.length;k+=2){
      const x=flat[k],y=flat[k+1];
      if(x<r.b[0]||x>r.b[2]||y<r.b[1]||y>r.b[3]){allIn=false;anyOut=true;continue;}
      const inside=inPoly(x,y,r.p);
      if(inside) anyIn=true; else {allIn=false;anyOut=true;}
    }
    if(anyIn) onR=true;
    if(allIn && anyIn) fullR=true;
  }
  if(onR) res.onRoad.push(i);
  if(fullR) res.fullyOnRoad.push(i);
}
console.log(JSON.stringify({inCreek:res.inCreek.length,inRiver:res.inRiver.length,onRoad:res.onRoad.length,fullyOnRoad:res.fullyOnRoad.length}));
fs.writeFileSync('/tmp/drop.json', JSON.stringify(res));
