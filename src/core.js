// SPDX-License-Identifier: GPL-3.0-or-later
// Protocol core: no DOM, no dependencies. `io` is {send(bytes63), recv(ms)->Uint8Array|null}.
for(const m of DATA.models){m.layers=m.layers.map(i=>DATA.layers[i]);m.modes=DATA.modes[m.modes]}
const COLORS=["rainbow","red","green","blue","yellow","magenta","cyan","white"];
// Returns a safe copy of saved settings: anything missing, mistyped or out of range is replaced
// by the value in `base`. Used for files the user loads and for settings kept by the browser.
function cleanProfile(j,base){
  const o=JSON.parse(JSON.stringify(base));if(!j||typeof j!=="object")return o;
  const obj=v=>v&&typeof v==="object"&&!Array.isArray(v),idx=k=>/^\d{1,3}$/.test(k)&&+k<126,
    num=(v,lo,hi,d)=>(typeof v==="number"||typeof v==="string")&&v!==""&&+v>=lo&&+v<=hi?+v:d;
  for(const k of["ap","down","up"])if(obj(j[k]))for(const i in j[k])if(idx(i)){const v=num(j[k][i],0,4,null);if(v!==null)o[k][i]=v}
  for(const k of["rapid","turbo","lw","rdtOn","pairsSent"])if(k in j)o[k]=+!!j[k];
  if(typeof j.mode==="string")o.mode=j.mode.slice(0,40);
  o.color=Math.round(num(j.color,0,7,o.color));o.bright=Math.round(num(j.bright,0,9,o.bright));o.speed=Math.round(num(j.speed,0,9,o.speed));
  if([0,1,2,255].includes(j.match))o.match=j.match;
  if(obj(j.paint))for(const i in j.paint)if(idx(i)&&/^[0-9a-f]{6}$/i.test(j.paint[i]))o.paint[i]=j.paint[i].toLowerCase();
  if(Array.isArray(j.remap))j.remap.slice(0,3).forEach((L,n)=>{if(obj(L))for(const i in L)if(idx(i)&&typeof L[i]==="string"&&Object.hasOwn(DATA.targets,L[i]))o.remap[n][i]=L[i]});
  const pr=a=>Array.isArray(a)?a.filter(p=>Array.isArray(p)&&p.length===2&&p.every(x=>Number.isInteger(x)&&x>=0&&x<126)&&p[0]!==p[1]).slice(0,5).map(p=>[p[0],p[1]]):[];
  o.pairs=pr(j.pairs);o.rdtPairs=pr(j.rdtPairs);
  if(Array.isArray(j.knob))o.knob=o.knob.map((_,i)=>typeof j.knob[i]==="string"&&Object.hasOwn(DATA.targets,j.knob[i])?j.knob[i]:null);
  if(obj(j.strip))o.strip={mode:Math.round(num(j.strip.mode,0,4,0)),color:Math.round(num(j.strip.color,0,6,0)),bright:Math.round(num(j.strip.bright,0,9,9)),speed:Math.round(num(j.strip.speed,0,9,5))};
  return o
}
class Board{
  constructor(io){this.io=io}
  async xfer(p,ms=2000){
    if(p[0]===0xF9)throw Error("Firmware commands are never sent by this tool.");
    const b=new Uint8Array(63),end=Date.now()+ms;b.set(p);
    // a transport may do the send and the wait for the matching reply in one step
    if(this.io.xfer){const r=await this.io.xfer(b,ms);if(r)return r}
    else for(await this.io.send(b);;){const left=end-Date.now();if(left<=0)break;
      const r=await this.io.recv(left);if(r&&r[0]===p[0])return r}
    throw Error("The keyboard did not answer (command 0x"+p[0].toString(16)+"). Check the cable, then press Connect keyboard again.")
  }
  async identify(pick){
    const r=await this.xfer([0xA0,2]);
    if(r.length<33||r[1]!==2)throw Error("The keyboard sent an unexpected answer. Unplug it, plug it back in and try again.");
    const id=[r[4],r[5],r[6]],c=DATA.models.filter(m=>m.ids.some(i=>i+""==id+""));
    if(!c.length)throw Error("Unknown keyboard, id bytes "+id);
    this.m=c.find(m=>m.name===pick)||c[0];this.choices=c.map(m=>m.name);
    this.fw=Number(""+r[8]+r[7]);this.id=r;
    const t=this.m.thr;
    this.mode=t==="new"?"new":(t!==null&&this.fw>=t?"hp":"lo");
    this.apMax=this.mode==="hp"?2:3.3;this.rtMax=this.mode==="hp"?2:3.1;
    this.step=this.mode==="lo"?.1:.01;
    this.turbo=r[15];this.rapid=r[16];
    const adv=this.mode==="new",x60=this.m.name==="X60";
    this.rdt=+!!r[18];this.lw=+!!r[19];this.match=adv&&r[30]?r[31]:255;this.slot=adv?r[20]:0;
    this.canPull=adv&&(x60||this.fw>=33);this.canMatch=adv&&(x60||this.fw>=37);
    this.canLw=adv||(this.m.rtp!=null&&this.fw>=this.m.rtp);
    this.canKnob=adv&&!x60&&this.fw>=63;this.canStrip=x60;this.canSlots=adv&&this.fw>=(x60?19:81);
    return this
  }
  // kind: 1 actuation point, 4 rapid-trigger downstroke, 5 upstroke. v: 126 values in mm.
  async table(kind,v){
    const lo=kind===1?.2:0,hi=kind===1?this.apMax:this.rtMax,q=x=>Math.min(hi,Math.max(lo,+x||0));
    if(this.mode==="new")for(let c=0;c<5;c++){
      const p=[0xFD,kind,c];
      for(let i=c*30;i<Math.min(126,c*30+30);i++){const n=Math.round(q(v[i])*200);p.push(n&255,n>>8)}
      await this.xfer(p)}
    else{const s=this.mode==="hp"?100:10;
      for(let c=0;c<3;c++)await this.xfer([0xB6,kind,0,c,...Array.from(v.slice(c*59,c*59+59),x=>Math.round(q(x)*s))])}
  }
  async common(turbo,rapid){
    await this.xfer([0xB5,0,30,1,0,0,1,+!!turbo,+!!rapid,0,this.lw|this.rdt<<1,+(this.match!==255)]);
    this.turbo=+!!turbo;this.rapid=+!!rapid
  }
  // Newer models only: read a table back. kind as in table(). Returns 126 values in mm.
  async readTable(kind){
    const b=new Uint8Array(63),want={1:8,4:10,5:11}[kind],out=[];
    b.set([0xFD,7,{1:1,4:3,5:4}[kind]]);await this.io.send(b);
    const end=Date.now()+3000;
    while(out.length<126){const left=end-Date.now();if(left<=0)throw Error("Keyboard did not send its settings");
      const r=await this.io.recv(left);
      if(r&&r[0]===0xFD&&r[1]===want)for(let i=3;i+1<63;i+=2)out.push((r[i]|r[i+1]<<8)/200)}
    return out.slice(0,126)
  }
  // Key pairs. lw: last-key-wins pairs, rdt: dual-trigger pairs, each [[keyA,keyB],...] (max 5).
  // Newer models store them directly. Older models encode them in the normal key layer plus
  // small macros, so the remap layers (over) are sent again here; rdt wins if both are on.
  async pairs(lw,rdt,lwOn,rdtOn,over,rapid){
    this.lw=+!!lwOn;this.rdt=+!!rdtOn;lw=lw.slice(0,5);rdt=rdt.slice(0,5);
    if(this.mode==="new"){
      await this.xfer([0xFC,10,this.lw|this.rdt<<1]);
      await this.xfer([0xFC,1,0,lw.length,...lw.flatMap(p=>[p[0],p[1],0,0])]);
      await this.xfer([0xFC,3,rdt.length,...rdt.flatMap(p=>[p[0],p[1],50,0,44,1,0,0])]);
      return}
    const HOT={1:224,2:225,4:226,8:227,16:228,32:229,64:230},t4={},mac={};let n=1,g=0;
    const code=i=>{const o=over&&over[0]&&over[0][i],k=(o&&DATA.targets[o])||this.m.layers[0][i];return k?(k[2]===1?HOT[k[1]]||k[1]:k[1]):0};
    if(this.rdt)for(const[a,b]of rdt){const m=mac[b]||(mac[b]={n:n++,g:g++});t4[a]=[m.n,m.g,0];m.code=code(b)}
    else if(this.lw)for(const[a,b]of lw){t4[a]=[0,g,0];t4[b]=[0,g,1];g++}
    await this.remap(over,t4,rapid);
    if(!Object.keys(t4).length)return;
    await this.xfer([0xAA,0,1]);
    for(const m of Object.values(mac)){
      await this.xfer([0xA7,m.n,0,43,1]);
      const p=new Uint8Array(63);p.set([0xA8,m.n,1,1,1,38,1]);p.set([2,m.code,1,0,109,3,m.code],37);await this.xfer(p)}
  }
  // Newer models only: read stored pairs back. Layout follows the original's reader (count in
  // byte 2 for last-key-wins and byte 3 for dual-trigger, key indexes at bytes 5 and 6 of each
  // entry). Returns {lw,rdt}; a list is null when the keyboard sent nothing for it.
  async readPairs(){
    const ask=async(req,want)=>{const b=new Uint8Array(63);b.set([0xFC,req]);await this.io.send(b);
      const end=Date.now()+1200;
      for(;;){const left=end-Date.now();if(left<=0)return null;const r=await this.io.recv(left);if(r&&r[0]===0xFC&&r[1]===want)return r}};
    const out={lw:null,rdt:null};let r=await ask(5,6);
    // the keyboard lists each pair in both directions, so reversed repeats are dropped
    if(r){out.lw=[];for(let e=4;e<(r[2]+1)*4&&r[2];e+=4){const m=r[e+1],t=r[e+2];if(!out.lw.some(p=>p[0]===t&&p[1]===m||p[0]===m&&p[1]===t))out.lw.push([m,t])}}
    r=await ask(7,8);
    if(r){out.rdt=[];for(let e=4;e<r[3]*8;e+=8)out.rdt.push([r[e+1],r[e+2]])}
    return out
  }
  // Knob (A75 Ultra / Master): six actions, each a target name from DATA.targets or null.
  // Order: turn right, turn left, press, release, press and turn right, press and turn left.
  async knob(list){
    for(let i=0;i<6;i++){const k=list[i]&&DATA.targets[list[i]],p=[0xC1,3,i+1,k?1:0,0,0,0,0];
      if(k){p[5]=k[0];if(k[2]===0)p[7]=k[1];else if(k[2]<3)p[6]=k[1]}
      await this.xfer(p)}
  }
  // Light strip (X60). mode 0 off, 1 marquee, 2 neon, 3 solid, 4 breathing; color 0..6.
  async strip(mode,bright,speed,color){await this.xfer([0xC2,32,mode,bright,speed,color])}
  // On-board profile slots (newer models): count 1..5, slot is 0-based.
  async slotCount(){const r=await this.xfer([0xA2,0]);return Math.max(1,Math.min(5,r[1]||1))}
  // Change how many slots are in use, the way the original did it: a removed slot is deleted
  // explicitly (highest first), a new slot becomes the current one, then the count is stored.
  async setSlotCount(old,n){
    if(n<old){for(let c=old-1;c>=n;c--)await this.post([0xAB,c]);await this.useSlot(Math.min(this.slot,n-1),n)}
    else if(n>old)await this.useSlot(n-1,n);
    await this.xfer([0xA2,n])
  }
  // Send a command whose reply code is unknown: wait briefly for any answer, never fail.
  async post(p,ms=600){const b=new Uint8Array(63);b.set(p);await this.io.send(b);await this.io.recv(ms)}
  async useSlot(i,count){await this.xfer([0xFB,5,i,...Array.from({length:count},(_,k)=>k)]);this.slot=i}
  // Newer models only: rapid-trigger tuning preset. 0 standard, 1 competitive, 2 hardcore, 255 off.
  async matchMode(mode){this.match=mode;await this.xfer([0xFD,12,mode])}
  async led(modeId,speed,bright,color){await this.xfer([0xAE,1,0,0,modeId,speed,bright,color])}
  // colors: {keyIndex:"rrggbb"}; keys without an entry are sent as black.
  async paint(colors,turbo,bright){
    const keys=this.m.vis.flat().map(k=>k[0]);
    for(let c=0;c<this.m.chunks;c++){
      const p=[0xAE,1,+!!turbo,0,this.m.custom,6,bright,255];
      for(const k of keys.slice(c*13,c*13+13)){const h=/^[0-9a-f]{6}$/i.test(colors[k])?colors[k]:"000000";
        p.push(128+k,parseInt(h.slice(0,2),16),parseInt(h.slice(2,4),16),parseInt(h.slice(4,6),16))}
      p.push(255);await this.xfer(p)}
  }
  // over: [{},{},{}] per layer (default, Fn1, Fn2): keyIndex -> target name from DATA.targets.
  async remap(over,t4,rapid){
    for(let L=0;L<3;L++)for(let pg=1;pg<=14;pg++){
      const p=new Uint8Array(63);p.set([0xA0,2,4,pg,14,L+1]);
      for(let w=0;w<9;w++){const s=(pg-1)*9+w,o=over&&over[L]&&over[L][s],k=(o&&DATA.targets[o])||this.m.layers[L][s],r=6+w*6;
        if(!k||!k[0])continue;
        if(L===0&&t4&&t4[s]){p.set([s,248,t4[s][0],t4[s][1],t4[s][2],+!!rapid],r);continue}
        p[r]=s;p[r+1]=k[0];if(k[2]===0)p[r+3]=k[1];else if(k[2]<3)p[r+2]=k[1]}
      p[60]=165;await this.xfer(p)}
  }
  // One poll of key travel: returns 126 values 0..1 (fraction of full travel).
  async travel(){
    const isNew=this.mode==="new",out=new Array(126).fill(0),b=new Uint8Array(63);
    b.set(isNew?[0xFD,3,1]:[0xB6,3,1]);await this.io.send(b);
    const end=Date.now()+1000;
    for(;;){const left=end-Date.now();if(left<=0)throw Error("No key travel data");
      const r=await this.io.recv(left);if(!r)continue;
      if(isNew&&r[0]===0xFD&&r[1]===6){const c=r[2],n=c>3?6:30;
        for(let i=0;i<n;i++)out[c*30+i]=Math.min(1,(r[3+2*i]|r[4+2*i]<<8)/660);if(c>3)return out}
      if(!isNew&&r[0]===0xB7){const c=r[3],base=c>1?118:c*59,n=c>1?8:59,d=this.mode==="hp"?200:33;
        for(let i=0;i<n;i++)out[base+i]=Math.min(1,r[4+i]/d);if(c>1)return out}}
  }
  async travelStop(){const b=new Uint8Array(63);b.set(this.mode==="new"?[0xFD,3,0]:[0xB6,3,0]);await this.io.send(b)}
}
