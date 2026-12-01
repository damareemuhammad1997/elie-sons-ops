'use strict';
/* Fleet Planner — vehicles, bookings calendar, drivers, live tracking, servicing & renewals, cost report, destination benchmark, driver app preview.
   Preview data is kept in this browser (localStorage); road distances come from map.json (© OpenStreetMap contributors, ODbL). */
{
/* ================= basics ================= */
let seed=11;const rnd=()=>{seed|=0;seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296};
const D0=new Date();D0.setHours(0,0,0,0);
const T0=Date.now(),realH=()=>{const n=new Date();return n.getHours()+n.getMinutes()/60+n.getSeconds()/3600};
const demo=realH()<7||realH()>=19;
const nowH=()=>demo?10.5+(Date.now()-T0)/3.6e6:realH();
let NOWH=nowH();
const day=o=>{const d=new Date(D0);d.setDate(d.getDate()+o);return d};
const iso=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
const off=s=>Math.round((new Date(s+'T00:00')-D0)/864e5);
const hm=h=>{h=((h%24)+24)%24;let H=Math.floor(h),m=Math.round((h-H)*60);if(m===60){H++;m=0}return String(H).padStart(2,'0')+':'+String(m).padStart(2,'0')};
const dlong=d=>d.toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'});
const rs=n=>'Rs '+Math.round(n).toLocaleString('en-GB');
const km1=n=>(Math.round(n*10)/10).toLocaleString('en-GB',{minimumFractionDigits:1,maximumFractionDigits:1});
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS={get(k,d){try{return JSON.parse(localStorage.getItem('elie-fleet2-'+k))??d}catch(e){return d}},set(k,v){try{localStorage.setItem('elie-fleet2-'+k,JSON.stringify(v));return true}catch(e){return false}}};
/* ================= places & routes ================= */
const PL={base:'Elie & Sons, Roches-Brunes',pl:'Cimetière de l’Ouest, Port Louis',jee:'Dr A.G. Jeetoo Hospital, Port Louis',rh:'Rose-Hill',qb:'Cimetière St Jean, Quatre Bornes',vic:'Victoria Hospital, Candos',cp:'Cimetière de Bigara, Curepipe',ssrn:'SSRN Hospital, Pamplemousses',gb:'Grand Baie',fl:'Centre de Flacq',mb:'Mahébourg',ssr:'SSR Airport, Plaine Magnien'};
const PK=Object.keys(PL);
const RKM={"base|pl":10.9,"base|jee":11.1,"base|rh":2.0,"base|qb":4.8,"base|vic":7.4,"base|cp":14.8,"base|ssrn":22.8,"base|gb":31.8,"base|fl":38.4,"base|mb":42.9,"base|ssr":40.3,"pl|jee":3.2,"pl|rh":12.0,"pl|qb":13.7,"pl|vic":16.3,"pl|cp":24.1,"pl|ssrn":14.9,"pl|gb":24.0,"pl|fl":40.8,"pl|mb":50.0,"pl|ssr":47.3,"jee|rh":12.1,"jee|qb":13.9,"jee|vic":16.4,"jee|cp":24.2,"jee|ssrn":13.0,"jee|gb":22.0,"jee|fl":38.9,"jee|mb":50.3,"jee|ssr":47.6,"rh|qb":2.9,"rh|vic":5.5,"rh|cp":13.3,"rh|ssrn":23.8,"rh|gb":32.9,"rh|fl":36.5,"rh|mb":41.4,"rh|ssr":38.8,"qb|vic":2.6,"qb|cp":11.0,"qb|ssrn":25.6,"qb|gb":34.6,"qb|fl":38.3,"qb|mb":39.1,"qb|ssr":36.5,"vic|cp":13.5,"vic|ssrn":28.1,"vic|gb":37.2,"vic|fl":40.8,"vic|mb":41.6,"vic|ssr":38.9,"cp|ssrn":32.6,"cp|gb":44.8,"cp|fl":35.7,"cp|mb":30.0,"cp|ssr":27.3,"ssrn|gb":14.7,"ssrn|fl":30.6,"ssrn|mb":58.5,"ssrn|ssr":55.8,"gb|fl":35.8,"gb|mb":70.7,"gb|ssr":68.0,"fl|mb":40.8,"fl|ssr":44.5,"mb|ssr":3.7};
const rkey=(a,b)=>PK.indexOf(a)<PK.indexOf(b)?a+'|'+b:b+'|'+a;
const mapKm=(a,b)=>a===b?0:RKM[rkey(a,b)]||0;
let BM=LS.get('bm',{}),BMADD=LS.get('bmadd',[]);
const bench=(a,b)=>{const k=rkey(a,b),o=BM[k],m=mapKm(a,b);return{km:o?.km??m,min:o?.min??Math.round(m/(m<15?26:38)*60+4),edited:!!o}};
/* ================= fleet, drivers ================= */
const COL=['#1d4e89','#3a7bd5','#5b6b7f','#0f7a8a','#6b58a8','#9a5a33'];
const V=[
 {id:'merc',name:'Mercedes Hearse',make:'Mercedes-Benz',model:'E-Class hearse conversion',type:'Hearse',cc:1950,fuel:'Diesel',year:2022,seats:2,plate:'2201 ES 22',paint:'#15181d',paintName:'Obsidian black',body:'hearse',l100:9.4},
 {id:'merc2',name:'Silver Hearse',make:'Mercedes-Benz',model:'E-Class hearse conversion',type:'Hearse',cc:1950,fuel:'Diesel',year:2019,seats:2,plate:'1907 ES 19',paint:'#a9b1bb',paintName:'Iridium silver',body:'hearse',l100:9.9},
 {id:'bmw',name:'BMW Limo',make:'BMW',model:'7 Series stretched limousine',type:'Family limousine',cc:2998,fuel:'Petrol',year:2021,seats:7,plate:'1888 ES 21',paint:'#111317',paintName:'Carbon black',body:'limo',l100:13.2},
 {id:'cara',name:'VW Family Car',make:'Volkswagen',model:'Caravelle',type:'Family car',cc:1968,fuel:'Diesel',year:2020,seats:8,plate:'2004 ES 20',paint:'#2b3442',paintName:'Deep slate',body:'mpv',l100:8.6},
 {id:'hiace',name:'Toyota Transfer Van',make:'Toyota',model:'HiAce',type:'Body transfer',cc:2755,fuel:'Diesel',year:2018,seats:3,plate:'1812 ES 18',paint:'#e9edf1',paintName:'White',body:'van',l100:10.8},
 {id:'spr',name:'Sprinter Repatriation',make:'Mercedes-Benz',model:'Sprinter 316',type:'Repatriation / transfer',cc:2143,fuel:'Diesel',year:2023,seats:3,plate:'2305 ES 23',paint:'#1f2a38',paintName:'Night blue',body:'van',l100:11.6}];
V.forEach((v,i)=>v.c=COL[i]);
const DR=[
 {id:'d1',name:'Jean-Marc Perrine',ph:'5 701 2210',lic:'B, D'},{id:'d2',name:'Ravi Gopaul',ph:'5 742 3381',lic:'B, D'},
 {id:'d3',name:'Yannick Lebon',ph:'5 255 0912',lic:'B'},{id:'d4',name:'Feroz Jaunbocus',ph:'5 918 4470',lic:'B, D'},
 {id:'d5',name:'Kevin Appasamy',ph:'5 463 7725',lic:'B'},{id:'d6',name:'Stéphane Louis',ph:'5 830 1164',lic:'B, D'},
 {id:'d7',name:'Anil Ramsahye',ph:'5 377 9058',lic:'B'}];
const VB=id=>V.find(v=>v.id===id),DB=id=>DR.find(d=>d.id===id);
const OFF={d7:[0,1],d3:[2],d5:[-1,5],d2:[6],d6:[3]};
const isOff=(d,o)=>(OFF[d]||[]).includes(o)||day(o).getDay()===0&&['d1','d4'].includes(d);
const FAM=['Ramdin','Labonne','Joomun','Pierre','Appadoo','Li Kwong','Bhugun','Moutou','Seegoolam','Rose','Ah-Kine','Dookhee','Félicité','Nundloll'];
const PURS=['Funeral procession','Family transport','Body transfer','Repatriation (airport)'];
/* ================= causes ================= */
const CAUSE0=['Within tolerance','Extra stop – family request','Church / temple stop','Detour – road works','Traffic diversion','Fuel stop','Wrong route','Unexplained'];
let CAUSEX=LS.get('causes',[]),CAUSEO=LS.get('cause',{});
const CAUSES=()=>[...CAUSE0,...CAUSEX];
const PAUSEREASONS=['Family request','Church / temple stop','Fuel stop','Traffic','Road works','Breakdown','Police check','Other'];
const R2C={'Family request':'Extra stop – family request','Church / temple stop':'Church / temple stop','Fuel stop':'Fuel stop','Traffic':'Traffic diversion','Road works':'Detour – road works'};
/* ================= servicing state ================= */
let OUT=LS.get('out',null);if(!OUT)OUT={spr:{kind:'Servicing',from:iso(day(0)),to:iso(day(1)),garage:'Garage Central, Beau Bassin',note:'10,000 km service',est:12500}};
const isOut=(vid,o)=>{const x=OUT[vid];return !!x&&o>=off(x.from)&&o<=off(x.to)};
/* ================= bookings ================= */
let B=[],ref=1040;
const clash=(k,id,o,s,e,skip)=>B.find(b=>b.id!==skip&&b[k]===id&&b.o===o&&s<b.e&&e>b.s);
function add(v,d,o,s,e,pur,from,to,cs,fam){const b={id:'b'+B.length,v,d,o,s,e,pur,from,to,cs:cs||'ES-2026-'+(ref++),fam:fam||'Famille '+FAM[(ref+o+40)%FAM.length]};B.push(b);return b}
const B0=Math.max(7.2,Math.min(15.5,Math.floor(NOWH*12)/12));
{const f1=add('merc','d1',0,B0-.2,B0+2.8,'Funeral procession','base','cp','ES-2026-1038','Famille Joomun');
 const f2=add('bmw','d2',0,B0-.2,B0+2.8,'Family transport','base','cp','ES-2026-1038','Famille Joomun');
 const f3=add('hiace','d4',0,B0-.33,B0+1.25,'Body transfer','ssrn','base','ES-2026-1040','Famille Pierre');
 const s4=B0+3.2<=17?B0+3.2:Math.max(7,B0-6);
 add('merc2','d6',0,s4,s4+2.5,'Funeral procession','base','pl','ES-2026-1041','Famille Appadoo');add('cara','d5',0,s4,s4+2.5,'Family transport','base','pl','ES-2026-1041','Famille Appadoo');
 [f1,f2].forEach(b=>b.trip={st:'enroute',startTs:Date.now()-.2*3.6e6,pausedMs:0,speed:1,pauses:[]});
 f3.trip={st:'enroute',startTs:Date.now()-.33*3.6e6,pausedMs:0,speed:1,pauses:[{reason:'Fuel stop',note:'',mins:6}]};}
const CEM=['pl','qb','cp','gb','fl','mb'],HOSP=['jee','vic','ssrn','rh','gb','fl','mb'];
const pick=a=>a[Math.floor(rnd()*a.length)];
const DEF_OUT={spr:[0,1]};
for(let o=-95;o<=40;o++){if(o===0)continue;const n=2+Math.floor(rnd()*4);
 for(let i=0;i<n;i++){const v=pick(V),s=7+Math.floor(rnd()*18)/2,e=Math.min(19,s+1.5+Math.floor(rnd()*5)/2);
  const ds=DR.filter(d=>!isOff(d.id,o)&&!clash('d',d.id,o,s,e));if(!ds.length||clash('v',v.id,o,s,e)||(DEF_OUT[v.id]||[]).includes(o))continue;
  let pur,from,to;if(v.id==='spr'&&rnd()<.45){pur='Repatriation (airport)';from=rnd()<.5?'base':'ssr';to=from==='base'?'ssr':'base'}
  else if(v.body==='van'){pur='Body transfer';from=pick(HOSP);to='base'}else{pur=v.body==='hearse'?'Funeral procession':'Family transport';from='base';to=pick(CEM)}
  const b=add(v.id,pick(ds).id,o,s,e,pur,from,to);
  if(o<0){const bm=bench(from,to);let f=1+(rnd()-.4)*.08,extra=0,cause='Within tolerance',pauses=[];const r=rnd();
   if(r<.3){const c=pick([['Family request',3,6],['Church / temple stop',1.5,3.5],['Road works',1.5,4],['Traffic',1,3],['Fuel stop',.5,2]]);extra=c[1]+rnd()*(c[2]-c[1]);cause=R2C[c[0]];pauses=[{reason:c[0],note:'',mins:5+Math.floor(rnd()*20)}]}
   else if(r<.36){extra=2+rnd()*4;cause='Wrong route'}else if(r<.4){extra=bm.km*.12+rnd()*2;cause='Unexplained'}
   b.trip={st:'done',start:s,end:s+bm.min/60+pauses.reduce((a,p)=>a+p.mins,0)/60,km:Math.round((bm.km*f+extra)*10)/10,pauses,autoCause:cause}}}}
/* saved changes */
const ADDED=LS.get('added',[]),DEL=LS.get('removed',[]),TRIPS=LS.get('trips',{});
B=B.filter(b=>!DEL.includes(b.id));ADDED.forEach(b=>{b.o=off(b.date);const i=B.findIndex(x=>x.id===b.id);i<0?B.push(b):B.splice(i,1,b)});
B.forEach(b=>{const t=TRIPS[b.id];if(t&&t.date===iso(day(b.o)))b.trip=t});
let SEEN=LS.get('seen',null);
if(!SEEN){SEEN=B.map(b=>b.id);DR.forEach(d=>{const n=B.filter(b=>b.d===d.id&&(b.o>0||b.o===0&&b.s>NOWH)).sort((a,b)=>a.o-b.o||a.s-b.s)[0];if(n)SEEN=SEEN.filter(x=>x!==n.id)})}
const saveTrip=b=>{TRIPS[b.id]={...b.trip,date:iso(day(b.o))};LS.set('trips',TRIPS)};
/* ================= trips / live ================= */
const travelMin=b=>bench(b.from,b.to).min;
function elapsedMs(t){if(!t||!t.startTs)return 0;const now=Date.now();return (now-t.startTs-(t.pausedMs||0)-(t.st==='paused'?now-t.pauseTs:0))*(t.speed||1)}
function prog(b){const t=b.trip;if(!t)return 0;if(t.st==='done')return 1;if(t.st==='assigned')return 0;return Math.max(0,Math.min(1,elapsedMs(t)/(travelMin(b)*6e4)))}
const isLive=b=>!!b.trip&&(b.trip.st==='enroute'||b.trip.st==='paused');
const tripState=b=>{const t=b.trip;if(!t)return'Assigned';if(t.st==='done')return'Completed';if(t.st==='paused')return'Paused';if(t.st==='enroute')return prog(b)>=1?'Arrived':'En route';return'Assigned'};
/* ================= servicing history & fuel ================= */
const REP=[['Brake pads & discs',7800],['Tyres (x2)',16400],['Air-conditioning regas',4200],['Battery replacement',6900],['Suspension bushes',9800],['Windscreen chip repair',2500]];
let HIST=LS.get('hist',null);
V.forEach((v,i)=>{let odo=38000+i*17300+Math.floor(rnd()*9000);v.fuel0=[];const pr=v.fuel==='Diesel'?58.9:63.5;
 for(let k=20;k>=0;k--){const o=-k*6-Math.floor(rnd()*3),L=38+Math.floor(rnd()*24),km=Math.round(L/(v.l100*(.92+rnd()*.16))*100);odo+=km;v.fuel0.push({o,L,cost:L*pr,odo,pr,src:'Fuel card'})}
 v.svcO0=-(20+Math.floor(rnd()*90));v.svcKm0=odo-(1500+Math.floor(rnd()*8200))});
if(!HIST){HIST=[];V.forEach(v=>{HIST.push({v:v.id,kind:'Servicing',from:iso(day(v.svcO0)),back:iso(day(v.svcO0+1)),garage:'Garage Central, Beau Bassin',note:'10,000 km service',cost:9800+Math.round(rnd()*60)*100,km:v.svcKm0});
 const n=Math.floor(rnd()*3);for(let k=0;k<n;k++){const r=pick(REP),o=-(5+Math.floor(rnd()*110));HIST.push({v:v.id,kind:'Repairs',from:iso(day(o)),back:iso(day(o+1+Math.floor(rnd()*2))),garage:pick(['Garage Central, Beau Bassin','Auto Service, Quatre Bornes','Tyre Centre, Rose-Hill']),note:r[0],cost:Math.round(r[1]*(.85+rnd()*.3)/50)*50,km:0})}})}
const COL2=['#2f6f9f','#7a4f9a','#3f7f5f','#8a6d2f','#4b5d73','#a0465a'];
const COMP0={merc:[12,140,75],merc2:[200,40,160],bmw:[95,5,300],cara:[60,60,45],hiace:[150,150,18],spr:[-2,250,290]};
V.forEach(v=>{const c=COMP0[v.id];v.ins=iso(day(c[0]));v.tax=iso(day(c[1]));v.fit=iso(day(c[2]))});
let VEDIT=LS.get('vedit',{}),VX=LS.get('vehicles',[]);
const mkCustom=(x,i)=>({...x,fuel0:[],c:COL2[i%COL2.length],custom:true,svcO0:off(x.svcDate||iso(D0)),svcKm0:+x.svcKm||+x.odo0||0});
VX.forEach((x,i)=>V.push(mkCustom(x,i)));
V.forEach(v=>Object.assign(v,VEDIT[v.id]||{}));
let FUELX=LS.get('fuel',[]);
function calc(v){v.fuelLog=[...v.fuel0,...FUELX.filter(f=>f.v===v.id).map(f=>({...f,o:off(f.date)}))].sort((a,b)=>a.o-b.o||a.odo-b.odo);
 const f=v.fuelLog,last=f[f.length-1],pr0=v.fuel==='Petrol'?63.5:58.9;const km=f.length>1?last.odo-f[0].odo:0,L=f.slice(1).reduce((a,x)=>a+x.L,0);v.cons=km>0?L/km*100:(+v.l100||10);
 const appKm=B.filter(b=>b.v===v.id&&b.o===0&&b.trip&&b.trip.st==='done'&&b.trip.km).reduce((a,b)=>a+b.trip.km,0);
 v.odo=Math.max(f.length?Math.max(last.odo+(v.custom?0:Math.round(40+v.l100*3)),...f.map(x=>x.odo)):0,+v.odo0||0)+Math.round(appKm);
 const m=D0.getMonth(),y=D0.getFullYear();v.month=f.filter(x=>{const d=day(x.o);return d.getMonth()===m&&d.getFullYear()===y});v.mCost=v.month.reduce((a,x)=>a+x.cost,0);v.mL=v.month.reduce((a,x)=>a+x.L,0);v.cpk=(last?last.pr:pr0)*v.cons/100;
 const sv=HIST.filter(h=>h.v===v.id&&h.kind==='Servicing').sort((a,b)=>off(b.back)-off(a.back))[0];v.svcO=sv?off(sv.back):v.svcO0;v.svcKm=sv&&sv.km?sv.km:v.svcKm0}
const recalc=()=>V.forEach(calc);recalc();
const saveSvc=()=>{LS.set('out',OUT);LS.set('hist',HIST)};
/* ================= helpers ================= */
const at=(o,h,k,id)=>B.find(b=>b[k]===id&&b.o===o&&h>=b.s&&h<b.e);
function vStat(v){if(isOut(v.id,0))return{k:'mt',t:OUT[v.id].kind==='Repairs'?'In repairs':'In servicing'};const b=B.find(b=>b.v===v.id&&isLive(b))||at(0,NOWH,'v',v.id);return b?{k:'on',t:'On funeral',b}:{k:'av',t:'Available'}}
function dStat(d){if(isOff(d.id,0))return{k:'off',t:'Off duty'};const b=B.find(b=>b.d===d.id&&isLive(b))||at(0,NOWH,'d',d.id);return b?{k:'on',t:'On funeral',b}:{k:'av',t:'Available'}}
const WD=[7,19];
function avail(did,o){if(isOff(did,o))return null;const h=B.filter(b=>b.d===did&&b.o===o).reduce((a,b)=>a+Math.max(0,Math.min(b.e,WD[1])-Math.max(b.s,WD[0])),0);return Math.round((1-h/(WD[1]-WD[0]))*100)}
const nextJob=(k,id)=>B.filter(b=>b[k]===id&&(b.o>0||b.o===0&&b.s>NOWH)).sort((a,b)=>a.o-b.o||a.s-b.s)[0];
const when=b=>(b.o===0?'Today':b.o===1?'Tomorrow':dlong(day(b.o)))+' '+hm(b.s);
const conflicts=()=>B.filter(b=>b.o>=0&&isOut(b.v,b.o)&&!(b.trip&&b.trip.st==='done')).sort((a,b)=>a.o-b.o||a.s-b.s);
const short=k=>(PL[k]||'').split(',')[0];
const DOCS=[['ins','Insurance'],['tax','Road tax'],['fit','Fitness']],DOCK=DOCS.map(d=>d[1]);
const docTxt=d=>d<0?`expired ${-d} day${d===-1?'':'s'} ago`:d===0?'expires today':`due in ${d} day${d===1?'':'s'}`;
const docBad=(v,o)=>DOCS.filter(([k])=>v[k]&&off(v[k])<o).map(d=>d[1]);
function reminders(){const r=[];V.forEach(v=>DOCS.forEach(([k,n])=>{if(!v[k])return;const d=off(v[k]);if(d<=30)r.push({v,k,n,d})}));return r.sort((a,b)=>a.d-b.d)}
const dot=d=>`<span style="color:${d<0?'var(--red)':'var(--warn)'}">●</span>`;
function remBanner(id){const r=reminders().filter(x=>!id||x.v.id===id);return r.length?`<div class="alert"><b>${r.length} renewal reminder${r.length>1?'s':''}:</b> ${r.map(x=>`<button class="btn g s" data-renew="${x.v.id}" data-k="${x.k}">${dot(x.d)} ${esc(x.v.name)} · ${x.n} ${docTxt(x.d)}</button>`).join(' ')}</div>`:''}
/* ================= vehicle drawing & photos ================= */
const BODY={
 hearse:{p:'M14,104 C12,90 16,83 30,81 L96,73 L128,41 L380,39 C387,39 390,44 390,51 L390,104 Z',w:['M132,46 L106,73 L196,73 L196,46 Z','M204,46 L204,73 L296,73 L296,46 Z'],panel:1,wh:[80,320],belt:78},
 limo:{p:'M12,104 C10,91 16,85 30,83 L92,77 L130,47 L318,45 L352,75 L384,79 C390,81 390,86 390,92 L390,104 Z',w:['M134,51 L104,77 L190,77 L190,51 Z','M198,51 L198,77 L262,77 L262,51 Z','M270,51 L270,77 L340,77 L314,51 Z'],wh:[80,322],belt:82},
 van:{p:'M34,104 L34,79 C36,73 42,71 52,69 L84,61 L110,23 L362,21 C368,21 370,27 370,33 L370,104 Z',w:['M114,29 L90,61 L160,61 L160,29 Z','M168,29 L168,61 L250,61 L250,29 Z','M258,29 L258,61 L340,61 L340,29 Z'],wh:[90,316],belt:66},
 mpv:{p:'M26,104 L26,83 C28,77 36,75 46,73 L82,67 L116,35 L356,33 C364,33 368,39 368,45 L368,104 Z',w:['M120,41 L92,67 L170,67 L170,41 Z','M178,41 L178,67 L260,67 L260,41 Z','M268,41 L268,67 L350,67 L350,41 Z'],wh:[86,306],belt:72}};
let gid=0;
function car(v){const P=BODY[v.body],g='g'+(gid++);const light=v.paint==='#e9edf1'||v.paint==='#a9b1bb';
 return `<svg viewBox="0 0 400 132" role="img" aria-label="${esc(v.name)}"><defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="${light?.35:.22}"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".28"/></linearGradient><linearGradient id="${g}w" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#cfe0f2"/><stop offset="1" stop-color="#5d7690"/></linearGradient></defs>
 <ellipse cx="200" cy="121" rx="186" ry="6" fill="#0b1f38" opacity=".18"/><path d="${P.p}" fill="${v.paint}"/><path d="${P.p}" fill="url(#${g})"/>
 ${P.w.map(w=>`<path d="${w}" fill="url(#${g}w)" opacity=".92"/>`).join('')}
 ${P.panel?`<path d="M304,46 L382,46 L382,73 L304,73 Z" fill="${v.paint}"/><path d="M314,54 C328,54 328,66 343,66 C358,66 358,54 372,54" stroke="#c9d1db" stroke-width="3" fill="none"/>`:''}
 <path d="M${P.wh[0]-50},${P.belt} L${P.wh[1]+60},${P.belt}" stroke="#fff" stroke-opacity=".35" stroke-width="1.5"/><rect x="${P.wh[0]-60}" y="97" width="${P.wh[1]-P.wh[0]+120}" height="5" rx="2" fill="#000" opacity=".22"/>
 <rect x="${v.body==='van'?36:14}" y="86" width="9" height="5" rx="2" fill="#fff3c4"/>
 ${P.wh.map(x=>`<circle cx="${x}" cy="104" r="19" fill="#0d1116"/><circle cx="${x}" cy="104" r="15" fill="#22272e"/><circle cx="${x}" cy="104" r="8.5" fill="#c3cad3"/><circle cx="${x}" cy="104" r="2.5" fill="#5d6773"/>`).join('')}</svg>`}
let PH=LS.get('photos',{});
const photos=id=>PH[id]||[];
const pic=v=>photos(v.id).length?`<div class="bay ph"><img src="${esc(photos(v.id)[0])}" alt="${esc(v.name)}"></div>`:`<div class="bay">${car(v)}</div>`;
function savePhotos(){if(!LS.set('photos',PH))flash('Photo shown for now, but this browser is out of space to keep it. Remove an older photo first.')}
function gallery(v,small){const p=photos(v.id);return `<div class="gal">${p.map((src,i)=>`<div class="th${i===0?' main':''}"><img src="${esc(src)}" alt=""><button class="x" data-rmph="${v.id}" data-i="${i}" aria-label="Remove photo">×</button><button class="mk" ${i?`data-mainph="${v.id}" data-i="${i}"`:'disabled'}>${i?'Make main':'Main photo'}</button></div>`).join('')}<label class="addth">+ Add<br>photos<input type="file" accept="image/*" multiple data-photo="${v.id}"></label></div>${!small&&!p.length?'<p class="note">No photos yet — the drawing is shown until you add one.</p>':''}`}
/* ================= map ================= */
let MAP=null,MAPERR=false,MAPS=[];
const hearseSVG='<svg viewBox="0 0 116 56"><path d="M6 42c0-6 3-9 9-10l20-3 12-16h63c3 0 4 2 4 4v25z" fill="#fff"/><circle cx="28" cy="43" r="7" fill="#fff"/><circle cx="92" cy="43" r="7" fill="#fff"/></svg>';
function baseMap(el){
 const m=L.map(el,{preferCanvas:true,minZoom:9,maxZoom:17,zoomSnap:.5,attributionControl:true});MAPS.push(m);
 m.attributionControl.setPrefix(false);m.attributionControl.addAttribution(esc(MAP.attribution));
 L.polygon(MAP.land.map(r=>[r]),{stroke:true,color:'#cfd6c7',weight:1,fillColor:'#f2f0ea',fillOpacity:1,interactive:false}).addTo(m);
 const S={secondary:['#d9d4c9','#ffffff',1],primary:['#e2bf62','#fde293',1.25],trunk:['#df8f3c','#f8b058',1.5]},lay=[];
 for(const k of ['secondary','primary','trunk'])lay.push([L.polyline(MAP.roads[k],{color:S[k][0],interactive:false,lineCap:'round',lineJoin:'round'}).addTo(m),k,1.9]);
 for(const k of ['secondary','primary','trunk'])lay.push([L.polyline(MAP.roads[k],{color:S[k][1],interactive:false,lineCap:'round',lineJoin:'round'}).addTo(m),k,1]);
 const tg=L.layerGroup(MAP.towns.map(t=>L.marker([t[1],t[2]],{interactive:false,icon:L.divIcon({className:'',html:`<span class="twn">${esc(t[0])}</span>`,iconSize:[0,0]})})));
 const sty=()=>{const z=m.getZoom(),f=Math.max(.6,(z-9)*.9);lay.forEach(([l,k,c])=>l.setStyle({weight:(c>1?f*S[k][2]+1.6:f*S[k][2])}));z>=10.5?tg.addTo(m):tg.remove()};
 m.on('zoomend',sty);m.fitBounds([[-20.52,57.31],[-19.98,57.80]],{animate:false});sty();
 return m}
const rpts=(a,b)=>{if(!MAP||a===b)return[];const k=rkey(a,b),r=MAP.routes[k];if(!r)return[];return k===a+'|'+b?r.pts:r.pts.slice().reverse()};
function along(pts,f){if(pts.length<2)return pts[0]||[-20.24,57.46];const seg=[];let tot=0;for(let i=1;i<pts.length;i++){const d=Math.hypot(pts[i][0]-pts[i-1][0],(pts[i][1]-pts[i-1][1])*.94);seg.push(d);tot+=d}
 let t=f*tot;for(let i=0;i<seg.length;i++){if(t<=seg[i]){const u=seg[i]?t/seg[i]:0;return[pts[i][0]+(pts[i+1][0]-pts[i][0])*u,pts[i][1]+(pts[i+1][1]-pts[i][1])*u]}t-=seg[i]}return pts[pts.length-1]}
const vIcon=(v,label,pz)=>L.divIcon({className:'vm'+(pz?' pz':''),html:`<div class="vmk" style="--c:${v.c}">${hearseSVG}</div>${label?`<span>${esc(label)}</span>`:''}`,iconSize:[40,40],iconAnchor:[20,20]});
const pinIcon=cls=>L.divIcon({className:'',html:`<div class="pin ${cls||''}"></div>`,iconSize:[22,22],iconAnchor:[11,22]});
function startMaps(){if(!window.L||!MAP)return;const h=location.hash.slice(1);
 if(document.getElementById('lmap'))initLive(h.startsWith('live-')?h.slice(5):null);
 if(document.getElementById('bmap'))initBench();
 if(document.getElementById('amap'))initAppMap()}
/* ================= views ================= */
let cal={m:'day',o:0},drvO=0,editPh=false;
const M=document.getElementById('main');
const offRoad=id=>{const x=OUT[id];return `${x.kind==='Repairs'?'In repairs':'In servicing'} until ${dlong(day(off(x.to)))}${x.garage?' · '+esc(x.garage):''}`};
function fleet(){const st=V.map(vStat),c=k=>st.filter(s=>s.k===k).length,fuel=V.reduce((a,v)=>a+v.mCost,0);
 return `<div class="tools"><div><h1>Fleet</h1><p class="sub" style="margin:0">${editPh?'Add, remove or choose the main photo for each vehicle.':'Tap a vehicle to see its details, servicing and fuel.'}</p></div><div class="row"><button class="btn ${editPh?'':'g'}" data-editph>${editPh?'Done':'Edit photos'}</button>${editPh?'':'<button class="btn" data-addveh>+ Add vehicle</button>'}</div></div>${editPh?'':remBanner()}
 <div class="stats"><div class="stat"><b>${c('av')}</b><span>Available</span></div><div class="stat"><b>${c('on')}</b><span>On funeral</span></div><div class="stat"><b>${c('mt')}</b><span>Servicing / repairs</span></div><div class="stat"><b>${rs(fuel)}</b><span>Fuel this month</span></div></div>
 <div class="grid">${V.map((v,i)=>{const s=st[i],n=nextJob('v',v.id);
  if(editPh)return `<div class="car ed">${pic(v)}<div class="cb"><div class="row"><span class="n">${esc(v.name)}</span><span class="note">${photos(v.id).length} photo${photos(v.id).length===1?'':'s'}</span></div>${gallery(v,1)}</div></div>`;
  return `<button class="car" data-veh="${v.id}">${pic(v)}<div class="cb"><div class="row"><span class="n">${esc(v.name)}</span><span class="pill p-${s.k}">${s.t}</span></div><span class="m">${esc(v.make)} ${esc(v.model)} · ${esc(v.plate)}</span>${(r=>r.length?`<span class="m" style="color:${r[0].d<0?'var(--red)':'var(--warn)'};font-weight:600">⚠ ${r.map(x=>x.n+' '+docTxt(x.d)).join(' · ')}</span>`:'')(reminders().filter(x=>x.v.id===v.id))}<span class="m">${s.k==='mt'?offRoad(v.id):s.k==='on'?`${esc(s.b.cs)} · ${esc(DB(s.b.d)?.name)} · to ${esc(short(s.b.to))}`:n?`Next: ${when(n)} · ${esc(n.cs)}`:'No upcoming booking'}</span></div></button>`}).join('')}</div>`}
function vehicle(id){const v=VB(id);if(!v)return fleet();const s=vStat(v),since=v.odo-v.svcKm,nextKm=v.svcKm+10000,dueO=v.svcO+182,
 up=B.filter(b=>b.v===v.id&&b.o>=0&&!(b.trip&&b.trip.st==='done')).sort((a,b)=>a.o-b.o||a.s-b.s).slice(0,5),
 rm=HIST.filter(h=>h.v===v.id&&off(h.back)>=-30).reduce((a,h)=>a+(+h.cost||0),0);
 return `<button class="back" data-go="fleet">← All vehicles</button>
 <div class="hero"><div>${pic(v)}${gallery(v)}</div>
 <div><div class="row" style="justify-content:flex-start;gap:12px"><h1>${esc(v.name)}</h1><span class="pill p-${s.k}">${s.t}</span></div><p class="sub">${esc(v.make)} ${esc(v.model)} · ${esc(v.plate)}</p>
 <dl class="kv"><dt>Make</dt><dd>${esc(v.make)}</dd><dt>Type</dt><dd>${esc(v.type)}</dd><dt>Engine</dt><dd>${v.cc.toLocaleString('en-GB')} cc · ${v.fuel}</dd><dt>Year</dt><dd>${v.year}</dd><dt>Seats</dt><dd>${v.seats}</dd><dt>Colour</dt><dd>${esc(v.paintName)}</dd></dl>
 <div class="row" style="justify-content:flex-start;margin-top:14px">${s.b?`<a class="btn s" href="#live-${s.b.id}">● Track live · ${esc(s.b.cs)}</a>`:''}<button class="btn g s" data-editveh="${v.id}">Edit details</button></div></div></div>
 ${remBanner(v.id)}
 <div class="cols"><div class="stk">
 <div class="box"><h2>Insurance, road tax &amp; fitness</h2><table><tbody>${DOCS.map(([k,n])=>{const d=v[k]?off(v[k]):null;return `<tr><td>${n}</td><td>${v[k]?`${dlong(day(d))} ${day(d).getFullYear()}`:'<span class="note">Not set</span>'}</td><td>${d===null?'':d<0?'<span class="pill" style="background:var(--red);color:#fff">Expired</span>':d<=30?`<span class="pill p-mt">${docTxt(d)}</span>`:'<span class="pill p-av">Valid</span>'}</td><td class="r"><button class="btn g s" data-renew="${v.id}" data-k="${k}">Renew</button></td></tr>`}).join('')}</tbody></table><p class="note" style="margin-bottom:0">Reminders start 30 days before expiry. An expired vehicle cannot be booked.</p></div>
 <div class="box"><h2>Odometer</h2><div class="big">${v.odo.toLocaleString('en-GB')} <small>km</small></div><p class="note">As at ${dlong(D0)}, ${hm(NOWH-.05)} · read from the driver app GPS</p></div>
 <div class="box"><h2>Servicing</h2>${s.k==='mt'?`<p class="warnline">${offRoad(v.id)}</p>`:''}<dl class="kv"><dt>Last serviced</dt><dd>${dlong(day(v.svcO))} ${day(v.svcO).getFullYear()}</dd><dt>At</dt><dd>${v.svcKm.toLocaleString('en-GB')} km</dd><dt>Next service</dt><dd>${nextKm.toLocaleString('en-GB')} km or ${dlong(day(dueO))}</dd></dl><div class="meter ${since>8500||dueO<14?'hot':''}"><i style="width:${Math.min(100,Math.max(0,since)/100)}%"></i></div><p class="note">${since.toLocaleString('en-GB')} km since service · ${Math.max(0,10000-since).toLocaleString('en-GB')} km to go</p><a class="lnk" href="#service">Servicing &amp; repairs →</a></div>
 <div class="box"><h2>Upcoming bookings</h2>${up.length?`<table><tbody>${up.map(b=>`<tr><td>${when(b)}–${hm(b.e)}<br><span class="note">${esc(short(b.from))} → ${esc(short(b.to))}</span></td><td class="r">${esc(b.cs)}<br><span class="note">${esc(DB(b.d)?.name||'')}</span></td></tr>`).join('')}</tbody></table>`:'<p class="note">Nothing booked.</p>'}<button class="btn s" style="margin-top:12px" data-new="${v.id}">Book this vehicle</button></div>
 </div><div class="stk">
 <div class="box"><h2>Running costs · last 30 days</h2><div class="row"><div><div class="big">${rs(v.fuelLog.filter(f=>f.o>=-30).reduce((a,f)=>a+f.cost,0)+rm)}</div><p class="note" style="margin:2px 0 0">Fuel + servicing &amp; repairs</p></div><a class="lnk" href="#costs">Cost report →</a></div></div>
 <div class="box"><h2>Fuel</h2><div class="row" style="align-items:flex-end"><div><div class="big">${v.cons.toFixed(1)} <small>L/100 km</small></div><p class="note" style="margin:2px 0 0">Average from fill-ups · Rs ${v.cpk.toFixed(2)} per km</p></div><div style="text-align:right"><div class="big">${rs(v.mCost)}</div><p class="note" style="margin:2px 0 0">Actual cost this month · ${v.mL} L</p></div></div>
 <div class="scroll" style="margin-top:12px"><table><thead><tr><th>Date</th><th class="r">Litres</th><th class="r">Cost</th><th class="r">Odometer</th><th>Logged by</th></tr></thead><tbody>${v.fuelLog.slice(-7).reverse().map(f=>`<tr><td style="white-space:nowrap">${dlong(day(f.o))}</td><td class="r">${f.L}</td><td class="r">${rs(f.cost)}</td><td class="r">${f.odo.toLocaleString('en-GB')}</td><td class="note">${esc(f.driver?DB(f.driver)?.name.split(' ')[0]+' · app':f.src)}</td></tr>`).join('')}</tbody></table></div></div>
 </div></div>`}
const bk=(b,cls,style,inner)=>`<div class="${cls}${isLive(b)?' live':''}" style="${style}" data-b="${b.id}" tabindex="0" role="button" aria-label="${esc(b.cs)} ${hm(b.s)}">${inner}</div>`;
const lab=b=>`${esc(b.cs)} · ${esc(DB(b.d)?.name.split(' ')[0]||'')}`;
function banner(){const c=conflicts();return c.length?`<div class="alert"><b>${c.length} booking${c.length>1?'s':''} on a vehicle that is off the road.</b> Reassign: ${c.map(b=>`<button class="btn g s" data-edit="${b.id}">${esc(b.cs)} · ${dlong(day(b.o))} ${hm(b.s)} · ${esc(VB(b.v).name)}</button>`).join(' ')}</div>`:''}
function bookings(){const m=cal.m,o=cal.o;let title,body;
 if(m==='day'){const d=day(o),rows=V.filter(v=>!isOut(v.id,o)),gone=V.filter(v=>isOut(v.id,o));title=d.toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long'});
  const pos=h=>(h-6)/14*100;
  body=`<div class="scroll"><div class="tl"><div class="tlh"><div></div><div class="hrs">${[6,8,10,12,14,16,18,20].map(h=>`<span style="left:${pos(h)}%">${hm(h)}</span>`).join('')}</div></div>
  ${rows.map(v=>`<div class="tlr"><div class="lab">${esc(v.name)}<small>${esc(v.plate)}</small></div><div class="trk">${o===0?`<div class="now" style="left:${pos(NOWH)}%"></div>`:''}${B.filter(b=>b.v===v.id&&b.o===o).map(b=>bk(b,'blk',`left:${pos(b.s)}%;width:${(b.e-b.s)/14*100}%;background:${v.c}`,`<b>${hm(b.s)}–${hm(b.e)}</b>${lab(b)}`)).join('')}</div></div>`).join('')}</div></div>
  ${gone.length?`<p class="note" style="margin-top:10px">Not bookable this day: ${gone.map(v=>`${esc(v.name)} (${esc(OUT[v.id].kind.toLowerCase())})`).join(', ')}.</p>`:''}`}
 else if(m==='week'){const st=o-((day(o).getDay()+6)%7),ds=[...Array(7)].map((_,i)=>st+i),rows=V.filter(v=>ds.some(x=>!isOut(v.id,x)));title=`Week of ${dlong(day(st))}`;
  body=`<div class="scroll"><table class="wk"><thead><tr><th>Vehicle</th>${ds.map(x=>`<th${x===0?' style="color:var(--blue)"':''}>${dlong(day(x))}</th>`).join('')}</tr></thead><tbody>${rows.map(v=>`<tr><td><b>${esc(v.name)}</b></td>${ds.map(x=>isOut(v.id,x)?`<td class="na">Not bookable</td>`:`<td>${B.filter(b=>b.v===v.id&&b.o===x).sort((a,b)=>a.s-b.s).map(b=>bk(b,'chip',`background:${v.c}`,`${hm(b.s)} ${lab(b)}`)).join('')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`}
 else{const d=day(o),f=new Date(d.getFullYear(),d.getMonth(),1),st=off(iso(f))-((f.getDay()+6)%7);title=d.toLocaleDateString('en-GB',{month:'long',year:'numeric'});
  body=`<div class="mon">${['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(x=>`<div class="dh">${x}</div>`).join('')}${[...Array(42)].map((_,i)=>{const x=st+i,dd=day(x),bs=B.filter(b=>b.o===x);return `<button class="day${dd.getMonth()!==d.getMonth()?' out':''}${x===0?' today':''}" data-day="${x}"><span class="d">${dd.getDate()}</span><span class="c">${bs.length?bs.length+' booking'+(bs.length>1?'s':''):''}</span>${[...new Set(bs.map(b=>b.v))].slice(0,4).map(id=>`<span class="bar" style="background:${VB(id).c}"></span>`).join('')}</button>`}).join('')}</div>`}
 return `<h1>Bookings calendar</h1><p class="sub">Hover a booking to see the funeral and route. A live booking opens its live tracking.</p>${banner()}
 <div class="tools"><div class="seg">${['day','week','month'].map(x=>`<button class="${m===x?'on':''}" data-cm="${x}">${x[0].toUpperCase()+x.slice(1)}</button>`).join('')}</div>
 <div class="row"><button class="btn g s" data-step="-1" aria-label="Previous">←</button><button class="btn g s" data-step="0">Today</button><button class="btn g s" data-step="1" aria-label="Next">→</button><b style="margin:0 8px">${title}</b></div><button class="btn" data-new="">New booking</button></div>${body}
 <div class="legend">${V.map(v=>`<span><i style="background:${v.c}"></i>${esc(v.name)}</span>`).join('')}<span><i style="background:var(--red)"></i>Live now</span></div>`}
function drivers(){const st=drvO-((day(drvO).getDay()+6)%7),ds=[...Array(7)].map((_,i)=>st+i);
 const rows=DR.map(d=>{const s=dStat(d),a=avail(d.id,0),bs=B.filter(b=>b.d===d.id&&b.o===0),pos=h=>(h-7)/12*100;
  return `<tr><td><b>${esc(d.name)}</b><br><span class="note">${esc(d.ph)} · licence ${esc(d.lic)}</span></td><td><span class="pill p-${s.k}">${s.t}</span></td>
  <td>${s.b?`<a class="lnk" style="margin:0" href="#live-${s.b.id}">${esc(s.b.cs)}</a><br><span class="note">${esc(s.b.fam)} · to ${esc(short(s.b.to))}</span>`:(n=>n?`<span class="note">Next: ${when(n)} · ${esc(n.cs)}</span>`:'<span class="note">—</span>')(nextJob('d',d.id))}</td>
  <td>${s.b?esc(VB(s.b.v).name):'—'}</td>
  <td><div class="row" style="flex-wrap:nowrap"><div class="mini" title="07:00–19:00">${bs.map(b=>`<i style="left:${pos(Math.max(7,b.s))}%;width:${(Math.min(19,b.e)-Math.max(7,b.s))/12*100}%"></i>`).join('')}</div><b style="min-width:3.2em;text-align:right">${a===null?'Off':a+'%'}</b></div></td>
  <td class="r">${s.k==='off'?'':`<button class="btn s ${s.k==='on'?'g':''}" data-assign="${d.id}">Assign case</button>`}</td></tr>`}).join('');
 const heat=DR.map(d=>`<tr><td class="nm">${esc(d.name)}</td>${ds.map(x=>{const a=avail(d.id,x);return a===null?`<td style="background:var(--sky);color:var(--mute)">Off</td>`:`<td style="background:color-mix(in srgb,var(--blue) ${Math.max(6,Math.round((a-30)*1.2))}%,transparent);color:${a>70?'#fff':'var(--ink)'}">${a}%</td>`}).join('')}</tr>`).join('');
 return `<h1>Drivers on duty</h1><p class="sub">Who is on a funeral right now, who is free, and today's availability over a 07:00–19:00 working day. Assigned cases appear in the driver's Elie Fleet app.</p>
 <div class="scroll"><table style="min-width:760px"><thead><tr><th>Name</th><th>Status</th><th>Funeral case</th><th>Vehicle</th><th>Today</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
 <div class="tools" style="margin-top:32px"><h2 style="margin:0">Availability calendar</h2><div class="row"><button class="btn g s" data-dstep="-7" aria-label="Previous week">←</button><button class="btn g s" data-dstep="0">This week</button><button class="btn g s" data-dstep="7" aria-label="Next week">→</button><b style="margin-left:8px">Week of ${dlong(day(st))}</b></div></div>
 <div class="scroll"><table class="heat"><thead><tr><th>Driver</th>${ds.map(x=>`<th style="text-align:center${x===0?';color:var(--blue)':''}">${dlong(day(x))}</th>`).join('')}</tr></thead><tbody>${heat}</tbody></table></div>
 <p class="note">% of the working day not booked on a funeral. Darker blue = more available.</p>`}
/* ---------- live tracking ---------- */
function liveInfo(b){const bm=bench(b.from,b.to),p=prog(b),left=bm.km*(1-p),eta=NOWH+bm.min*(1-p)/60;
 if(b.trip.st==='paused'){const lp=b.trip.pauses[b.trip.pauses.length-1];return{cls:'pz',t:`Paused · ${esc(lp?.reason||'')}${lp?.note?' – '+esc(lp.note):''}`,s:`${km1(left)} km to go`}}
 if(p>=1)return{cls:'',t:'Arrived at destination',s:`Booked until ${hm(b.e)}`};
 return{cls:'',t:`En route · ${km1(left)} km to go`,s:`ETA ${hm(eta)} · ${Math.max(1,Math.round(bm.min*(1-p)))} min`}}
function live(){const L2=B.filter(isLive).sort((a,b)=>a.s-b.s);
 return `<h1>Live funeral &amp; vehicle tracking</h1><p class="sub">Vehicles on the road right now, positioned from the Elie Fleet driver app.${demo?' Sample day: positions move in real time.':''}</p>
 <div class="lwrap"><div id="lmap" class="lmap">${MAPERR?'Map could not load.':window.L?'Loading map…':'Map library could not load.'}</div>
 <div class="llist" id="llist">${L2.length?L2.map(b=>{const v=VB(b.v),i=liveInfo(b);return `<button class="ltrip" data-fly="${b.id}" id="lt-${b.id}"><div class="row"><b>${esc(b.cs)} · ${esc(b.fam)}</b><span class="pill p-live">● Live</span></div><span class="note">${esc(v.name)} · ${esc(DB(b.d)?.name||'')}</span><span>${esc(short(b.from))} → ${esc(short(b.to))}</span><span class="st ${i.cls}" data-lt="t">${i.t}</span><span class="note" data-lt="s">${i.s}</span></button>`}).join(''):'<p class="note">No vehicle is on the road right now. Journeys started in the driver app appear here.</p>'}</div></div>
 <p class="note">Road map © OpenStreetMap contributors. Distances use the main road network.</p>`}
let LIVE={};
function initLive(focus){const m=baseMap('lmap');LIVE={m,items:{}};
 B.filter(isLive).forEach(b=>{const v=VB(b.v),pts=rpts(b.from,b.to);if(pts.length<2)return;
  L.polyline(pts,{color:'#1d4e89',weight:5,opacity:.35}).addTo(m);const done=L.polyline([],{color:v.c,weight:5}).addTo(m);
  L.marker(pts[0],{icon:pinIcon('st'),title:PL[b.from]}).addTo(m);L.marker(pts[pts.length-1],{icon:pinIcon(),title:PL[b.to]}).addTo(m).bindTooltip(esc(PL[b.to]));
  const mk=L.marker(pts[0],{icon:vIcon(v,v.name,b.trip.st==='paused'),zIndexOffset:500}).addTo(m).bindPopup(`<b>${esc(b.cs)}</b><br>${esc(b.fam)}<br>${esc(v.name)} · ${esc(DB(b.d)?.name||'')}<br>To ${esc(PL[b.to])}`);
  LIVE.items[b.id]={b,pts,mk,done,pz:b.trip.st==='paused',lag:Object.values(LIVE.items).filter(x=>x.b.cs===b.cs).length*.03}});
 tickLive();if(focus&&LIVE.items[focus]){const it=LIVE.items[focus];m.setView(it.mk.getLatLng(),13,{animate:false});it.mk.openPopup();document.getElementById('lt-'+focus)?.classList.add('sel')}}
function tickLive(){if(!LIVE.m)return;NOWH=nowH();for(const id in LIVE.items){const it=LIVE.items[id],p=Math.max(0,prog(it.b)-(prog(it.b)<1?it.lag:0)),pos=along(it.pts,p);it.mk.setLatLng(pos);
  const cut=[];for(let i=0;i<it.pts.length;i++){if(along(it.pts,p)===it.pts[i])break;cut.push(it.pts[i])}it.done.setLatLngs(p>0?[...partial(it.pts,p),pos]:[]);
  const pz=it.b.trip.st==='paused';if(pz!==it.pz){it.pz=pz;it.mk.setIcon(vIcon(VB(it.b.v),VB(it.b.v).name,pz))}
  const el=document.getElementById('lt-'+id);if(el){const i=liveInfo(it.b);el.querySelector('[data-lt=t]').innerHTML=i.t;el.querySelector('[data-lt=t]').className='st '+i.cls;el.querySelector('[data-lt=s]').textContent=i.s}}}
function partial(pts,f){const out=[pts[0]];let tot=0;const seg=[];for(let i=1;i<pts.length;i++){const d=Math.hypot(pts[i][0]-pts[i-1][0],(pts[i][1]-pts[i-1][1])*.94);seg.push(d);tot+=d}let t=f*tot;for(let i=0;i<seg.length&&t>seg[i];i++){out.push(pts[i+1]);t-=seg[i]}return out}
/* ---------- servicing ---------- */
function service(){const rows=V.map(v=>{const x=OUT[v.id],out=!!x,since=v.odo-v.svcKm,dueO=v.svcO+182;
  return `<tr><td><b>${esc(v.name)}</b><br><span class="note">${esc(v.plate)}</span></td><td>${dlong(day(v.svcO))} ${day(v.svcO).getFullYear()}<br><span class="note">${v.svcKm.toLocaleString('en-GB')} km</span></td>
  <td><span class="${since>8500||dueO<14?'warnline':''}">${Math.max(0,10000-since).toLocaleString('en-GB')} km to go</span><br><span class="note">or by ${dlong(day(dueO))}</span></td>
  <td>${out?`<span class="pill p-mt">${esc(x.kind)}</span><br><span class="note">${dlong(day(off(x.from)))} → ${dlong(day(off(x.to)))}${x.garage?' · '+esc(x.garage):''}${x.note?'<br>'+esc(x.note):''}${x.est?'<br>Estimate '+rs(x.est):''}</span>`:'<span class="pill p-av">On the road</span>'}</td>
  <td class="r"><button class="sw" role="switch" aria-checked="${out}" data-sw="${v.id}" aria-label="Off the road: ${esc(v.name)}"><i></i></button>${out?`<br><button class="btn g s" style="margin-top:6px" data-editout="${v.id}">Edit</button>`:''}</td></tr>`}).join('');
 const H=HIST.slice().sort((a,b)=>off(b.back)-off(a.back));
 return `<h1>Servicing &amp; repairs</h1><p class="sub">Switch a vehicle off the road while it is being serviced or repaired. It is removed from the bookings calendar and cannot be booked for those days. Switching it back records the final cost.</p>${banner()}
 <div class="scroll"><table style="min-width:760px"><thead><tr><th>Vehicle</th><th>Last serviced</th><th>Next service</th><th>Status</th><th class="r">Off the road</th></tr></thead><tbody>${rows}</tbody></table></div>
 <h2 style="margin-top:32px">Insurance, road tax &amp; fitness</h2>${remBanner()}<div class="scroll"><table style="min-width:760px"><thead><tr><th>Vehicle</th>${DOCS.map(d=>`<th>${d[1]}</th>`).join('')}</tr></thead><tbody>${V.map(v=>`<tr><td><b>${esc(v.name)}</b><br><span class="note">${esc(v.plate)}</span></td>${DOCS.map(([k,n])=>{const d=v[k]?off(v[k]):null;return `<td><button class="lnk" style="margin:0;text-align:left;color:${d===null?'var(--mute)':d<0?'var(--red)':d<=30?'var(--warn)':'var(--ink)'}" data-renew="${v.id}" data-k="${k}">${d===null?'Set date':dlong(day(d))+' '+day(d).getFullYear()}</button><br><span class="note">${d===null?'':d<0||d<=30?docTxt(d):'Valid'}</span></td>`}).join('')}</tr>`).join('')}</tbody></table></div>
 <h2 style="margin-top:32px">History</h2><div class="scroll"><table style="min-width:700px"><thead><tr><th>Vehicle</th><th>Type</th><th>Out</th><th>Back</th><th>Garage</th><th>Work done</th><th class="r">Cost</th></tr></thead><tbody>${H.map(h=>`<tr><td>${esc(VB(h.v)?.name)}</td><td>${esc(h.kind)}</td><td style="white-space:nowrap">${dlong(day(off(h.from)))}</td><td style="white-space:nowrap">${dlong(day(off(h.back)))}</td><td>${esc(h.garage)}</td><td>${esc(h.note)}</td><td class="r">${rs(+h.cost||0)}</td></tr>`).join('')}</tbody></table></div>`}
/* ---------- cost report ---------- */
let CR={p:'m',from:iso(day(-89)),to:iso(D0)};
function range(){const y=D0.getFullYear(),m=D0.getMonth();if(CR.p==='m')return[off(iso(new Date(y,m,1))),0,'This month'];if(CR.p==='lm')return[off(iso(new Date(y,m-1,1))),off(iso(new Date(y,m,0))),'Last month'];if(CR.p==='q')return[-89,0,'Last 90 days'];return[off(CR.from),off(CR.to),'Custom']}
function costRows(a,b){return V.map(v=>{const f=v.fuelLog.filter(x=>x.o>=a&&x.o<=b),prev=v.fuelLog.filter(x=>x.o<a).slice(-1)[0],L=f.reduce((s,x)=>s+x.L,0),fc=f.reduce((s,x)=>s+x.cost,0);
 const km=f.length?f[f.length-1].odo-(prev?prev.odo:f[0].odo):0,h=HIST.filter(x=>x.v===v.id&&off(x.back)>=a&&off(x.back)<=b),mt=h.filter(x=>x.kind==='Servicing').reduce((s,x)=>s+(+x.cost||0),0),rp=h.filter(x=>x.kind==='Repairs').reduce((s,x)=>s+(+x.cost||0),0),lc=h.filter(x=>DOCK.includes(x.kind)).reduce((s,x)=>s+(+x.cost||0),0);
 return{v,f,h,L,fc,km,mt,rp,lc,tot:fc+mt+rp+lc,cons:km?(prev?L:L-(f[0]?.L||0))/km*100:0}})}
function costs(){const[a,b,lbl]=range(),R=costRows(a,b),T=k=>R.reduce((s,r)=>s+r[k],0),mx=Math.max(1,...R.map(r=>r.tot));
 return `<h1>Vehicle cost report</h1><p class="sub">Fuel consumption, fuel cost, servicing, repairs, insurance and licences per vehicle.</p>
 <div class="tools"><div class="seg">${[['m','This month'],['lm','Last month'],['q','Last 90 days'],['c','Custom']].map(([k,t])=>`<button class="${CR.p===k?'on':''}" data-crp="${k}">${t}</button>`).join('')}</div>
 ${CR.p==='c'?`<div class="row"><input type="date" data-crf="from" value="${CR.from}" style="width:auto"> → <input type="date" data-crf="to" value="${CR.to}" style="width:auto"></div>`:''}<button class="btn g" data-csv>Copy as CSV</button></div>
 <p class="note" style="margin-top:-6px">${dlong(day(a))} ${day(a).getFullYear()} – ${dlong(day(b))} ${day(b).getFullYear()}</p>
 <div class="stats"><div class="stat"><b>${rs(T('tot'))}</b><span>Total running cost</span></div><div class="stat"><b>${rs(T('fc'))}</b><span>Fuel · ${Math.round(T('L')).toLocaleString('en-GB')} L</span></div><div class="stat"><b>${rs(T('mt'))}</b><span>Servicing</span></div><div class="stat"><b>${rs(T('rp'))}</b><span>Repairs</span></div><div class="stat"><b>${rs(T('lc'))}</b><span>Insurance &amp; licences</span></div><div class="stat"><b>${T('km').toLocaleString('en-GB')} km</b><span>Driven</span></div></div>
 <div class="scroll"><table style="min-width:1040px"><thead><tr><th>Vehicle</th><th class="r">Km driven</th><th class="r">Fuel (L)</th><th class="r">L/100 km</th><th class="r">Fuel cost</th><th class="r">Servicing</th><th class="r">Repairs</th><th class="r">Insurance &amp; licences</th><th class="r">Total</th><th class="r">Rs / km</th><th style="width:170px">Split</th></tr></thead>
 <tbody>${R.map(r=>`<tr><td><b>${esc(r.v.name)}</b><br><span class="note">${esc(r.v.plate)}</span></td><td class="r">${r.km.toLocaleString('en-GB')}</td><td class="r">${r.L}</td><td class="r">${r.cons?r.cons.toFixed(1):'—'}</td><td class="r">${rs(r.fc)}</td><td class="r">${rs(r.mt)}</td><td class="r">${rs(r.rp)}</td><td class="r">${rs(r.lc)}</td><td class="r"><b>${rs(r.tot)}</b></td><td class="r">${r.km?(r.tot/r.km).toFixed(2):'—'}</td>
 <td><div class="sbar" style="width:${Math.max(8,r.tot/mx*100)}%" title="Fuel ${rs(r.fc)} · Servicing ${rs(r.mt)} · Repairs ${rs(r.rp)}"><i style="width:${r.tot?r.fc/r.tot*100:0}%;background:var(--blue)"></i><i style="width:${r.tot?r.mt/r.tot*100:0}%;background:#7fa7d6"></i><i style="width:${r.tot?r.rp/r.tot*100:0}%;background:var(--warn)"></i><i style="width:${r.tot?r.lc/r.tot*100:0}%;background:#8a96a5"></i></div></td></tr>`).join('')}</tbody>
 <tfoot><tr><td>Fleet total</td><td class="r">${T('km').toLocaleString('en-GB')}</td><td class="r">${Math.round(T('L'))}</td><td class="r">${T('km')?(R.reduce((s,r)=>s+r.cons*r.km,0)/T('km')).toFixed(1):'—'}</td><td class="r">${rs(T('fc'))}</td><td class="r">${rs(T('mt'))}</td><td class="r">${rs(T('rp'))}</td><td class="r">${rs(T('lc'))}</td><td class="r">${rs(T('tot'))}</td><td class="r">${T('km')?(T('tot')/T('km')).toFixed(2):'—'}</td><td></td></tr></tfoot></table></div>
 <div class="legend"><span><i style="background:var(--blue)"></i>Fuel</span><span><i style="background:#7fa7d6"></i>Servicing</span><span><i style="background:var(--warn)"></i>Repairs</span><span><i style="background:#8a96a5"></i>Insurance, road tax &amp; fitness</span></div>
 <h2 style="margin-top:28px">Detail by vehicle</h2>${R.map(r=>`<details style="margin-bottom:10px"><summary>${esc(r.v.name)} · ${rs(r.tot)}</summary><div class="scroll"><table style="margin-top:8px;min-width:560px"><tbody>${[...r.f.map(x=>({o:x.o,t:`Fuel · ${x.L} L${x.driver?' · logged by '+esc(DB(x.driver)?.name)+' (app)':''}`,c:x.cost})),...r.h.map(x=>({o:off(x.back),t:`${esc(x.kind)} · ${esc(x.note)} · ${esc(x.garage)}`,c:+x.cost||0}))].sort((p,q)=>p.o-q.o).map(x=>`<tr><td style="white-space:nowrap">${dlong(day(x.o))}</td><td>${x.t}</td><td class="r">${rs(x.c)}</td></tr>`).join('')||'<tr><td class="note">Nothing in this period.</td></tr>'}</tbody></table></div></details>`).join('')}`}
/* ---------- destination benchmark ---------- */
let BMS={all:false,sel:null,p:'m',tol:LS.get('tol',10)};
function routesUsed(){const s=new Set(B.map(b=>rkey(b.from,b.to)));BMADD.forEach(k=>s.add(k));return[...s].filter(k=>{const[a,b]=k.split('|');return a!==b}).sort((x,y)=>mapKm(...x.split('|'))-mapKm(...y.split('|')))}
function recon(){const y=D0.getFullYear(),m=D0.getMonth(),a=BMS.p==='w'?-7:BMS.p==='m'?off(iso(new Date(y,m,1))):-89;
 return B.filter(b=>b.trip&&b.trip.st==='done'&&b.trip.km&&b.o>=a&&b.o<=0).sort((p,q)=>q.o-p.o||q.s-p.s).map(b=>{const bm=bench(b.from,b.to),vk=b.trip.km-bm.km,vp=bm.km?vk/bm.km*100:0;
  const auto=b.trip.autoCause||(b.trip.pauses?.length?R2C[b.trip.pauses[0].reason]||'Unexplained':Math.abs(vp)<=BMS.tol?'Within tolerance':'Unexplained');
  return{b,bm,vk,vp,cause:CAUSEO[b.id]||auto,over:Math.abs(vp)>BMS.tol,cost:vk*VB(b.v).cpk}})}
function benchV(){const rows=routesUsed();if(!BMS.sel||!rows.includes(BMS.sel))BMS.sel=rows.find(k=>k.startsWith('base|')||k.endsWith('|base'))||rows[0];
 const R=recon(),done=k=>R.filter(r=>rkey(r.b.from,r.b.to)===k),sum=f=>R.reduce((s,r)=>s+f(r),0),over=R.filter(r=>r.over),byC={};
 R.filter(r=>r.vk>0).forEach(r=>{byC[r.cause]=(byC[r.cause]||0)+r.vk});const cm=Math.max(1,...Object.values(byC));
 const tb=sum(r=>r.bm.km),ta=sum(r=>r.b.trip.km);
 return `<h1>Destination benchmark</h1><p class="sub">Benchmark distances and times between starting and ending points, then a reconciliation of each completed journey against its benchmark.</p>
 <div class="lwrap"><div><div id="bmap" class="lmap bmap">${MAPERR?'Map could not load.':'Loading map…'}</div><p class="note" id="bmcap" style="margin:6px 0 0"></p></div>
 <div class="box"><h2>Add a route</h2><div class="fg"><label>From<select id="nbf">${PK.map(k=>`<option value="${k}">${esc(PL[k])}</option>`).join('')}</select></label><label>To<select id="nbt">${PK.map((k,i)=>`<option value="${k}" ${i===4?'selected':''}>${esc(PL[k])}</option>`).join('')}</select></label></div><p class="note" id="nbkm"></p><button class="btn s" data-addroute>Add route</button></div></div>
 <h2 style="margin-top:24px">Benchmark routes</h2><p class="note" style="margin-top:-6px">Map distance is measured on the main road network. Set the benchmark km and time the fleet manager accepts; changes are saved.</p>
 <div class="scroll"><table style="min-width:880px"><thead><tr><th>Route (either direction)</th><th class="r">Map distance</th><th class="r">Benchmark km</th><th class="r">Benchmark min</th><th class="r">Trips</th><th class="r">Avg actual</th><th class="r">Avg variance</th><th></th></tr></thead><tbody>${rows.map(k=>{const[a,b]=k.split('|'),bm=bench(a,b),d=done(k),av=d.length?d.reduce((s,r)=>s+r.b.trip.km,0)/d.length:0,vp=d.length?(av-bm.km)/bm.km*100:null;
  return `<tr ${k===BMS.sel?'style="background:var(--sky)"':''}><td><b>${esc(short(a))}</b> ↔ <b>${esc(short(b))}</b>${bm.edited?' <span class="note">· edited</span>':''}</td><td class="r">${km1(mapKm(a,b))} km</td><td class="r"><input class="num" type="number" step="0.1" min="0" data-bmk="${k}" value="${bm.km}"></td><td class="r"><input class="num" type="number" step="1" min="1" data-bmm="${k}" value="${bm.min}"></td><td class="r">${d.length}</td><td class="r">${d.length?km1(av)+' km':'—'}</td><td class="r" style="color:${vp!==null&&Math.abs(vp)>BMS.tol?'var(--warn)':'inherit'}">${vp===null?'—':(vp>0?'+':'')+vp.toFixed(1)+'%'}</td><td class="r"><button class="btn g s" data-showr="${k}">Map</button></td></tr>`}).join('')}</tbody></table></div>
 <div class="tools" style="margin-top:32px"><h2 style="margin:0">Reconciliation · benchmark vs actual</h2><div class="row"><div class="seg">${[['w','Last 7 days'],['m','This month'],['q','Last 90 days']].map(([k,t])=>`<button class="${BMS.p===k?'on':''}" data-bmp="${k}">${t}</button>`).join('')}</div><label class="row" style="gap:6px;font-size:14px">Tolerance <input class="num" type="number" min="0" max="50" data-tol value="${BMS.tol}" style="width:70px">%</label></div></div>
 <div class="stats"><div class="stat"><b>${R.length}</b><span>Journeys completed</span></div><div class="stat"><b>${km1(tb)} km</b><span>Benchmark</span></div><div class="stat"><b>${km1(ta)} km</b><span>Actual (GPS)</span></div><div class="stat"><b>${ta-tb>=0?'+':''}${km1(ta-tb)} km</b><span>Variance ${tb?((ta-tb)/tb*100).toFixed(1):0}%</span></div><div class="stat"><b>${rs(Math.max(0,sum(r=>r.vk>0?r.cost:0)))}</b><span>Extra fuel cost</span></div><div class="stat"><b>${over.length}</b><span>Over ${BMS.tol}% tolerance</span></div></div>
 <h2>Extra km by cause</h2><div class="cbar">${Object.entries(byC).sort((p,q)=>q[1]-p[1]).map(([c,k])=>`<span>${esc(c)}</span><div class="tr"><i style="width:${k/cm*100}%"></i></div><b>${km1(k)} km</b>`).join('')||'<span class="note">No extra km in this period.</span>'}</div>
 <div class="tools" style="margin:22px 0 4px"><h2 style="margin:0">${BMS.all?'All journeys':'Journeys over tolerance'}</h2><button class="btn g s" data-bmall>${BMS.all?'Show only over tolerance ('+over.length+')':'Show all journeys ('+R.length+')'}</button></div><div class="scroll"><table style="min-width:1000px"><thead><tr><th>Date</th><th>Case</th><th>Vehicle · driver</th><th>Route</th><th class="r">Benchmark</th><th class="r">Actual</th><th class="r">Variance</th><th>Cause</th></tr></thead><tbody>${(BMS.all?R:R.filter(r=>r.over)).map(r=>`<tr class="${r.over?'over':''}"><td style="white-space:nowrap">${dlong(day(r.b.o))}</td><td>${esc(r.b.cs)}</td><td>${esc(VB(r.b.v).name)}<br><span class="note">${esc(DB(r.b.d)?.name||'')}</span></td><td>${esc(short(r.b.from))} → ${esc(short(r.b.to))}</td><td class="r">${km1(r.bm.km)}</td><td class="r">${km1(r.b.trip.km)}</td><td class="r" style="color:${r.over?'var(--warn)':'inherit'}"><b>${r.vk>=0?'+':''}${km1(r.vk)}</b><br><span class="note">${r.vp>=0?'+':''}${r.vp.toFixed(1)}%</span></td>
 <td><select data-cause="${r.b.id}" style="min-height:38px;padding:6px 8px">${CAUSES().map(c=>`<option ${c===r.cause?'selected':''}>${esc(c)}</option>`).join('')}<option value="__add">+ Add cause…</option></select>${r.b.trip.pauses?.length?`<div class="note">Driver: ${r.b.trip.pauses.map(p=>`${esc(p.reason)}${p.note?' – '+esc(p.note):''} (${p.mins} min)`).join(', ')}</div>`:''}</td></tr>`).join('')}</tbody></table></div>`}
let BMAP=null;
function initBench(){const m=baseMap('bmap');BMAP={m,layer:L.layerGroup().addTo(m)};drawBench();nbKm()}
function drawBench(){if(!BMAP||!BMS.sel)return;const[a,b]=BMS.sel.split('|'),pts=rpts(a,b);BMAP.layer.clearLayers();if(pts.length<2)return;
 L.polyline(pts,{color:'#1d4e89',weight:6}).addTo(BMAP.layer);L.marker(pts[0],{icon:pinIcon('st')}).addTo(BMAP.layer).bindTooltip(esc(PL[a]),{permanent:true,direction:'top',offset:[0,-14]});L.marker(pts[pts.length-1],{icon:pinIcon()}).addTo(BMAP.layer).bindTooltip(esc(PL[b]),{permanent:true,direction:'top',offset:[0,-20]});
 BMAP.m.fitBounds(L.latLngBounds(pts).pad(.25),{animate:false});const bm=bench(a,b);document.getElementById('bmcap').textContent=`${PL[a]} → ${PL[b]} · map ${km1(mapKm(a,b))} km · benchmark ${km1(bm.km)} km, ${bm.min} min`}
function nbKm(){const f=document.getElementById('nbf'),t=document.getElementById('nbt');if(!f)return;document.getElementById('nbkm').textContent=f.value===t.value?'Choose two different places.':`Map distance ${km1(mapKm(f.value,t.value))} km · suggested time ${bench(f.value,t.value).min} min`}
/* ---------- driver app ---------- */
let APP={d:'d1',tab:'jobs',job:null,sheet:null,toast:''};
const myJobs=d=>B.filter(b=>b.d===d&&b.o>=0&&!(b.o===0&&b.trip&&b.trip.st==='done'&&b.o<0)).filter(b=>b.o>0||b.o===0).sort((a,b)=>a.o-b.o||a.s-b.s);
function appScreen(){const d=DB(APP.d),jobs=myJobs(APP.d),unseen=jobs.filter(b=>!SEEN.includes(b.id));let body='';
 if(APP.tab==='fuel')body=appFuel();
 else if(APP.job){body=appJob(B.find(b=>b.id===APP.job))}
 else{body=`${unseen.map(b=>`<button class="notif" style="border:0;text-align:left;cursor:pointer" data-aj="${b.id}"><span style="font-size:20px">🔔</span><span><b>New case assigned · ${esc(b.cs)}</b>${when(b)} · ${esc(VB(b.v).name)}</span></button>`).join('')}
  <div class="row"><b style="font-size:18px">My cases</b><span class="m note">${jobs.length} upcoming</span></div>
  ${jobs.length?jobs.map(b=>{const v=VB(b.v),st=tripState(b);return `<button class="ac" data-aj="${b.id}"><div class="row"><span class="h">${esc(b.cs)}</span><span class="pill ${isLive(b)?'p-live':st==='Completed'?'p-av':'p-on'}">${isLive(b)?'● '+st:st}</span></div><span class="m">${when(b)}–${hm(b.e)} · ${esc(b.fam)}</span><span>${esc(v.name)} · ${esc(v.plate)}</span><span class="m">${esc(short(b.from))} → ${esc(short(b.to))}</span></button>`}).join(''):'<p class="note">No cases assigned.</p>'}`}
 return `<div class="scr"><div class="abar"><div class="t"><span class="es">Elie Fleet</span><select data-appd aria-label="Signed in as">${DR.map(x=>`<option value="${x.id}" ${x.id===APP.d?'selected':''}>${esc(x.name)}</option>`).join('')}</select></div><div style="font-size:13px;opacity:.8;margin-top:4px">${esc(d.name)} · ${isOff(d.id,0)?'Off duty today':'On duty'} · ${hm(NOWH)}</div></div>
 <div class="abody" id="abody">${body}</div>${APP.toast?`<div class="toast">${esc(APP.toast)}</div>`:''}
 <div class="atabs"><button class="${APP.tab==='jobs'?'on':''}" data-atab="jobs">Cases${unseen.length?` (${unseen.length})`:''}</button><button class="${APP.tab==='fuel'?'on':''}" data-atab="fuel">Log fuel</button></div></div>`}
function appJob(b){if(!b)return'';const v=VB(b.v),bm=bench(b.from,b.to),t=b.trip,st=tripState(b),p=prog(b);
 let ctl='';
 if(APP.sheet){ctl=`<div class="ac"><span class="h">${APP.sheet==='stop'?'Add a stop':'Pause journey'}</span><span class="m">Reason</span><div class="chips">${PAUSEREASONS.map(r=>`<button class="${APP.reason===r?'on':''}" data-areason="${esc(r)}">${esc(r)}</button>`).join('')}</div><label>Details (optional)<input id="anote" placeholder="e.g. family asked to stop at church"></label><div class="row"><button class="btn g s" data-asheet="">Cancel</button><button class="btn s" data-apause ${APP.reason?'':'disabled'}>${APP.sheet==='stop'?'Add stop':'Pause'}</button></div></div>`}
 else if(!t||t.st==='assigned')ctl=`<button class="btn w" data-astart>▶ Start journey</button><p class="m note" style="margin:0;text-align:center">${b.o===0?'Tap when you start driving.':'Scheduled for '+when(b)+'.'}</p>`;
 else if(t.st==='enroute')ctl=`<div class="ac"><div class="row"><span class="big2" id="aleft">${km1(bm.km*(1-p))} km</span><span class="pill p-live">● ${p>=1?'Arrived':'Driving'}</span></div><span class="m" id="aeta">${p>=1?'At '+esc(short(b.to)):'ETA '+hm(NOWH+bm.min*(1-p)/60)}</span><div class="meter"><i id="abar" style="width:${p*100}%"></i></div></div><div class="row" style="flex-wrap:nowrap"><button class="btn g w" data-asheet="stop">+ Add stop</button><button class="btn g w" data-asheet="pause">❚❚ Pause</button></div>${APP.confirmEnd?`<div class="ac" style="border:2px solid var(--red)"><span class="h">You are ${km1(bm.km*(1-p))} km from ${esc(short(b.to))}</span><span class="m">End the journey here? The GPS distance so far will be recorded.</span><div class="row" style="flex-wrap:nowrap"><button class="btn g w" data-anoend>Keep driving</button><button class="btn rd w" data-aend data-force="1">End here</button></div></div>`:'<button class="btn rd w" data-aend>■ End journey</button>'}`;
 else if(t.st==='paused'){const lp=t.pauses[t.pauses.length-1];ctl=`<div class="ac" style="border:2px solid var(--warn)"><span class="h">Paused · ${esc(lp?.reason)}</span>${lp?.note?`<span class="m">${esc(lp.note)}</span>`:''}<span class="m">Since ${hm(t.pauseH)}</span></div><button class="btn w" data-aresume>▶ Resume journey</button><button class="btn rd w" data-aend>■ End journey</button>`}
 else ctl=`<div class="ac"><span class="h">Journey completed</span><dl class="kv sm"><dt>Started</dt><dd>${hm(t.start)}</dd><dt>Ended</dt><dd>${hm(t.end)}</dd><dt>Distance (GPS)</dt><dd>${km1(t.km)} km</dd><dt>Benchmark</dt><dd>${km1(bm.km)} km</dd></dl>${t.pauses?.length?`<span class="m">Stops: ${t.pauses.map(p=>`${esc(p.reason)} (${p.mins} min)`).join(', ')}</span>`:''}</div>`;
 SEEN.includes(b.id)||(SEEN.push(b.id),LS.set('seen',SEEN));
 return `<button class="lnk" style="margin:0;text-align:left" data-aj="">← My cases</button>
 <div class="ac"><div class="row"><span class="h">${esc(b.cs)}</span><span class="pill p-on">${st}</span></div><span>${esc(b.fam)} · ${esc(b.pur)}</span><span class="m">${when(b)}–${hm(b.e)}</span></div>
 <div class="ac"><div class="row" style="flex-wrap:nowrap;gap:12px"><div style="width:110px;flex:none;border-radius:10px;overflow:hidden">${pic(v)}</div><div><span class="h" style="font-size:15px">${esc(v.name)}</span><br><span class="m">${esc(v.plate)} · ${esc(v.fuel)}</span></div></div></div>
 <div class="ac"><div class="route"><i></i><span><b>Start</b> · ${esc(PL[b.from])}</span><span class="ln"></span><span></span><i class="e"></i><span><b>End</b> · ${esc(PL[b.to])}</span></div><span class="m">Benchmark ${km1(bm.km)} km · ${bm.min} min</span><div class="amap" id="amap"></div></div>${ctl}`}
function appFuel(){const v0=(B.find(b=>b.d===APP.d&&b.o===0&&(isLive(b)||b.s>NOWH))||B.find(b=>b.d===APP.d&&b.o===0))?.v||V[0].id,v=VB(APP.fv||v0),pr=v.fuel==='Diesel'?58.9:63.5,mine=FUELX.filter(f=>f.driver===APP.d).slice(-3).reverse();
 return `<div class="ac"><span class="h">Log a fuel fill-up</span><span class="m">Goes straight to the vehicle's fuel record and the cost report.</span>
 <label>Vehicle<select id="fv" data-afv>${V.map(x=>`<option value="${x.id}" ${x.id===v.id?'selected':''}>${esc(x.name)} · ${esc(x.plate)}</option>`).join('')}</select></label>
 <div class="row" style="flex-wrap:nowrap"><label style="flex:1">Litres<input id="fl" type="number" inputmode="decimal" min="1" step="0.1" placeholder="0.0"></label><label style="flex:1">Rs per litre<input id="fp" type="number" inputmode="decimal" step="0.01" value="${pr.toFixed(2)}"></label></div>
 <label>Amount paid (Rs)<input id="fa" type="number" inputmode="decimal" step="1" placeholder="Auto from litres × price"></label>
 <label>Odometer (km)<input id="fo" type="number" inputmode="numeric" value="${v.odo}"></label>
 <label>Filling station<input id="fs" placeholder="e.g. station at Beau Bassin"></label>
 <label>Receipt photo (optional)<input id="fr" type="file" accept="image/*" capture="environment"></label>
 <p class="err" id="ferr" style="margin:0"></p><button class="btn w" data-afuel>Save fill-up</button></div>
 ${mine.length?`<div class="ac"><span class="h" style="font-size:15px">My recent fill-ups</span>${mine.map(f=>`<span class="m">${dlong(day(off(f.date)))} · ${esc(VB(f.v)?.name)} · ${f.L} L · ${rs(f.cost)}</span>`).join('')}</div>`:''}`}
function appView(){return `<h1>Elie Fleet · driver app</h1><p class="sub">What each driver sees on their phone. Choose a driver at the top of the phone to switch.</p>
 <div class="appwrap"><div class="phone" id="phone">${appScreen()}</div>
 <div class="side"><h2>How it works</h2><ol><li>When a case is assigned to a driver (Bookings or Drivers tab), it arrives in the app as a notification.</li><li>The driver opens the case to see the vehicle, start and end points, and the benchmark distance.</li><li><b>Start journey</b> turns on live GPS — the vehicle appears on Live tracking.</li><li><b>Add stop</b> or <b>Pause</b> asks for a reason, which feeds the benchmark reconciliation.</li><li><b>End journey</b> records the GPS distance against the benchmark.</li><li><b>Log fuel</b> adds the fill-up straight to the vehicle's fuel record and the cost report.</li></ol><p class="note">${demo?'Sample day: journeys started here move 10× faster so you can watch them on Live tracking.':'Journeys started here move 10× faster in this prototype so you can watch them on Live tracking.'}</p></div></div>`}
let AMAP=null;
function initAppMap(){const b=B.find(x=>x.id===APP.job);if(!b)return;const m=baseMap('amap');m.attributionControl.remove();const pts=rpts(b.from,b.to);if(pts.length<2)return;
 L.polyline(pts,{color:'#1d4e89',weight:4}).addTo(m);L.marker(pts[0],{icon:pinIcon('st')}).addTo(m);L.marker(pts[pts.length-1],{icon:pinIcon()}).addTo(m);
 const mk=L.marker(along(pts,b.trip&&b.trip.st==='done'?(b.trip.endP??1):prog(b)),{icon:vIcon(VB(b.v),'')}).addTo(m);m.fitBounds(L.latLngBounds(pts).pad(.2),{animate:false});AMAP={b,pts,mk}}
function tickApp(){if(!AMAP||APP.job!==AMAP.b.id)return;NOWH=nowH();const b=AMAP.b,p=prog(b),bm=bench(b.from,b.to);AMAP.mk.setLatLng(along(AMAP.pts,p));
 const l=document.getElementById('aleft');if(l){l.textContent=km1(bm.km*(1-p))+' km';document.getElementById('aeta').textContent=p>=1?'At '+short(b.to):'ETA '+hm(NOWH+bm.min*(1-p)/60);document.getElementById('abar').style.width=p*100+'%'}}
function rerenderApp(){MAPS.forEach(m=>{try{m.stop();m.remove()}catch(e){}});MAPS=[];AMAP=null;const ph=document.getElementById('phone');if(!ph)return render();const sc=document.getElementById('abody')?.scrollTop||0;ph.innerHTML=appScreen();const ab=document.getElementById('abody');if(ab)ab.scrollTop=APP.confirmEnd||APP.sheet?ab.scrollHeight:sc;startMaps();badge()}
/* ================= render ================= */
function badge(){const rn=reminders().length,fa=document.querySelector('nav a[data-v=fleet]');fa.innerHTML='Fleet'+(rn?`<span class="bd" title="Renewal reminders">${rn}</span>`:'');const n=B.filter(isLive).length;const a=document.querySelector('nav a[data-v=live]');a.innerHTML='Live tracking'+(n?`<span class="bd">${n}</span>`:'')}
function render(){NOWH=nowH();recalc();const h=location.hash.slice(1)||'fleet';let view=h.startsWith('veh-')?'veh':h.startsWith('live')?'live':['fleet','bookings','drivers','service','costs','bench','app'].includes(h)?h:'fleet';
 document.querySelectorAll('nav a').forEach(a=>a.classList.toggle('on',a.dataset.v===(view==='veh'?'fleet':view)));hidePop(true);
 MAPS.forEach(m=>{try{m.stop();m.remove()}catch(e){}});MAPS=[];LIVE={};BMAP=null;AMAP=null;
 M.innerHTML=({veh:()=>vehicle(h.slice(4)),bookings,drivers,service,live,costs,bench:benchV,app:appView}[view]||fleet)()+'<footer>Preview module with sample vehicles, drivers, bookings and costs — not yet linked to the ERP database. Road map data © OpenStreetMap contributors.</footer>';
 startMaps();badge();document.querySelector('nav a.on')?.scrollIntoView({inline:'center',block:'nearest'});document.getElementById('clock').textContent=(demo?'Sample day · ':'')+dlong(D0)+' · '+hm(NOWH)}
const flash=t=>{const a=document.createElement('p');a.className='alert';a.textContent=t;M.prepend(a)};
/* ================= pop-up ================= */
const pop=document.getElementById('pop');let pinned=false;
function showPop(el){const b=B.find(x=>x.id===el.dataset.b);if(!b)return;const v=VB(b.v),lv=isLive(b),bm=bench(b.from,b.to);
 pop.innerHTML=`<div class="row"><b>${esc(b.cs)}</b>${lv?'<span class="pill p-live">● Live</span>':`<span class="pill p-off">${tripState(b)}</span>`}</div><div>${esc(b.fam)}</div><div class="note">${esc(b.pur)}</div>
 <dl class="kv sm"><dt>From</dt><dd>${esc(PL[b.from])}</dd><dt>To</dt><dd>${esc(PL[b.to])}</dd><dt>Benchmark</dt><dd>${km1(bm.km)} km · ${bm.min} min</dd>${b.trip&&b.trip.st==='done'?`<dt>Actual</dt><dd>${km1(b.trip.km)} km</dd>`:''}<dt>Time</dt><dd>${dlong(day(b.o))}, ${hm(b.s)}–${hm(b.e)}</dd><dt>Vehicle</dt><dd>${esc(v.name)}</dd><dt>Driver</dt><dd>${esc(DB(b.d)?.name||'—')}</dd></dl>
 ${lv?`<a class="btn s" href="#live-${b.id}">Open live tracking</a>`:''}${b.trip&&b.trip.st!=='assigned'?'':`<button class="btn g s" data-edit="${b.id}">Edit booking</button>`}`;
 pop.hidden=false;const r=el.getBoundingClientRect(),w=pop.offsetWidth,h=pop.offsetHeight;
 let x=Math.min(innerWidth-w-8,Math.max(8,r.left)),y=r.bottom+6;if(y+h>innerHeight-8)y=Math.max(8,r.top-h-6);pop.style.left=x+'px';pop.style.top=y+'px'}
function hidePop(force){if(pinned&&!force)return;pinned=false;pop.hidden=true}
let ht;
M.addEventListener('mouseover',e=>{const el=e.target.closest('[data-b]');if(el&&!pinned){clearTimeout(ht);showPop(el)}});
M.addEventListener('mouseout',e=>{if(e.target.closest('[data-b]')&&!pinned)ht=setTimeout(()=>{if(!pop.matches(':hover'))hidePop()},180)});
pop.addEventListener('mouseleave',()=>{if(!pinned)hidePop()});
M.addEventListener('focusin',e=>{const el=e.target.closest('[data-b]');if(el)showPop(el)});
document.addEventListener('click',e=>{if(!pop.hidden&&!pop.contains(e.target)&&!e.target.closest('[data-b]'))hidePop(true)});
pop.addEventListener('click',e=>{const b=e.target.closest('[data-edit]');if(b){hidePop(true);openForm({edit:b.dataset.edit})}else if(e.target.closest('a'))hidePop(true)});
/* ================= forms ================= */
const md=document.getElementById('modal'),mb=document.getElementById('mBody'),me=document.getElementById('mErr'),mt=document.getElementById('mTitle'),ms=document.getElementById('mSave');
let mode=null;
const tnum=x=>{const[a,b]=String(x).split(':');return +a+ +b/60};
function vehOpts(){const f=Object.fromEntries(new FormData(document.getElementById('form'))),o=off(f.date),s=tnum(f.s),e=tnum(f.e),sel=mb.querySelector('[name=v]'),cur=sel.value;
 sel.innerHTML=V.filter(v=>!isOut(v.id,o)).map(v=>{const c=clash('v',v.id,o,s,e,mode.edit),bad=docBad(v,o);return `<option value="${v.id}" ${c||bad.length?'disabled':''} ${v.id===cur?'selected':''}>${esc(v.name)}${bad.length?' — '+bad.join(', ').toLowerCase()+' expired':c?' — booked '+hm(c.s)+'–'+hm(c.e):''}</option>`}).join('');
 if(sel.selectedOptions[0]?.disabled||!sel.value){const ok=[...sel.options].find(x=>!x.disabled);if(ok)sel.value=ok.value}
 const ds=mb.querySelector('[name=d]'),dc=ds.value;ds.innerHTML=DR.map(d=>{const o1=isOff(d.id,o),c=clash('d',d.id,o,s,e,mode.edit);return `<option value="${d.id}" ${o1||c?'disabled':''} ${d.id===dc?'selected':''}>${esc(d.name)}${o1?' — off duty':c?' — on '+esc(c.cs):''}</option>`}).join('');
 if(ds.selectedOptions[0]?.disabled){const ok=[...ds.options].find(x=>!x.disabled);if(ok)ds.value=ok.value}
 const bm=bench(f.from,f.to);document.getElementById('fbm').textContent=f.from===f.to?'Start and end must differ.':`Benchmark ${km1(bm.km)} km · ${bm.min} min`}
function openForm(p){me.textContent='';const ed=p.edit?B.find(b=>b.id===p.edit):null;mode={t:'book',edit:ed?.id};
 mt.textContent=ed?'Edit booking':p.d?'Assign funeral case':'New booking';ms.textContent=ed?'Save booking':'Save and notify driver';
 const dt=ed?iso(day(ed.o)):iso(day(cal.m==='day'&&location.hash==='#bookings'?cal.o:0)),h0=Math.min(17,Math.ceil(NOWH+.5)),s=ed?ed.s:h0,e=ed?ed.e:h0+2;
 mb.innerHTML=`<label class="w">Funeral case<input name="cs" value="${esc(ed?.cs||'ES-2026-')}" required></label><label class="w">Family<input name="fam" value="${esc(ed?.fam||'')}" placeholder="Famille …"></label>
 <label>Date<input type="date" name="date" value="${dt}" required></label><label>Purpose<select name="pur">${PURS.map(x=>`<option ${ed?.pur===x?'selected':''}>${x}</option>`).join('')}</select></label>
 <label>From<input type="time" name="s" value="${hm(s)}" required></label><label>To<input type="time" name="e" value="${hm(e)}" required></label>
 <label>Start point<select name="from">${PK.map(k=>`<option value="${k}" ${(ed?.from||'base')===k?'selected':''}>${esc(PL[k])}</option>`).join('')}</select></label>
 <label>End point<select name="to">${PK.map(k=>`<option value="${k}" ${(ed?.to||'qb')===k?'selected':''}>${esc(PL[k])}</option>`).join('')}</select></label>
 <p class="bmline w" id="fbm" style="margin:0"></p>
 <label>Vehicle<select name="v"><option value="${esc(ed?.v||p.v||'')}" selected></option></select></label>
 <label>Driver<select name="d"><option value="${esc(ed?.d||p.d||'')}" selected></option></select></label>
 <p class="note w" style="margin:0">Vehicles already booked at that time, or off the road, cannot be chosen — no double booking.</p>`;
 vehOpts();md.hidden=false;mb.querySelector('input').focus()}
function openOut(vid){const x=OUT[vid];mode={t:'out',v:vid};me.textContent='';mt.textContent='Off the road · '+VB(vid).name;ms.textContent=x?'Save':'Take off the road';
 mb.innerHTML=`<label class="w">Reason<select name="kind">${['Servicing','Repairs'].map(k=>`<option ${x?.kind===k?'selected':''}>${k}</option>`).join('')}</select></label>
 <label>From<input type="date" name="from" value="${x?.from||iso(D0)}" required></label><label>Expected back<input type="date" name="to" value="${x?.to||iso(day(1))}" required></label>
 <label class="w">Garage<input name="garage" value="${esc(x?.garage||'')}" placeholder="Garage name"></label><label class="w">Work to be done<input name="note" value="${esc(x?.note||'')}" placeholder="e.g. brakes, 10,000 km service"></label><label class="w">Estimated cost (Rs)<input type="number" name="est" min="0" value="${x?.est||''}"></label>`;
 md.hidden=false;mb.querySelector('select').focus()}
const BODYN={hearse:'Hearse',limo:'Limousine',mpv:'Family car / MPV',van:'Van'},TYPES=['Hearse','Family limousine','Family car','Body transfer','Repatriation / transfer','Other'];
function openVeh(id){const v=id?VB(id):null;mode={t:'veh',id};me.textContent='';mt.textContent=v?'Edit · '+v.name:'Add a vehicle';ms.textContent=v?'Save':'Add to fleet';
 const sel=(n,opts,cur)=>`<select name="${n}">${opts.map(([k,t])=>`<option value="${esc(k)}" ${k===cur?'selected':''}>${esc(t)}</option>`).join('')}</select>`;
 mb.innerHTML=`<label class="w">Display name<input name="name" value="${esc(v?.name||'')}" placeholder="e.g. Mercedes Hearse II" required></label>
 <label>Number plate<input name="plate" value="${esc(v?.plate||'')}" required></label><label>Year<input type="number" name="year" min="1980" max="2030" value="${v?.year||D0.getFullYear()}"></label>
 <label>Make<input name="make" value="${esc(v?.make||'')}" required></label><label>Model<input name="model" value="${esc(v?.model||'')}"></label>
 <label>Use<${'s'}elect name="type">${TYPES.map(t=>`<option ${v?.type===t?'selected':''}>${t}</option>`).join('')}</select></label><label>Shape (for the drawing)${sel('body',Object.entries(BODYN),v?.body||'hearse')}</label>
 <label>Engine (cc)<input type="number" name="cc" min="0" value="${v?.cc||''}"></label><label>Fuel${sel('fuel',[['Diesel','Diesel'],['Petrol','Petrol'],['Hybrid','Hybrid']],v?.fuel||'Diesel')}</label>
 <label>Seats<input type="number" name="seats" min="1" value="${v?.seats||2}"></label><label>Expected fuel use (L/100 km)<input type="number" step="0.1" name="l100" value="${v?.l100||10}"></label>
 <label>Colour name<input name="paintName" value="${esc(v?.paintName||'')}" placeholder="e.g. Black"></label><label>Colour<input type="color" name="paint" value="${v?.paint||'#15181d'}" style="padding:4px"></label>
 ${v?'':`<label>Odometer now (km)<input type="number" name="odo0" min="0" value="0"></label><label>Last serviced on<input type="date" name="svcDate" value="${iso(D0)}"></label><label class="w">Odometer at last service (km)<input type="number" name="svcKm" min="0" value="0"></label>`}
 <label>Insurance expires<input type="date" name="ins" value="${v?.ins||''}"></label><label>Road tax expires<input type="date" name="tax" value="${v?.tax||''}"></label><label>Fitness expires<input type="date" name="fit" value="${v?.fit||''}"></label>
 <p class="note w" style="margin:0">${v?'':'Add photos on the vehicle page after saving.'}</p>`;
 md.hidden=false;mb.querySelector('input').focus()}
function openRenew(id,k){const v=VB(id),n=DOCS.find(d=>d[0]===k)[1],cur=v[k];mode={t:'renew',id,k,n};me.textContent='';mt.textContent=`${n} · ${v.name}`;ms.textContent='Save renewal';
 const nx=cur?new Date(Math.max(new Date(cur+'T00:00'),D0)):new Date(D0);nx.setFullYear(nx.getFullYear()+1);
 mb.innerHTML=`<p class="w" style="margin:0">${cur?`Current expiry: <b>${dlong(day(off(cur)))} ${day(off(cur)).getFullYear()}</b> · ${docTxt(off(cur))}`:'No date recorded yet.'}</p>
 <label>New expiry date<input type="date" name="exp" value="${iso(nx)}" required></label><label>Paid on<input type="date" name="paid" value="${iso(D0)}"></label>
 <label>Cost (Rs)<input type="number" name="cost" min="0" placeholder="0"></label><label>${k==='ins'?'Insurer / policy no.':k==='tax'?'Receipt no.':'Testing centre / certificate no.'}<input name="ref"></label>
 <p class="note w" style="margin:0">The cost goes to the cost report under insurance &amp; licences.</p>`;
 md.hidden=false;mb.querySelector('input').focus()}
function openBack(vid){const x=OUT[vid];mode={t:'back',v:vid};me.textContent='';mt.textContent='Back on the road · '+VB(vid).name;ms.textContent='Confirm';
 mb.innerHTML=`<label>Back on<input type="date" name="back" value="${iso(D0)}" required></label><label>Final cost (Rs)<input type="number" name="cost" min="0" value="${x.est||''}" required></label><label class="w">Work done<input name="note" value="${esc(x.note||'')}"></label><label class="w">Odometer at return (km)<input type="number" name="km" value="${VB(vid).odo}"></label>`;
 md.hidden=false;mb.querySelector('input').focus()}
mb.addEventListener('change',e=>{if(mode?.t==='book'&&['date','s','e','from','to'].includes(e.target.name))vehOpts()});
document.getElementById('mCancel').onclick=()=>{md.hidden=true;render()};
md.addEventListener('click',e=>{if(e.target===md){md.hidden=true;render()}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){md.hidden=true;hidePop(true)}});
document.getElementById('form').addEventListener('submit',e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.target));
 if(mode.t==='out'){if(off(f.to)<off(f.from))return me.textContent='Expected back must be on or after the start date.';OUT[mode.v]={kind:f.kind,from:f.from,to:f.to,garage:f.garage.trim(),note:f.note.trim(),est:+f.est||0};saveSvc();md.hidden=true;return render()}
 if(mode.t==='veh'){const keys=['name','plate','year','make','model','type','body','cc','fuel','seats','l100','paintName','paint','ins','tax','fit'],x={};keys.forEach(k=>x[k]=['year','cc','seats','l100'].includes(k)?+f[k]||0:(f[k]||'').trim());if(!x.name||!x.plate||!x.make)return me.textContent='Name, plate and make are required.';
  if(mode.id){VEDIT[mode.id]={...(VEDIT[mode.id]||{}),...x};LS.set('vedit',VEDIT);Object.assign(VB(mode.id),x);md.hidden=true;return render()}
  const nv={...x,id:'v'+Date.now(),odo0:+f.odo0||0,svcDate:f.svcDate||iso(D0),svcKm:+f.svcKm||+f.odo0||0};VX.push(nv);if(!LS.set('vehicles',VX))flash('Vehicle added for now, but this browser could not keep it.');V.push(mkCustom(nv,VX.length-1));md.hidden=true;location.hash='veh-'+nv.id;return render()}
 if(mode.t==='renew'){const v=VB(mode.id);VEDIT[mode.id]={...(VEDIT[mode.id]||{}),[mode.k]:f.exp};LS.set('vedit',VEDIT);v[mode.k]=f.exp;HIST.push({v:mode.id,kind:mode.n,from:f.paid||iso(D0),back:f.paid||iso(D0),garage:f.ref.trim(),note:'Renewed to '+dlong(day(off(f.exp)))+' '+day(off(f.exp)).getFullYear(),cost:+f.cost||0,km:0});saveSvc();md.hidden=true;return render()}
 if(mode.t==='back'){const x=OUT[mode.v];HIST.push({v:mode.v,kind:x.kind,from:x.from,back:f.back,garage:x.garage,note:f.note.trim()||x.note,cost:+f.cost||0,km:x.kind==='Servicing'?+f.km||VB(mode.v).odo:0});delete OUT[mode.v];saveSvc();md.hidden=true;return render()}
 const s=tnum(f.s),en=tnum(f.e),o=off(f.date);
 if(en<=s)return me.textContent='End time must be after start time.';
 if(f.from===f.to)return me.textContent='Start and end points must be different.';
 if(!f.v)return me.textContent='No vehicle is free at that time.';
 if(isOut(f.v,o))return me.textContent=VB(f.v).name+' is off the road that day.';
 if(docBad(VB(f.v),o).length)return me.textContent=`${VB(f.v).name}: ${docBad(VB(f.v),o).join(', ').toLowerCase()} expired on that date. Renew it first.`;
 const cv=clash('v',f.v,o,s,en,mode.edit);if(cv)return me.textContent=`${VB(f.v).name} is already booked ${hm(cv.s)}–${hm(cv.e)} (${cv.cs}). No double booking.`;
 if(!f.d||isOff(f.d,o))return me.textContent='Choose a driver who is on duty that day.';
 const cd=clash('d',f.d,o,s,en,mode.edit);if(cd)return me.textContent=`${DB(f.d).name} is already on ${cd.cs} at that time.`;
 const old=mode.edit?B.find(b=>b.id===mode.edit):null;
 const nb={id:old&&old.id.startsWith('n')?old.id:'n'+Date.now(),v:f.v,d:f.d,o,date:f.date,s,e:en,pur:f.pur,from:f.from,to:f.to,cs:f.cs.trim(),fam:f.fam.trim()||'—'};
 if(old){B=B.filter(b=>b.id!==old.id);if(!old.id.startsWith('n')){DEL.push(old.id);LS.set('removed',DEL)}}
 if(!old||old.d!==nb.d){SEEN=SEEN.filter(x=>x!==nb.id);LS.set('seen',SEEN)}
 const i=ADDED.findIndex(b=>b.id===nb.id);i<0?ADDED.push(nb):ADDED.splice(i,1,nb);LS.set('added',ADDED);B.push(nb);md.hidden=true;render()});
/* ================= photos ================= */
function addPhotos(id,files){let n=files.length;[...files].forEach(file=>{const fr=new FileReader();fr.onload=()=>{const im=new Image();im.onload=()=>{const k=Math.min(1,900/im.width),c=document.createElement('canvas');c.width=im.width*k;c.height=im.height*k;c.getContext('2d').drawImage(im,0,0,c.width,c.height);
 (PH[id]=PH[id]||[]).push(c.toDataURL('image/jpeg',.78));if(--n===0){render();savePhotos()}};im.onerror=()=>{if(--n===0){render();savePhotos()}};im.src=fr.result};fr.readAsDataURL(file)})}
/* ================= events ================= */
M.addEventListener('click',e=>{const el=e.target.closest('[data-b]');
 if(el){const b=B.find(x=>x.id===el.dataset.b);if(b&&isLive(b)){location.hash='live-'+b.id;return}pinned=false;showPop(el);pinned=true;return}
 const b=e.target.closest('button');if(!b)return;const d=b.dataset;
 if(d.veh){location.hash='veh-'+d.veh;scrollTo({top:0})}
 else if(d.go)location.hash=d.go;
 else if(d.editph!==undefined){editPh=!editPh;render()}
 else if(d.addveh!==undefined)openVeh(null);
 else if(d.editveh)openVeh(d.editveh);
 else if(d.renew)openRenew(d.renew,d.k);
 else if(d.rmph){PH[d.rmph].splice(+d.i,1);if(!PH[d.rmph].length)delete PH[d.rmph];savePhotos();render()}
 else if(d.mainph){const a=PH[d.mainph],[x]=a.splice(+d.i,1);a.unshift(x);savePhotos();render()}
 else if(d.cm){cal.m=d.cm;render()}
 else if(d.step!==undefined){const n=+d.step;if(!n)cal.o=0;else if(cal.m==='day')cal.o+=n;else if(cal.m==='week')cal.o+=7*n;else{const x=day(cal.o);cal.o=off(iso(new Date(x.getFullYear(),x.getMonth()+n,1)))}render()}
 else if(d.day!==undefined){cal={m:'day',o:+d.day};render()}
 else if(d.dstep!==undefined){drvO=+d.dstep?drvO+ +d.dstep:0;render()}
 else if(d.new!==undefined)openForm({v:d.new});
 else if(d.edit)openForm({edit:d.edit});
 else if(d.assign)openForm({d:d.assign});
 else if(d.editout)openOut(d.editout);
 else if(d.sw){OUT[d.sw]?openBack(d.sw):openOut(d.sw)}
 else if(d.fly){const it=LIVE.items?.[d.fly];document.querySelectorAll('.ltrip').forEach(x=>x.classList.toggle('sel',x===b));if(it){LIVE.m.flyTo(it.mk.getLatLng(),13.5,{duration:.8});it.mk.openPopup()}}
 else if(d.crp){CR.p=d.crp;render()}
 else if(d.csv!==undefined){const[a,z]=range(),R=costRows(a,z),csv=['Vehicle,Plate,Km driven,Fuel L,L/100km,Fuel cost,Servicing,Repairs,Insurance & licences,Total,Rs per km',...R.map(r=>[r.v.name,r.v.plate,r.km,r.L,r.cons.toFixed(1),Math.round(r.fc),r.mt,r.rp,r.lc,Math.round(r.tot),r.km?(r.tot/r.km).toFixed(2):''].join(','))].join('\n');
  navigator.clipboard.writeText(csv).then(()=>{b.textContent='Copied ✓';setTimeout(()=>b.textContent='Copy as CSV',1600)},()=>{b.textContent='Copy blocked'})}
 else if(d.showr){BMS.sel=d.showr;render();document.getElementById('bmap')?.scrollIntoView({behavior:'smooth',block:'center'})}
 else if(d.addroute!==undefined){const f=document.getElementById('nbf').value,t=document.getElementById('nbt').value;if(f===t)return;const k=rkey(f,t);if(!BMADD.includes(k)){BMADD.push(k);LS.set('bmadd',BMADD)}BMS.sel=k;render()}
 else if(d.bmp){BMS.p=d.bmp;render()}
 else if(d.bmall!==undefined){BMS.all=!BMS.all;render()}
 /* driver app */
 else if(d.aj!==undefined){APP.confirmEnd=false;APP.job=d.aj||null;APP.sheet=null;APP.tab='jobs';APP.toast='';rerenderApp()}
 else if(d.atab){APP.tab=d.atab;APP.job=null;APP.sheet=null;APP.toast='';rerenderApp()}
 else if(d.astart!==undefined){const j=B.find(x=>x.id===APP.job);j.trip={st:'enroute',startTs:Date.now(),pausedMs:0,speed:10,pauses:[],start:nowH()};saveTrip(j);APP.toast='Journey started · live GPS on';rerenderApp()}
 else if(d.asheet!==undefined){APP.sheet=d.asheet||null;APP.reason=null;rerenderApp()}
 else if(d.areason){APP.reason=d.areason;const n=document.getElementById('anote')?.value;rerenderApp();if(n)document.getElementById('anote').value=n}
 else if(d.apause!==undefined){const j=B.find(x=>x.id===APP.job),note=document.getElementById('anote')?.value.trim()||'';
  if(APP.sheet==='stop'){j.trip.pauses.push({reason:APP.reason,note,mins:0,kind:'stop'});j.trip.extraKm=(j.trip.extraKm||0)+.8+Math.random()*1.5;APP.toast='Stop added'}
  else{j.trip.st='paused';j.trip.pauseTs=Date.now();j.trip.pauseH=nowH();j.trip.pauses.push({reason:APP.reason,note,mins:0,kind:'pause'});APP.toast='Journey paused'}
  APP.sheet=null;saveTrip(j);rerenderApp()}
 else if(d.anoend!==undefined){APP.confirmEnd=false;rerenderApp()}
 else if(d.aresume!==undefined){const j=B.find(x=>x.id===APP.job),t=j.trip,ms=Date.now()-t.pauseTs;t.pausedMs=(t.pausedMs||0)+ms;t.pauses[t.pauses.length-1].mins=Math.max(1,Math.round(ms/6e4*(t.speed||1)));t.st='enroute';saveTrip(j);APP.toast='Journey resumed';rerenderApp()}
 else if(d.aend!==undefined){const j=B.find(x=>x.id===APP.job),t=j.trip,bm=bench(j.from,j.to);if(prog(j)<.9&&!d.force){APP.confirmEnd=true;return rerenderApp()}APP.confirmEnd=false;if(t.st==='paused'){const ms=Date.now()-t.pauseTs;t.pausedMs+=ms;t.pauses[t.pauses.length-1].mins=Math.max(1,Math.round(ms/6e4*(t.speed||1)))}
  const p=prog(j);t.km=Math.round((bm.km*Math.max(p,.05)*(1+(Math.random()-.4)*.06)+(t.extraKm||0))*10)/10;t.endP=p;t.st='done';t.end=nowH();t.start=t.start||j.s;saveTrip(j);APP.toast=`Journey ended · ${km1(t.km)} km recorded`;rerenderApp()}
 else if(d.afuel!==undefined){const g=id=>document.getElementById(id),L=+g('fl').value,pr=+g('fp').value,amt=+g('fa').value||Math.round(L*pr),od=+g('fo').value,v=VB(g('fv').value);
  if(!(L>0))return g('ferr').textContent='Enter the litres.';const lo=v.fuelLog.length?v.fuelLog[v.fuelLog.length-1].odo:0;if(od<lo)return g('ferr').textContent='Odometer is lower than the last reading ('+lo.toLocaleString('en-GB')+' km).';
  FUELX.push({v:v.id,date:iso(D0),L,pr,cost:amt,odo:od,station:g('fs').value.trim(),driver:APP.d,src:'Driver app'});LS.set('fuel',FUELX);recalc();APP.toast=`Fill-up saved to ${v.name} · ${rs(amt)}`;rerenderApp()}});
M.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches('[data-b]')){e.preventDefault();e.target.click()}});
M.addEventListener('change',e=>{const t=e.target;
 if(t.dataset.photo&&t.files.length)return addPhotos(t.dataset.photo,t.files);
 if(t.dataset.crf){CR[t.dataset.crf]=t.value;return render()}
 if(t.dataset.bmk||t.dataset.bmm){const k=t.dataset.bmk||t.dataset.bmm,[a,b]=k.split('|'),cur=bench(a,b);BM[k]={km:t.dataset.bmk?Math.max(0,+t.value):cur.km,min:t.dataset.bmm?Math.max(1,Math.round(+t.value)):cur.min};LS.set('bm',BM);BMS.sel=k;return render()}
 if(t.dataset.tol!==undefined){BMS.tol=Math.max(0,+t.value||0);LS.set('tol',BMS.tol);return render()}
 if(t.dataset.cause){if(t.value==='__add'){const td=t.parentNode;t.hidden=true;td.insertAdjacentHTML('afterbegin',`<div class="row" style="flex-wrap:nowrap"><input data-newcause="${t.dataset.cause}" placeholder="New cause" style="min-height:38px;padding:6px 8px"><button class="btn s" data-okcause="${t.dataset.cause}">Add</button></div>`);td.querySelector('input').focus();return}CAUSEO[t.dataset.cause]=t.value;LS.set('cause',CAUSEO);return render()}
 if(t.id==='nbf'||t.id==='nbt')return nbKm();
 if(t.dataset.appd!==undefined){APP.d=t.value;APP.job=null;APP.sheet=null;APP.toast='';APP.fv=null;return rerenderApp()}
 if(t.dataset.afv!==undefined){APP.fv=t.value;const v=VB(t.value);document.getElementById('fo').value=v.odo;document.getElementById('fp').value=(v.fuel==='Diesel'?58.9:63.5).toFixed(2)}});
M.addEventListener('input',e=>{if(e.target.id==='fl'||e.target.id==='fp'){const L=+document.getElementById('fl').value,p=+document.getElementById('fp').value;if(L&&p)document.getElementById('fa').placeholder='Rs '+Math.round(L*p).toLocaleString('en-GB')}});
M.addEventListener('click',e=>{const b=e.target.closest('[data-okcause]');if(!b)return;const id=b.dataset.okcause,v=M.querySelector(`[data-newcause="${id}"]`).value.trim();if(!v)return;if(!CAUSES().includes(v)){CAUSEX.push(v);LS.set('causes',CAUSEX)}CAUSEO[id]=v;LS.set('cause',CAUSEO);render()});
addEventListener('hashchange',()=>{md.hidden=true;render();scrollTo({top:0})});
setInterval(()=>{if(document.hidden)return;if(LIVE.m)tickLive();if(AMAP)tickApp();},2000);
setInterval(()=>{if(APP.toast&&document.getElementById('phone')){APP.toast='';const t=document.querySelector('.toast');if(t)t.remove()}},4000);
fetch('map.json').then(r=>{if(!r.ok)throw 0;return r.json()}).then(d=>{MAP=d;startMaps()}).catch(()=>{MAPERR=true;document.querySelectorAll('#lmap,#bmap').forEach(x=>x.textContent='Map could not load.')});
render();
}
