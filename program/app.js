(() => {
  "use strict";
  // The tour has a page of its own with a sample house. What happens there is kept nowhere, not even in this browser.
  const touring = globalThis.location?.search==="?tour";
  function browserStore(name) {
    if(touring){const kept=new Map();return {getItem:key=>kept.get(key)??null,setItem:(key,value)=>{kept.set(key,value);},removeItem:key=>{kept.delete(key);}};}
    try{return globalThis[name];}catch{return null;}
  }
  const localStorage = browserStore("localStorage"), sessionStorage = browserStore("sessionStorage");
  const STORAGE_KEY = "panelbook-workspace-v4";
  const SORT_KEY = "panelbook-sort-preference-v1";
  const MOBILE_VIEW_KEY = "panelbook-mobile-view-v1";
  // The circuit table opens from the breaker map; it has no tab of its own.
  const MOBILE_VIEWS = ["layout","points","circuits"];
  const phone = window.matchMedia("(max-width:700px)");
  const touch = window.matchMedia("(pointer:coarse)");
  const calm = window.matchMedia("(prefers-reduced-motion:reduce)");
  const SORT_FIELDS = {circuits:["assignment","name","voltage","amps","gauge","labelMode"],points:["circuitId","name","room","location","id"]};
  const SORT_WORDS = {assignment:"Breaker",circuitId:"Breaker",name:"Name",voltage:"Voltage",amps:"Amps",gauge:"Wire",labelMode:"Directory shows",room:"Room",location:"Location notes",id:"No."};
  // Cautious household limits in amps, the 60 °C column. Wire is copper unless its circuit says aluminum.
  const WIRE_SIZES = ["14","12","10","8","6","4","3","2","1","1/0","2/0","3/0","4/0","250"];
  const WIRE_AMPS = {copper:{"14":15,"12":20,"10":30,"8":40,"6":55,"4":70,"3":85,"2":95,"1":110,"1/0":125,"2/0":145,"3/0":165,"4/0":195,"250":215},
    aluminum:{"12":15,"10":25,"8":35,"6":40,"4":55,"3":65,"2":75,"1":85,"1/0":100,"2/0":115,"3/0":130,"4/0":150,"250":170}};
  const MAX_CIRCUITS = 168;
  const VERIFICATION_LABELS = {unverified:"Not confirmed",confirmed:"Confirmed","needs-recheck":"Confirm again"};
  const PROTECTION_LABELS = {unknown:"Not recorded",none:"No GFCI or AFCI",gfci:"GFCI",afci:"AFCI",dual:"GFCI and AFCI"};
  const emptyVerification = () => ({status:"unverified",verifiedAt:"",verifiedBy:""});
  const emptyProtection = () => ({type:"unknown",deviceKind:"custom",devicePointId:null,device:"",resetLocation:""});
  const el = id => document.getElementById(id);
  const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"})[c]);
  const makePanel = (id,name,kind="main",parentPanelId=null) => ({id,name,kind,parentPanelId,parentCircuitId:null,spaces:24,types:{},ratings:{},circuits:[],nextCircuitId:1,points:[],nextPointId:1});
  const initial = () => ({version:4,homes:[{id:1,name:"Home",panels:[makePanel(1,"Main panel")]}],nextHomeId:2,nextPanelId:2,selectedHomeId:1,selectedPanelId:1});
  let workbook = initial();
  let state = workbook.homes[0].panels[0];
  let selected = 1, selectedKey = "1", lastMove = null;
  // Nothing is picked until someone taps a breaker. The two above still say which one was last.
  let picked = false, pickedIn = "";
  let messageTimer;
  let sorts = {circuits:{key:"assignment",dir:1},points:{key:"circuitId",dir:1}};
  let scopeMode = "print";
  let pendingPanelImport = null;
  let availableUpdate = null;
  let csrfToken = null;
  let currentUser = null;
  let currentVersion = null;
  let requireSetupCode = false;
  let localTabId = null;
  let localPresenceTimer = null;
  let savedHomes = new Map();
  let saveQueue = Promise.resolve();
  // Why edits aren't on the server yet: null, or {kind,message}. Refused ones wait until they change or are dropped.
  let saveTrouble = null, retryTimer = null, retryCount = 0, draftTimer = null, draftKept = true, leaving = false;
  const refusedHomes = new Map();
  let appEventsWired = false;
  let resetUserId = null;
  let detailCircuitId = null, detailEmpty = false;
  // Phones show compact rows; one row per table can be opened for editing.

  async function api(path,method="GET",data) {
    if(touring && currentUser && !["/api/status","/api/login","/api/local/presence"].includes(path))throw Error("This is a sample house. Go to your own home for that.");
    const options={method,credentials:"same-origin",headers:{}};
    if(data!==undefined){options.headers["Content-Type"]="application/json";options.body=JSON.stringify(data);}
    if(method!=="GET" && csrfToken)options.headers["X-Panelbook-CSRF"]=csrfToken;
    if(method==="PUT" && currentVersion)options.headers["X-Panelbook-Version"]=currentVersion;
    // A phone that lost its signal can leave a request hanging for minutes.
    options.signal=AbortSignal.timeout?.(method==="POST"?120000:45000);
    let response,result;
    try{response=await fetch(path,options);}
    catch{throw Error("Panelbook can't be reached right now.");}
    try{result=await response.json();}
    catch{throw Object.assign(Error("Panelbook can't be reached right now."),{status:response.ok?503:response.status});}
    if(response.ok)return result;
    if(response.status===401 && currentUser)askSignIn();
    throw Object.assign(Error(result.error||`Request failed (${response.status}).`),{status:response.status});
  }

  function homeSnapshot(h) { return JSON.stringify({name:h.name,...(h.autoColors?{autoColors:true}:{}),panels:h.panels,rooms:h.rooms||[],floors:h.floors||[]}); }
  function allocatePanelId() {
    let id;
    do {const bytes=crypto.getRandomValues(new Uint8Array(6));id=bytes.reduce((value,byte)=>value*256+byte,0)+1;}
    while(workbook.homes.some(h=>h.panels.some(p=>p.id===id)));
    workbook.nextPanelId=Math.max(workbook.nextPanelId,id+1);
    return id;
  }

  async function loadWorkspace(ready=()=>true) {
    const response=await api("/api/workspace");
    if(!ready())return false;
    const homes=response.homes;
    for(const h of homes) for(const panel of h.panels) normalizeRatings(panel);
    if(!homes.length)throw Error("No homes are available for this account.");
    const selectedHome=homes.find(h=>h.id===workbook.selectedHomeId)||homes[0];
    const selectedPanel=selectedHome.panels.find(p=>p.id===workbook.selectedPanelId)||selectedHome.panels[0];
    workbook={version:4,homes,nextHomeId:Math.max(...homes.map(h=>h.id))+1,nextPanelId:Math.max(...homes.flatMap(h=>h.panels.map(p=>p.id)))+1,selectedHomeId:selectedHome.id,selectedPanelId:selectedPanel.id};
    state=selectedPanel;
    savedHomes=new Map(homes.map(h=>[h.id,homeSnapshot(h)]));
    refusedHomes.clear();
    showSaveState();
    return true;
  }

  // An AI agent, another person or another tab may be working on the same home.
  const isUnsaved = h => !touring && h.role!=="viewer" && savedHomes.has(h.id) && homeSnapshot(h)!==savedHomes.get(h.id);
  const unsavedEdits = () => workbook.homes.some(isUnsaved);
  function midEdit(typing=true) {
    const live=["planDialog","houseDialog","wallDialog","apiDialog"],field=document.activeElement;
    return !!(planView?.drag || planView?.pinch || houseView?.drag || houseView?.pinch || wallView?.drag || document.querySelector(".dragging"))
      || [...document.querySelectorAll("dialog[open]")].some(d=>!live.includes(d.id))
      || typing && !!field?.matches?.("input:not([type=checkbox],[type=radio],[readonly]),textarea,select") && !field.closest("#apiDialog");
  }
  // Redraw after the records were replaced by newer ones.
  function showLatest() {
    selected=selected<=state.spaces?owner(selected):1;
    if(planView){planView.history=[];if(planView.pick&&!planItem())planView.pick=null;}
    if(houseView)Object.assign(houseView,{history:[],pick:null,first:null});
    if(wallView)wallView.history=[];
    renderAll();
  }
  // What is typed in a field only counts once the field is left, so nothing may redraw it before that.
  let typingIn=null, lastTyped=0;
  function leaveField() {
    const field=document.activeElement;
    if(field?.matches?.("input:not([type=search]),textarea") && !field.closest("#apiDialog,#signInDialog"))field.blur();
  }
  const layoutOf = panel => JSON.stringify([panel.id,panel.spaces,panel.types]);
  let pulling=false;
  async function pullChanges() {
    if(touring || pulling || !currentUser || document.hidden || document.body.classList.contains("locked") || el("signInDialog").open || midEdit())return;
    if(unsavedEdits()){if(!saveTrouble)saveSoon();return;}
    pulling=true;
    try {
      const {homes,version}=await api("/api/revisions");
      if(version && version!==currentVersion){reloadPage();return;}
      await saveQueue;
      if(workbook.homes.length===Object.keys(homes).length && workbook.homes.every(h=>h.revision>=homes[h.id]))return;
      if(await loadWorkspace(()=>!unsavedEdits()&&!midEdit())){showLatest();notify("Updated with changes made elsewhere.",true);}
    } catch { /* The next check tries again. */ }
    finally { pulling=false; }
  }
  // New records from both sides may have the same number. The ones made here get a new one, along with every link to them.
  function renumberNew(base,mine,theirs) {
    const text=JSON.stringify,find=(list,id)=>list.find(item=>item.id===id);
    const renumber=(b,m,t)=>{
      const ids=new Map();
      let last=Math.max(0,...m.map(item=>item.id),...t.map(item=>item.id));
      for(const item of m){
        const other=find(t,item.id);
        if(other&&!find(b,item.id)&&text(other)!==text(item))ids.set(item.id,++last);
      }
      for(const item of m)swap(item,"id",ids);
      return ids;
    };
    const swap=(item,key,ids)=>{if(item&&ids.has(item[key]))item[key]=ids.get(item[key]);};
    for(const panel of mine.panels){
      const b=find(base.panels,panel.id),t=find(theirs.panels,panel.id);
      if(!b||!t)continue;
      // Links first, so records are compared with the numbers they will be saved with.
      const circuits=renumber(b.circuits,panel.circuits,t.circuits);
      for(const p of panel.points){swap(p,"circuitId",circuits);swap(p.bottom,"circuitId",circuits);}
      const points=renumber(b.points,panel.points,t.points);
      for(const record of [...panel.circuits,...panel.points])swap(record.protection,"devicePointId",points);
      for(const child of mine.panels)if(child.parentPanelId===panel.id)swap(child,"parentCircuitId",circuits);
      for(const list of [panel.circuits,panel.points]){
        const key=list===panel.points?"nextPointId":"nextCircuitId";
        panel[key]=Math.max(panel[key],nextPlanId(list));
      }
    }
    const joins=mine.floors.flatMap(f=>f.joins);
    for(const room of mine.rooms){
      const b=find(base.rooms,room.id),t=find(theirs.rooms,room.id);
      if(!b||!t)continue;
      const walls=renumber(b.walls,room.walls,t.walls);
      for(const d of room.doors)swap(d,"wall",walls);
      for(const key of ["doors","counters"])renumber(b[key],room[key],t[key]);
      for(const j of joins){if(j.a===room.id)swap(j,"aw",walls);if(j.b===room.id)swap(j,"bw",walls);}
    }
    const rooms=renumber(base.rooms,mine.rooms,theirs.rooms);
    for(const f of mine.floors)for(const r of f.rooms)swap(r,"room",rooms);
    for(const j of joins){swap(j,"a",rooms);swap(j,"b",rooms);}
    for(const floor of mine.floors){
      const b=find(base.floors,floor.id),t=find(theirs.floors,floor.id);
      if(b&&t)renumber(b.joins,floor.joins,t.joins);
    }
    renumber(base.floors,mine.floors,theirs.floors);
  }
  // Combine edits made here with newer ones from elsewhere. Edits made here win.
  function mergeEdits(base,mine,theirs,key="") {
    const text=JSON.stringify;
    if(text(mine)===text(base))return theirs;
    if(text(theirs)===text(base) || text(mine)===text(theirs))return mine;
    if(/^next/.test(key))return Math.max(mine,theirs);
    const sides=[base,mine,theirs];
    if(sides.every(Array.isArray)){
      const name=["id","room"].find(name=>sides.every(list=>list.every(item=>Number.isSafeInteger(item?.[name]))));
      if(!name)return mine;
      const [b,m,t]=sides.map(list=>new Map(list.map(item=>[item[name],item])));
      return [...new Set([...t.keys(),...m.keys()])].flatMap(id=>{
        if(!m.has(id))return b.has(id)?[]:[t.get(id)];
        if(!t.has(id))return b.has(id)&&text(m.get(id))===text(b.get(id))?[]:[m.get(id)];
        return [b.has(id)?mergeEdits(b.get(id),m.get(id),t.get(id)):m.get(id)];
      });
    }
    if(sides.every(value=>value&&typeof value==="object"&&!Array.isArray(value))){
      const result={};
      for(const name of new Set([...Object.keys(theirs),...Object.keys(mine)])){
        const value=mergeEdits(base[name],mine[name],theirs[name],name);
        if(value!==undefined)result[name]=value;
      }
      return result;
    }
    return mine;
  }
  function mergeHomes(base,mine,theirs) {
    renumberNew(base,mine,theirs);
    const merged=mergeEdits(base,mine,theirs);
    for(const panel of merged.panels){
      // Both sides may have put a circuit on the same breaker. The one from here stays there.
      const ours=mine.panels.find(p=>p.id===panel.id);
      for(const c of panel.circuits){
        if(c.assignment&&panel.circuits.some(o=>o!==c&&o.assignment===c.assignment)&&ours?.circuits.find(o=>o.id===c.id)?.assignment!==c.assignment)c.assignment="";
      }
      // One side may have deleted the circuit that the other put an outlet on.
      const gone=id=>id!==null&&!panel.circuits.some(c=>c.id===id);
      for(const p of panel.points){
        if(gone(p.circuitId)){
          p.circuitId=null;
          invalidateMapping(p);
          if(p.protection&&p.protection.deviceKind!=="custom")p.protection=null;
        }
        if(p.bottom&&gone(p.bottom.circuitId))p.bottom.circuitId=null;
        tidyHalves(p);
      }
      normalizeRatings(panel);
    }
    return merged;
  }
  // Someone else saved first. Take their version, put this page's edits on top, and save again.
  // Waits for a pause in the typing, but not for a field that was only left open.
  async function whenCalm() {
    const start=Date.now();
    while(midEdit(Date.now()-Math.max(start,lastTyped)<3000))await new Promise(resolve=>setTimeout(resolve,250));
  }
  async function mergeHome(homeId) {
    await whenCalm();
    const {homes}=await api("/api/workspace");
    await whenCalm();
    const theirs=homes.find(h=>h.id===homeId),mine=workbook.homes.find(h=>h.id===homeId);
    if(!theirs || !mine || theirs.role==="viewer")throw refusal("You can no longer change this home.");
    // The fields on the breakers stay through a redraw. Any other is replaced, so take in what it says first.
    const there=theirs.panels.find(p=>p.id===state.id);
    if(home()===mine && !(document.activeElement?.closest?.("#panelGrid") && there && layoutOf(there)===layoutOf(state)))leaveField();
    for(const panel of theirs.panels)normalizeRatings(panel);
    const snapshot=homeSnapshot(theirs);
    const merged=mergeHomes(JSON.parse(savedHomes.get(homeId)),JSON.parse(homeSnapshot(mine)),JSON.parse(snapshot));
    if(!merged.panels.length)throw refusal("This home changed elsewhere.");
    Object.assign(mine,merged,{revision:theirs.revision,role:theirs.role});
    savedHomes.set(homeId,snapshot);
    if(home()===mine){
      state=mine.panels.find(p=>p.id===workbook.selectedPanelId)||mine.panels[0];
      workbook.selectedPanelId=state.id;
      showLatest();
    }
  }

  async function checkPortableUpdate() {
    el("updateMessage").textContent="Checking for updates…";
    el("updateInstallBtn").hidden=true;
    el("updateDialog").showModal();
    try {
      const result=await api("/api/update/check");
      availableUpdate=result.release;
      el("updateMessage").textContent=result.release ? `Version ${result.release.version.replace(/^v/,"")} is ready to install.` : "Panelbook is up to date.";
      el("updateInstallBtn").hidden=!result.release;
    } catch(error) { el("updateMessage").textContent=error.message; }
  }
  async function installPortableUpdate() {
    if(!availableUpdate)return;
    el("updateInstallBtn").disabled=true;
    el("updateMessage").textContent="Finishing any pending saves…";
    try {
      await finishSaving();
      el("updateMessage").textContent="Installing the update. This page will reload when Panelbook restarts…";
      await api("/api/update/install","POST",{version:availableUpdate.version});
      const expectedVersion=availableUpdate.version.replace(/^v/,"");
      const deadline=Date.now()+300000;
      let wasOffline=false;
      while(Date.now()<deadline) {
        await new Promise(resolve=>setTimeout(resolve,1000));
        try {
          const response=await fetch("/api/status",{cache:"no-store"});
          if(!response.ok)continue;
          const status=await response.json();
          if(status.version===expectedVersion){reloadPage();return;}
          if(wasOffline && status.version===currentVersion)
            throw Error("The update failed and the previous version restarted. See data/updater.log in your Panelbook folder.");
        } catch(error) {
          if(error.message.startsWith("The update failed"))throw error;
          wasOffline=true;
        }
      }
      throw Error("Panelbook did not return in five minutes. Check data/updater.log in your Panelbook folder, then run Panelbook.exe if needed.");
    }
    catch(error) { el("updateMessage").textContent=error.message; el("updateInstallBtn").disabled=false; }
  }

  function isPosition(n, spaces = state.spaces) { return Number.isInteger(n) && n >= 1 && n <= spaces; }
  function nextInColumn(n) { return n + 2; }
  function kind(n) { return state.types[n] || "single"; }
  function spansTwo(type) { return type === "double" || type === "quad"; }
  function owner(n) { return n > 2 && spansTwo(kind(n - 2)) ? n - 2 : n; }
  function leg(n) { return Math.floor((n - 1) / 2) % 2 === 0 ? "A" : "B"; }
  function designation(n, type = kind(n)) { return spansTwo(type) ? `${n}/${nextInColumn(n)}` : String(n); }
  function keysAt(n, type = kind(n)) { return type === "tandem" ? [`${n}a`,`${n}b`] : type === "quad" ? [`${n}a`,`${n}b/${n+2}a`,`${n+2}b`] : [designation(n,type)]; }
  function home() { return workbook.homes.find(h => h.id === workbook.selectedHomeId); }
  function panelById(id) { return home().panels.find(p => p.id === id); }
  function choosePanel(id) { const p=panelById(id); if (!p) return; workbook.selectedPanelId=id; state=p; selected=1; renderAll(); }
  function descendants(id) { const result=new Set([id]); let size; do { size=result.size; for(const p of home().panels) if(result.has(p.parentPanelId)) result.add(p.id); } while(result.size!==size); return result; }
  function feederChildren(panelId,circuitId) { return home().panels.filter(p=>p.parentPanelId===panelId && p.parentCircuitId===circuitId); }
  function validateFeeder(parentId,circuitId,childId=null,child=null) {
    const parent=panelById(Number(parentId));
    const feeder=parent?.circuits.find(c=>c.id===Number(circuitId));
    if(!feeder || !feeder.assignment || feeder.voltage!==240 || !feeder.amps) throw Error("Choose an assigned 240 V feeder circuit with an amp rating.");
    if(feederChildren(parent.id,feeder.id).some(p=>p.id!==childId))throw Error("That feeder circuit already supplies another subpanel.");
    const oversized = highestRating(child);
    if (oversized > feeder.amps) throw Error(`A ${oversized} A breaker in the subpanel exceeds its ${feeder.amps} A feeder.`);
    return feeder;
  }
  function feederOptions(parentId,selectedId=null,childId=null,child=null) {
    const parent=panelById(Number(parentId));
    const choices=parent?.circuits.filter(c=>{
      try{validateFeeder(parent.id,c.id,childId,child);return true;}catch{return false;}
    }).sort((a,b)=>breakerOrder(a.assignment,b.assignment))||[];
    return `<option value="">Select 240 V feeder</option>`+choices.map(c=>`<option value="${c.id}"${c.id===selectedId?" selected":""}>${escapeHTML(c.assignment)} · ${escapeHTML(c.name||"Unnamed circuit")} · ${c.amps} A</option>`).join("");
  }
  function assignments() {
    const out = [];
    for (let n = 1; n <= state.spaces; n++) if (owner(n) === n) for (const key of keysAt(n)) out.push(key);
    return out;
  }
  function circuitAt(key) { return state.circuits.find(c => c.assignment === key); }
  // Nothing is meant to be here: a spare breaker with nothing connected, or a blank space without a breaker.
  const UNUSED = {spare:["Spare","Nothing connected"],blank:["Blank","No breaker here"]};
  function unusedAt(key) { return !circuitAt(key) && state.unused?.[key] || ""; }
  const emptyWord = key => UNUSED[unusedAt(key)]?.[0] || "Empty";
  // One that got a circuit is in use, and one whose breaker is gone no longer exists.
  function tidyUnused(panel) {
    if(!panel.unused)return;
    const real=state;
    state=panel;
    try {
      const keys=new Set(assignments());
      for(const key of Object.keys(panel.unused))if(!keys.has(key)||circuitAt(key)||panel.unused[key]==="blank"&&!/^\d+$/.test(key))delete panel.unused[key];
    } finally { state=real; }
    if(!Object.keys(panel.unused).length)delete panel.unused;
  }
  function pointsFor(id) { return state.points.filter(p => p.circuitId === id); }
  // The same, and the outlets with only their lower half on it.
  function pointsOn(id) { return state.points.filter(p => p.circuitId === id || p.bottom?.circuitId === id); }
  function circuitFor(id) { return state.circuits.find(c => c.id === id); }
  function verificationOf(record) { return record.verification || emptyVerification(); }
  function protectionOf(circuit,point=null) { return point?.protection || circuit?.protection || emptyProtection(); }
  function resolvedProtection(record,circuit,panel=state) {
    let device=record.device || "",location="";
    if(record.deviceKind==="breaker"){
      device=`${panel.name} · breaker ${circuit?.assignment || "unassigned"}`;
      location=device;
    }else if(record.deviceKind==="point"){
      const point=panel.points.find(p=>p.id===record.devicePointId && p.circuitId===circuit?.id);
      device=point?`#${point.id} · ${pointName(point)}`:`Outlet #${record.devicePointId}, no longer on this circuit`;
      location=[point?.room,point?.location].filter(Boolean).join(" · ");
    }
    return {device,resetLocation:record.resetLocation || location};
  }
  function protectionSearch(record,circuit,panel=state) {
    const resolved=resolvedProtection(record,circuit,panel);
    return `${PROTECTION_LABELS[record.type]} ${resolved.device} ${resolved.resetLocation}`;
  }
  function detachProtectiveDevice(record,circuit) {
    const protection=record.protection;
    if(!protection || !["breaker","point"].includes(protection.deviceKind))return;
    const resolved=resolvedProtection(protection,circuit);
    record.protection={...protection,deviceKind:"custom",devicePointId:null,
      device:resolved.device.slice(0,160),resetLocation:resolved.resetLocation.slice(0,500)};
    invalidateMapping(record);
  }
  function preservePointProtection(point,nextCircuitId=null) {
    const circuit=circuitFor(point.circuitId);
    if(!circuit)return;
    for(const record of [circuit,...pointsFor(circuit.id)]){
      if(record!==point && record.protection?.deviceKind==="point" && record.protection.devicePointId===point.id)
        detachProtectiveDevice(record,circuit);
    }
    // A point's own protective device can follow it to another circuit.
    if(!(nextCircuitId!==null && point.protection?.deviceKind==="point" && point.protection.devicePointId===point.id))
      detachProtectiveDevice(point,circuit);
  }
  function deletePointRecord(point) {
    preservePointProtection(point);
    state.points=state.points.filter(p=>p!==point);
  }
  function deleteCircuitRecord(circuit) {
    const points=pointsFor(circuit.id);
    for(const point of points)detachProtectiveDevice(point,circuit);
    for(const point of points){
      invalidateMapping(point);
      point.circuitId=null;
    }
    for(const p of state.points)if(p.bottom?.circuitId===circuit.id){invalidateMapping(p);p.bottom.circuitId=null;tidyHalves(p);}
    for(const panel of feederChildren(state.id,circuit.id))panel.parentCircuitId=null;
    state.circuits=state.circuits.filter(c=>c!==circuit);
  }
  function verificationBadge(record) {
    const status=verificationOf(record).status;
    return `<span class="verification-badge ${status}">${VERIFICATION_LABELS[status]}</span>`;
  }
  // Who ticked it and when, in a few words.
  function checkNote(record) {
    const v=verificationOf(record);
    if(!v.verifiedAt)return "";
    const date=new Date(v.verifiedAt),when=date.toLocaleDateString(undefined,{month:"short",day:"numeric",...(date.getFullYear()!==new Date().getFullYear()?{year:"numeric"}:{})});
    return v.status==="confirmed"?`Confirmed ${when} by ${v.verifiedBy}`:`Confirm again. Last confirmed ${when}.`;
  }
  function invalidateMapping(record) {
    if(verificationOf(record).status==="confirmed")record.verification={...record.verification,status:"needs-recheck"};
  }
  function setVerification(record,status,assigned) {
    if(!Object.hasOwn(VERIFICATION_LABELS,status) || (status==="confirmed" && !assigned))return false;
    record.verification=status==="confirmed"
      ? {status,verifiedAt:new Date().toISOString(),verifiedBy:currentUser?.isLocal?"Local workspace":currentUser?.username || "Local workspace"}
      : status==="unverified"?emptyVerification():{...verificationOf(record),status};
    return true;
  }
  const hasReset = protection => ["gfci","afci","dual"].includes(protection.type);
  // Where to press reset, or nothing if nobody wrote it down.
  function resetPlace(protection,circuit) {
    const {device,resetLocation}=resolvedProtection(protection,circuit),point=protection.deviceKind==="point"&&pointsFor(circuit.id).find(p=>p.id===protection.devicePointId);
    if(protection.deviceKind==="breaker")return protection.resetLocation||(circuit.assignment?`breaker ${circuit.assignment}`:"the breaker");
    if(point){
      const place=protection.resetLocation||[point.room,point.location].filter(Boolean).join(", ");
      return pointName(point,true)+(place?` (${place})`:"");
    }
    return [...new Set([device,resetLocation])].filter(Boolean).join(", ");
  }
  function resetWords(protection,circuit) {
    const place=resetPlace(protection,circuit),type=protection.type;
    if(type==="none")return "None on this circuit";
    if(type==="unknown"&&!place)return "Not recorded";
    return `${type==="unknown"?"":PROTECTION_LABELS[type]+" · "}${place?`Reset at ${place}`:"where to reset it isn’t recorded"}`;
  }
  function protectionFields(protection,circuit,prefix,attributes,own=false) {
    const values=protection||emptyProtection(),kind=values.deviceKind||"custom";
    const choice=kind==="point"?`point:${values.devicePointId}`:kind;
    const field=(name,id,rest)=>`id="${prefix}${id}" ${attributes} data-protection-field="${name}"${rest||""}`;
    return `<div class="detail-fields">
      <label class="dialog-field">Protection<select ${field("type","Type")}>${own?`<option value="">Same as the circuit</option>`:""}${Object.entries(PROTECTION_LABELS).map(([value,label])=>`<option value="${value}"${values.type===value?" selected":""}>${label}</option>`).join("")}</select></label>
      ${hasReset(values)||kind!=="custom"||values.device||values.resetLocation?`<label class="dialog-field">Its reset button is<select ${field("deviceChoice","Device")}>
        <option value="breaker"${choice==="breaker"?" selected":""}>On the breaker${circuit.assignment?` (${escapeHTML(circuit.assignment)})`:""}</option>
        ${pointsFor(circuit.id).map(p=>`<option value="point:${p.id}"${choice===`point:${p.id}`?" selected":""}>On ${escapeHTML(pointName(p,true))}</option>`).join("")}
        <option value="custom"${choice==="custom"?" selected":""}>Somewhere else</option></select></label>
      ${kind==="custom"&&values.device?`<label class="dialog-field detail-wide">What it is<input ${field("device","CustomDevice",` maxlength="160" value="${escapeHTML(values.device)}"`)}></label>`:""}
      ${kind==="custom"||values.resetLocation?`<label class="dialog-field detail-wide">Where to find it<textarea ${field("resetLocation","Reset",` maxlength="500" rows="2" placeholder="e.g. Hall bathroom, left of the sink"`)}>${escapeHTML(values.resetLocation)}</textarea></label>`:""}`:""}</div>`;
  }
  function openCircuitDetail(circuitId,panelId=state.id) {
    const panel=panelById(panelId),c=panel?.circuits.find(c=>c.id===circuitId);
    if(!c)return;
    if(state.id!==panel.id)choosePanel(panel.id);
    // The breaker's own settings go by the one that is selected.
    if(c.assignment)selectKey(c.assignment);
    detailCircuitId=circuitId;
    detailEmpty=false;
    showDetail();
  }
  // An empty breaker has settings too.
  function openBreakerDetail() {
    const c=circuitAt(selectedKey);
    if(c){openCircuitDetail(c.id);return;}
    detailCircuitId=null;
    detailEmpty=true;
    showDetail();
  }
  function showDetail() {
    renderCircuitDetail();
    if(el("circuitDetailDialog").open)return;
    el("circuitDetailDialog").showModal();
    el("circuitDetailBody").parentElement.scrollTop=0;
  }
  function renderCircuitDetail() {
    if(detailCircuitId===null&&!detailEmpty)return;
    const c=detailEmpty?circuitAt(selectedKey):circuitFor(detailCircuitId),key=detailEmpty?selectedKey:c?.assignment,body=el("circuitDetailBody"),dialog=el("circuitDetailDialog");
    if(!c&&!detailEmpty){dialog.close();return;}
    const focusId=document.activeElement?.id;
    const opened=[...body.querySelectorAll("details[open]")].map(item=>item.id);
    const viewer=home().role==="viewer",unused=key&&unusedAt(key),name=c?c.name||"Unnamed circuit":emptyWord(key);
    if(dialog.dataset)dialog.dataset.color=colorOf(c);
    el("circuitDetailIcon").innerHTML=icon(c||key?lookSymbol(c,key):"dash");
    el("circuitDetailWhere").textContent=[home().panels.length>1&&state.name,key?placeWords(key):"Not on a breaker"].filter(Boolean).join(" · ");
    el("circuitDetailTitle").textContent=name;
    el("circuitDetailContext").textContent=[factWords(c,key||""),key&&!unused&&(key.includes("/")?"Legs A and B":"Leg "+leg(breakerNumber(key)))].filter(Boolean).join(" · ");
    const actions=breakerActions(c,key);
    const row=(words,control,extra="")=>`<label class="sheet-row field"><span>${words}</span>${control}</label>${extra}`;
    const list=(title,rows,note="",id="")=>`<section class="sheet-part">${title?`<h3${id?` id="${id}"`:""}>${title}</h3>`:""}<div class="sheet-list">${rows}</div>${note}</section>`;
    const breaker=key?row("Type",`<select id="breakerType" data-breaker-type>${Object.entries(BREAKER_TYPES).map(([value,words])=>`<option value="${value}"${value===(unused==="blank"?"blank":kind(owner(breakerNumber(key))))?" selected":""}>${words}</option>`).join("")}</select>`)
      +(unused==="blank"?"":row("Amps",`<span class="amp-entry"><input id="detailAmps" data-circuit-field="amps" inputmode="numeric" placeholder="Unknown" autocomplete="off" value="${state.ratings[key]??""}"> A</span>`)):"";
    body.innerHTML=(actions?`<div class="breaker-actions">${actions}</div>`:"")+(c?circuitSheet(c,{row,list,breaker,viewer}):list("Breaker",breaker)+(viewer||unused?"":list("Circuit",linkRow("focusName","Type its name")+linkRow("assignOutlets","Choose what it powers"))));
    if(viewer)for(const field of body.querySelectorAll("input,select,textarea"))field.disabled=true;
    showSaveState();
    for(const id of opened)if(el(id))el(id).open=true;
    if(focusId)el(focusId)?.focus({preventScroll:true});
  }
  const BREAKER_TYPES = {single:"Single pole, 1 space",double:"Double pole, 2 spaces",tandem:"Tandem, 2 in 1 space",quad:"Quad, 4 in 2 spaces",blank:"No breaker, blank space"};
  function circuitSheet(c,{row,list,breaker,viewer}) {
    const points=pointsFor(c.id),all=pointsOn(c.id),own=points.filter(p=>p.protection),protection=protectionOf(c);
    const checked=points.filter(isConfirmed).length,note=checkNote(c),auto=!!home().autoColors,now=colorOf(c);
    const feeders=[],children=feederChildren(state.id,c.id);
    for(let panel=state;panel.parentPanelId!==null;){
      const parent=panelById(panel.parentPanelId);
      if(!parent)break;
      const feeder=parent.circuits.find(item=>item.id===panel.parentCircuitId);
      feeders.unshift(feeder?`<button class="detail-link" type="button" data-detail-circuit="${feeder.id}" data-detail-panel="${parent.id}">${escapeHTML(parent.name)}, ${feeder.assignment?`breaker ${escapeHTML(feeder.assignment)}`:"no breaker"}</button>`:`<span>${escapeHTML(parent.name)}, feeder not chosen</span>`);
      panel=parent;
    }
    const swatch=(value,words,pressed)=>`<button type="button" class="swatch" data-look-color="${value}" data-color="${COLORS[value]?value:""}" aria-pressed="${pressed}" aria-label="${words}" title="${words}">${pressed?icon("check"):""}</button>`;
    const colors=[...(auto?[["","Automatic",!c.color]]:[]),["none","No color",auto?c.color==="none":!now],...Object.entries(COLORS).map(([value,words])=>[value,words,c.color===value])];
    return `<section class="sheet-part"><div class="sheet-list">${row("Name",`<input id="detailName" data-circuit-field="name" maxlength="100" placeholder="e.g. Kitchen lights" autocomplete="off" value="${escapeHTML(c.name)}">`)}</div></section>
      ${list(`On this breaker${points.length?`<span>${checked} of ${points.length} confirmed</span>`:""}`,
        (all.length?pointList(c):`<div class="sheet-row"><span class="row-words">No outlets added yet</span>${confirmMark(c)}</div>`)+(viewer||!c.assignment?"":linkRow("confirmBtn",points.length?"Confirm this list":"Confirm this breaker")+linkRow("assignOutlets",all.length?"Add or remove outlets":"Add outlets")),
        note?`<p class="detail-hint">${escapeHTML(note)}</p>`:"","detailPointsTitle")}
      ${list("Breaker and wire",
        (c.assignment?breaker:row("Breaker",`<select id="detailBreaker" data-circuit-field="assignment">${breakerOptions(c)}</select>`))
        +`<div class="sheet-row field"><label for="detailGauge">Wire</label><span class="wire-pair"><select id="detailGauge" data-circuit-field="gauge">${gaugeOptions(c)}</select><select id="detailMetal" data-circuit-field="metal" aria-label="Wire metal">${metalOptions(c)}</select></span></div>`
        +`<details class="sheet-more" id="detailReset"><summary class="sheet-row"><span class="row-words">GFCI or AFCI reset button<small>${escapeHTML(resetWords(protection,c))}${own.length?` · ${own.length} outlet${own.length===1?" has its":"s have their"} own`:""}</small></span></summary><div class="sheet-inner">
          <p class="detail-hint">These cut the power on their own and have a reset button. If outlets are dead and the breaker is still on, this is where to look.</p>
          ${protectionFields(protection,c,"circuitProtection","data-circuit-protection")}
          ${own.map(p=>`<div class="reset-own"><h4>${escapeHTML(pointName(p,true))}</h4><p class="detail-hint">${escapeHTML(resetWords(p.protection,c))}</p>${protectionFields(p.protection,c,`pointProtection${p.id}`,`data-protection-point="${p.id}"`,true)}</div>`).join("")}
          ${viewer||points.length<2||own.length===points.length?"":`<label class="dialog-field">Is it different for one outlet?<select id="ownReset" data-own-reset><option value="">Choose the outlet</option>${points.filter(p=>!p.protection).map(p=>`<option value="${p.id}">${escapeHTML(pointName(p,true))}</option>`).join("")}</select></label>`}</div></details>`,
        wireNote(c)+(feeders.length?`<p class="detail-hint">Power comes from ${feeders.join(" → ")}</p>`:"")+children.map(p=>`<p class="detail-hint">Feeds <button type="button" class="detail-link" data-detail-open-panel="${p.id}">${escapeHTML(p.name||"Untitled subpanel")} →</button></p>`).join(""))}
      ${viewer?"":list("Look",`<div class="sheet-row"><span class="row-words">Color</span><i>${now?COLORS[now]:"None"}${auto&&!c.color?", automatic":""}</i></div><div class="swatches" role="group" aria-label="Color">${colors.map(all=>swatch(...all)).join("")}</div>
        <details class="sheet-more" id="detailIcon"><summary class="sheet-row"><span class="row-words">Icon</span><i class="icon-now">${icon(symbolFor(c))}${CIRCUIT_ICONS[symbolFor(c)]}${c.icon?"":", automatic"}</i></summary>
          <div class="icon-grid">${[["","Automatic"],...Object.entries(CIRCUIT_ICONS)].map(([value,words])=>`<button type="button" data-look-icon="${value}" aria-pressed="${value===(c.icon||"")}">${icon(value||guessFor(c.name)?.[0]||"outlet")}<span>${words}</span></button>`).join("")}</div></details>`)}
      ${list("More",row("Voltage",`<select id="detailVoltage" data-circuit-field="voltage">${[120,240].map(v=>`<option value="${v}"${v===c.voltage?" selected":""}>${v} V</option>`).join("")}</select>`)
        +row("Printed directory shows",`<select id="detailLabel" data-circuit-field="labelMode"><option value="circuits">Circuit name</option><option value="points"${c.labelMode==="points"?" selected":""}>Outlet names</option></select>`),
        c.assignment&&!viewer?`<p class="detail-hint">Another voltage needs another kind of breaker, so changing it takes this circuit off breaker ${escapeHTML(c.assignment)}.</p>`:"")}
      ${viewer?"":`<section class="sheet-part"><div class="sheet-list">${c.assignment?`<button class="sheet-row" type="button" data-do="unassignBtn"><span class="row-words">Take this circuit off the breaker</span></button>`:""}<button class="sheet-row danger" type="button" data-remove-circuit><span class="row-words">Delete circuit</span></button></div></section>`}`;
  }
  const isConfirmed = record => verificationOf(record).status==="confirmed";
  // Checking a breaker for real: turn it off, then say what went dark. Nothing counts until the button is pressed.
  let confirming=null;
  const confirmables = c => {const points=pointsFor(c.id);return points.length?points:[c];};
  // On the map, something without a breaker that lost power can be tapped too. It is in the list then, and gets this breaker.
  function confirmItems() {
    const c=circuitFor(confirming.circuit),points=[...c?pointsFor(c.id):[],...state.points.filter(p=>p.circuitId===null&&confirming.added.has(p.id))];
    return points.length||!c?points:[c];
  }
  const CONFIRM_KEY="panelbook-confirm-view";
  let confirmView="list";
  try{if(localStorage.getItem(CONFIRM_KEY)==="map")confirmView="map";}catch{ /* It starts with the list. */ }
  const confirmWay={
    shows:()=>el("confirmDialog").open&&confirming?.view==="map",
    draw:()=>renderConfirm(),
    linked:()=>pointsFor(confirming.circuit),
    // What was tapped has a tick in place of its breaker, and whatever is on another breaker steps back.
    entry(e) {
      const own=e.panel===state&&confirmItems().includes(e.p),on=own&&confirming.ticked.has(e.p.id);
      return {...e,own,on,away:!own&&!(e.panel===state&&e.p.circuitId===null),...(on?{c:{...e.c,assignment:"✓"},half:undefined}:{})};
    },
    wanted:e=>e.own,
    lit:()=>confirmItems().filter(p=>state.points.includes(p)&&confirming.ticked.has(p.id)).map(p=>p.id),
    count(on,entries) {const own=entries.filter(e=>e.own).length;return own?on?`${on} of ${own} lost power`:`${own} on this breaker`:"";},
    away:()=>pointsFor(confirming.circuit).filter(offMap).length,
    list:()=>showConfirm("list"),
    toggle({p,panel}) {
      const {ticked,added}=confirming,name=pointName(p),free=p.circuitId===null;
      if(panel!==state){pickMap.note=`${name} is on ${panel.name}, so it can’t be on this breaker.`;return;}
      if(!free&&p.circuitId!==confirming.circuit){pickMap.note=`${name} is listed on ${breakerWords(circuitFor(p.circuitId))}. If it lost power, move it here with Add or remove outlets.`;return;}
      const on=!ticked.has(p.id)||free&&!added.has(p.id);
      // Without outlets, the tick in the list was for the circuit itself.
      if(!confirmItems().some(item=>state.points.includes(item)))ticked.clear();
      if(on)ticked.add(p.id);else ticked.delete(p.id);
      if(free){if(on)added.add(p.id);else added.delete(p.id);}
      pickMap.note=free?on?`${name} had no breaker yet. It will be added to this one.`:`${name} stays without a breaker.`:on?`${name} lost power.`:`${name} still has power.`;
      updateConfirm();
    },
    hint(page) {
      const placed=state.points.filter(p=>!offMap(p)),own=placed.some(p=>p.circuitId===confirming.circuit),free=placed.some(p=>p.circuitId===null);
      return !own?"Nothing on this breaker is on the map yet. "+(free?"Tap what lost power to add it.":"Choose List to confirm it."):
        (page==="cards"?"Choose a room, then tap what lost power.":"Tap everything that lost power.")+(free?" White ones have no breaker yet. Tap one to add it.":"");
    }
  };
  function openConfirm(c) {
    if(!c?.assignment||home().role==="viewer")return;
    const drawn=drawnRooms().length>0;
    confirming={panel:state.id,circuit:c.id,ticked:new Set(confirmables(c).filter(isConfirmed).map(item=>item.id)),added:new Set(),view:drawn?confirmView:"list"};
    el("confirmDialog").dataset.color=colorOf(c);
    el("confirmIcon").innerHTML=icon(symbolFor(c));
    el("confirmWhere").textContent="Breaker "+c.assignment;
    el("confirmName").textContent=c.name||"Unnamed circuit";
    el("confirmOff").textContent=`Turn breaker ${c.assignment} off.`;
    el("confirmView").hidden=!drawn;
    openPickMap(confirmWay,el("confirmList"));
    el("confirmDialog").showModal();
    renderConfirm();
  }
  // Someone who prefers the map gets it again the next time.
  function showConfirm(view) {
    confirming.view=confirmView=view;
    try{localStorage.setItem(CONFIRM_KEY,view);}catch{ /* It starts with the list next time. */ }
    pickMap.note="";
    renderConfirm();
  }
  function renderConfirm() {
    const c=circuitFor(confirming.circuit),map=confirming.view==="map",items=confirmItems(),several=map||items.length>1;
    if(!c){el("confirmDialog").close();return;}
    el("confirmDialog").classList.toggle("mapped",map);
    for(const button of el("confirmView").children)button.setAttribute("aria-pressed",button.dataset.view===confirming.view);
    el("confirmTitle").textContent=several?"Confirm this list is right":"Confirm this is the right breaker";
    el("confirmTap").textContent=several?"Tap everything that lost power.":"If this lost power, tap it.";
    el("confirmHint").textContent=several?"Anything that still has power is on another breaker, so leave it out.":"If it still has power, it is on another breaker.";
    el("pickMap").hidden=!map;
    el("confirmList").hidden=el("confirmHint").hidden=map;
    updateConfirm();
    if(map){renderPickMap();return;}
    el("confirmList").innerHTML=items.map(item=>{
      const words=item===c?c.name||"Unnamed circuit":nameOn(item,c.id,true),place=item===c?"":[item.room,item.location,confirming.added.has(item.id)&&"No breaker yet"].filter(Boolean).join(" · "),note=checkNote(item);
      return `<label class="sheet-row tick-row"><input type="checkbox" data-tick="${item.id}"${confirming.ticked.has(item.id)?" checked":""}><span class="row-words">${escapeHTML(words)}${place?`<small>${escapeHTML(place)}</small>`:""}${note?`<small>${escapeHTML(note)}</small>`:""}</span></label>`;
    }).join("")+(items.length>3?'<button class="sheet-row act" type="button" data-tick-all><span class="row-words">All of it lost power</span></button>':"");
  }
  function updateConfirm() {
    const {ticked,added}=confirming,items=confirmItems(),all=items.filter(item=>!added.has(item.id)||ticked.has(item.id)).length,count=ticked.size,button=el("confirmSave");
    button.disabled=!count&&!items.some(isConfirmed);
    button.textContent=!count&&!button.disabled?"Take the confirmation back":all<2?"Confirm":count===all?`Confirm all ${count}`:count?`Confirm ${count} of ${all}`:"Confirm";
  }
  function saveConfirm(c,ticked,added=new Set()) {
    const set=(item,on)=>on?setVerification(item,"confirmed",!!c.assignment):isConfirmed(item)&&setVerification(item,"unverified",true);
    if(!c.assignment)return;
    const joins=state.points.filter(p=>p.circuitId===null&&added.has(p.id)&&ticked.has(p.id)),apply=()=>{
      for(const p of joins)linkPoint(p,c.id);
      for(const item of confirmables(c))set(item,ticked.has(item.id));
      // If the breaker turned any of it off, it is the right breaker as well.
      set(c,ticked.size>0);
    };
    const all=pointsFor(c.id).length+joins.length,words=ticked.size?all<2?"Confirmed.":`${ticked.size} of ${all} confirmed on breaker ${c.assignment}.`:"Not confirmed any more.";
    if(joins.length){changeWithUndo(`${words} ${joins.length===1?"One was":joins.length+" were"} added to it.`,apply);return;}
    apply();
    renderAll();
    notify(words,true);
  }
  function setLook(c,field,value) {
    if(!c||home().role==="viewer")return;
    // "No color" only needs writing down where circuits get one by themselves.
    if(field==="color"&&value==="none"&&!home().autoColors)value="";
    if(value)c[field]=value;else delete c[field];
    renderAll();
  }
  function updateDetail(target) {
    if(home().role==="viewer")return;
    if(target.hasAttribute("data-breaker-type")){convert(selected,target.value);renderCircuitDetail();return;}
    const c=circuitFor(detailCircuitId),circuitField=target.dataset?.circuitField;
    if(circuitField==="amps"){setRating(c?c.assignment:selectedKey,target.value);renderAll();return;}
    if(!c)return;
    if(circuitField){
      if(circuitField==="assignment")assignCircuit(c,target.value);
      else changeCircuit(c,circuitField,target.value);
      renderAll();
      return;
    }
    if(target.hasAttribute("data-own-reset")){
      const p=pointsFor(c.id).find(item=>item.id===Number(target.value));
      if(!p)return;
      p.protection=assertProtection({...emptyProtection(),type:"gfci",deviceKind:"point",devicePointId:p.id});
    }else if(target.dataset.protectionField){
      const field=target.dataset.protectionField;
      if(!["type","deviceChoice","device","resetLocation"].includes(field))return;
      const pointId=target.dataset.protectionPoint;
      const record=pointId?pointsFor(c.id).find(p=>p.id===Number(pointId)):c;
      if(!record)return;
      if(pointId && field==="type" && !target.value)record.protection=null;
      else{
        const next={...(record.protection||emptyProtection())};
        if(field==="deviceChoice"){
          if(target.value==="custom" || target.value==="breaker"){
            next.deviceKind=target.value;next.devicePointId=null;
          }else{
            const id=Number(target.value.replace(/^point:/,""));
            if(!target.value.startsWith("point:") || !pointsFor(c.id).some(p=>p.id===id))return;
            next.deviceKind="point";next.devicePointId=id;
          }
          // A previous location belongs to the previous device. Linked devices use their current location.
          if(next.deviceKind!=="custom")next.resetLocation="";
        }else next[field]=target.value;
        record.protection=assertProtection(next);
      }
    }else return;
    save();renderPanel();renderRows();renderPointRows();applyRole();renderCircuitDetail();
  }
  function isCompatible(voltage,assignment) { return !assignment || (voltage === 240) === assignment.includes("/"); }
  const wireLimit = c => WIRE_AMPS[c.metal||"copper"][c.gauge];
  const sizeWords = size => size==="250"?"250 kcmil":size+" AWG";
  const wireWords = c => c?.gauge?sizeWords(c.gauge)+(c.metal?" aluminum":""):"";
  const wireOver = (c,amps) => !!c?.gauge && Number.isFinite(amps) && amps>wireLimit(c);
  const overWords = (c,amps) => `${amps} A is above the ${wireLimit(c)} A reference for ${sizeWords(c.gauge)} ${c.metal||"copper"}.`;
  // Someone may have looked into a warning and hidden it. That only counts for exactly that breaker size and wire.
  const wireHidden = (c,amps) => !!c.wireOk && c.wireOk.amps===amps && c.wireOk.gauge===c.gauge && c.wireOk.metal===c.metal;
  function danger(c) { return wireOver(c,c.amps) && !wireHidden(c,c.amps); }
  function save() {
    if (lastMove && !canUndo()) {lastMove=null;updateUndo();}
    queueHomeSave(home()?.id);
  }
  const refusal = message => Object.assign(Error(message),{status:403});
  // Always says what is true for the home on screen.
  function showSaveState() {
    const h=home();
    if(!h)return;
    const unsaved=unsavedEdits(),refused=unsaved&&workbook.homes.find(item=>isUnsaved(item)&&refusedHomes.has(item.id));
    const text=refused?"Not saved":unsaved?(saveTrouble?"Waiting to save":"Saving…"):touring?"Sample house":h.role==="viewer"?"View only":"Saved";
    const box=el("saveStatus").parentElement;
    el("saveStatus").textContent=text;
    box?.classList.toggle("failed",!!refused||unsaved&&!!saveTrouble);
    box?.classList.toggle("quiet",text==="View only"||text==="Saved");
    el("detailSaveStatus").textContent=text==="View only"?"View-only access":text;
    const viewer=h.role==="viewer";
    el("viewOnly").hidden=!viewer;
    if(viewer)el("viewOnly").textContent=`View only. ${h.sharedBy||"The owner"} shared this home with you. Ask them for editor access to change it.`;
    const alert=unsaved&&(refused||saveTrouble);
    el("saveAlert").hidden=!alert;
    if(!alert)return;
    const offline=typeof navigator==="object"&&navigator.onLine===false;
    el("saveAlertText").textContent=refused?`A change to ${refused.name||"this home"} can’t be saved: ${refusedHomes.get(refused.id).message}`
      :saveTrouble.kind==="signin"?"Sign in again to save your changes."
      :`${offline?"You’re offline.":"Panelbook can’t be reached."} ${draftKept?"Changes are kept on this device and save once you’re back.":"Keep this page open until your changes are saved."}`;
    el("saveDiscardBtn").hidden=!refused;
    el("saveRetryBtn").hidden=offline&&!refused;
    el("saveRetryBtn").textContent=saveTrouble?.kind==="signin"&&!refused?"Sign in":"Try again";
  }

  // Edits that didn't reach the server yet are also kept in this browser. Each tab keeps its own.
  const DRAFT_KEY = "panelbook-unsaved:", draftTab = String(Math.random()).slice(2);
  const draftPrefix = () => `${DRAFT_KEY}${currentUser.id}:`;
  function keepDrafts() {
    clearTimeout(draftTimer);
    if(!currentUser)return;
    const homes=workbook.homes.filter(isUnsaved).map(h=>({id:h.id,base:savedHomes.get(h.id),mine:homeSnapshot(h)}));
    try{
      if(homes.length)localStorage.setItem(draftPrefix()+draftTab,JSON.stringify(homes));
      else localStorage.removeItem(draftPrefix()+draftTab);
      draftKept=true;
    }catch{draftKept=!homes.length;}
  }
  // Put edits kept from an earlier visit on top of what the server has now.
  function takeDrafts() {
    let keys=[],taken=0;
    try{keys=Object.keys(localStorage).filter(key=>key.startsWith(draftPrefix()));}catch{return 0;}
    for(const key of keys){
      try{
        for(const draft of JSON.parse(localStorage.getItem(key))){
          const h=workbook.homes.find(item=>item.id===draft.id);
          if(!h || h.role==="viewer")continue;
          const merged=mergeHomes(JSON.parse(draft.base),JSON.parse(draft.mine),JSON.parse(homeSnapshot(h)));
          if(!merged.panels.length)continue;
          merged.panels.forEach(assertPanel);
          Object.assign(h,merged);
          taken+=Number(isUnsaved(h));
        }
      }catch{ /* A damaged copy can't be used. */ }
    }
    // The panels were replaced even when the server already had every edit. Anything written to the old ones would be lost.
    state=home().panels.find(p=>p.id===workbook.selectedPanelId)||home().panels[0];
    workbook.selectedPanelId=state.id;
    keepDrafts();
    if(draftKept)for(const key of keys)if(key!==draftPrefix()+draftTab)localStorage.removeItem(key);
    return taken;
  }
  function reloadPage() {
    leaveField();
    keepDrafts();
    if(unsavedEdits()&&!draftKept)return;
    leaving=true;
    try{sessionStorage.setItem("panelbook-updated","1");}catch{ /* Only a note after the reload. */ }
    location.reload();
  }
  function askSignIn() {
    keepDrafts();
    const dialog=el("signInDialog");
    if(dialog.open || leaving || document.body.classList.contains("locked"))return;
    if(currentUser.isLocal){checkSession().catch(()=>{});return;}
    el("signInName").value=currentUser.username;
    el("signInPassword").value=el("signInError").textContent="";
    el("signInText").textContent=unsavedEdits()?"You were signed out. Your changes are kept and save as soon as you’re back in.":"You were signed out. Sign in to pick up where you left off.";
    toType(dialog);
    dialog.showModal();
  }
  // Before opening a sheet with a field to type in right away. Safari on an iPhone scrolls to where the field is at that
  // moment, so the sheet can't slide in from below then: its top would end up above the screen.
  function toType(dialog) {
    dialog.classList.add("still");
    dialog.addEventListener("close",()=>dialog.classList.remove("still"),{once:true});
  }
  // True when this browser is still signed in as the same person.
  async function checkSession() {
    const status=await api("/api/status");
    if(status.user && status.user.id===currentUser.id){
      csrfToken=status.csrf;
      if(status.version!==currentVersion)reloadPage();
      return !leaving;
    }
    if(status.user)reloadPage();
    return false;
  }

  function saveSoon() {
    clearTimeout(retryTimer);
    retryTimer=null;
    saveQueue=saveQueue.then(saveAll);
    return saveQueue;
  }
  // The note on the page is out of sight behind an open window.
  function mentionTrouble() {if(document.querySelector("dialog[open]"))notify(el("saveAlertText").textContent);}
  const waitingHome = () => workbook.homes.find(h=>isUnsaved(h) && refusedHomes.get(h.id)?.snapshot!==homeSnapshot(h));
  async function saveAll() {
    let renewed=false;
    for(let h=waitingHome();h && !leaving;h=waitingHome()){
      try{
        await saveHome(h);
        saveTrouble=null;retryCount=0;
      }catch(error){
        const status=error.status;
        if((status===403||status===401) && !renewed && currentUser){
          // Signing in again in another tab replaces the key this page sends along.
          renewed=true;
          try{if(await checkSession())continue;}catch{ /* Handled as a lost connection below. */ }
          if(leaving)return;
        }
        if([400,403,404,409,413].includes(status)){
          refusedHomes.set(h.id,{snapshot:homeSnapshot(h),message:error.message});
          keepDrafts();showSaveState();mentionTrouble();
          continue;
        }
        if(status===412){await whenCalm();reloadPage();if(leaving)return;}
        saveTrouble={kind:status===401?"signin":"offline"};
        if(status!==401)retryTimer=setTimeout(saveSoon,Math.min(20000,1500*2**retryCount++));
        keepDrafts();showSaveState();
        if(retryCount===1)mentionTrouble();
        break;
      }
    }
    keepDrafts();
    showSaveState();
  }
  async function saveHome(h) {
    for(let tries=0;;tries++){
      const sent=homeSnapshot(h);
      try{
        const {revision}=await api(`/api/homes/${h.id}`,"PUT",{...JSON.parse(sent),revision:h.revision});
        h.revision=revision;
        savedHomes.set(h.id,sent);
        refusedHomes.delete(h.id);
        return;
      }catch(error){
        if(error.status!==409 || tries>3)throw error;
        await mergeHome(h.id);
      }
    }
  }
  // For steps that load the homes again, which would drop edits still on their way.
  async function finishSaving() {
    await saveSoon();
    if(unsavedEdits())throw Error("Some changes aren’t saved yet. Wait until they are, then try again.");
  }
  function queueHomeSave(homeId) {
    const h=workbook.homes.find(item=>item.id===homeId);
    if(!h || !isUnsaved(h)){if(!saveTrouble)showSaveState();return;}
    clearTimeout(draftTimer);
    draftTimer=setTimeout(keepDrafts,800);
    // While there is no connection, the next try picks up everything at once.
    if(!saveTrouble)saveSoon();
    showSaveState();
  }
  function notify(message, ok = false, undo = false) {
    for (const id of ["settingsDialog","panelsDialog"]) {
      const dialog=el(id);
      if (dialog.open) dialog.querySelector(".dialog-warning").textContent=message;
    }
    const node = el("message"); node.textContent = message; node.classList.toggle("ok", ok);
    if (undo) {
      const button=document.createElement("button");
      button.type="button";button.textContent="Undo";button.onclick=undoMove;
      node.append(button);
    }
    el("detailMessage").textContent=el("circuitDetailDialog").open?message:"";
    el("planMessage").textContent=el("planDialog").open?message:"";
    el("houseMessage").textContent=el("houseDialog").open?message:"";
    el("wallMessage").textContent=el("wallDialog").open?message:"";
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => {
      node.textContent = "";
      for (const id of ["detailMessage","planMessage","houseMessage","wallMessage"]) el(id).textContent = "";
    }, ok && !undo ? 2400 : 8000);
  }
  function assertVerification(value,assigned) {
    if(!value || typeof value!=="object" || Array.isArray(value))throw Error("Invalid mapping verification.");
    const {status="unverified",verifiedAt="",verifiedBy=""}=value;
    if(typeof status!=="string" || !Object.hasOwn(VERIFICATION_LABELS,status) || typeof verifiedAt!=="string" || typeof verifiedBy!=="string" || verifiedBy.length>120 || !!verifiedAt!==!!verifiedBy.trim() || (status==="unverified" && (verifiedAt || verifiedBy)))throw Error("Invalid mapping verification.");
    if(verifiedAt && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(verifiedAt) || verifiedAt.startsWith("0000") || !Number.isFinite(Date.parse(verifiedAt)) || new Date(verifiedAt).toISOString()!==verifiedAt))throw Error("Invalid verification date.");
    if(status==="confirmed" && (!assigned || !verifiedAt))throw Error("Assign the mapping and record its date and person before confirming it.");
    return {status,verifiedAt,verifiedBy:verifiedBy.trim()};
  }
  function assertProtection(value) {
    if(!value || typeof value!=="object" || Array.isArray(value))throw Error("Invalid protection record.");
    const {type="unknown",deviceKind="custom",devicePointId=null,device="",resetLocation=""}=value;
    if(typeof type!=="string" || !Object.hasOwn(PROTECTION_LABELS,type) || typeof device!=="string" || device.length>160 || typeof resetLocation!=="string" || resetLocation.length>500)throw Error("Invalid protective device or reset location.");
    if(!["custom","breaker","point"].includes(deviceKind) || (deviceKind==="point"?!(Number.isSafeInteger(devicePointId)&&devicePointId>0):devicePointId!==null))throw Error("Invalid protective device selection.");
    return {type,deviceKind,devicePointId,device,resetLocation};
  }
  // The icon and the color someone chose for a circuit.
  function assertLook({icon,color}) {
    if(icon!==undefined&&!Object.hasOwn(CIRCUIT_ICONS,icon)||color!==undefined&&color!=="none"&&!Object.hasOwn(COLORS,color))throw Error("Invalid circuit icon or color.");
    return {...(icon?{icon}:{}),...(color?{color}:{})};
  }
  // What a switch and the things it controls keep about each other.
  function assertSwitches({link,switches,bottom},circuits) {
    const list=value=>{
      if(value===undefined)return [];
      if(!Array.isArray(value)||value.length>MOST_SWITCHES||!value.every(id=>Number.isSafeInteger(id)&&id>0))throw Error("Invalid switch link.");
      return [...new Set(value)];
    };
    if(link!==undefined&&!(Number.isSafeInteger(link)&&link>0))throw Error("Invalid switch link.");
    const by=list(switches),clean={...(link?{link}:{}),...(by.length?{switches:by}:{})};
    if(bottom==null)return clean;
    if(typeof bottom!=="object"||!(bottom.circuitId===null||Number.isSafeInteger(bottom.circuitId)))throw Error("Invalid lower half of an outlet.");
    const lower=list(bottom.switches);
    return {...clean,bottom:{circuitId:circuits.has(bottom.circuitId)?bottom.circuitId:null,...(lower.length?{switches:lower}:{})}};
  }
  function assertPanel(data) {
    if (!data || !Number.isInteger(data.spaces) || data.spaces < 2 || data.spaces > 84 || data.spaces % 2 || typeof data.name !== "string" || !data.types || Array.isArray(data.types) || typeof data.types !== "object" || !Array.isArray(data.circuits) || !Number.isSafeInteger(data.nextCircuitId) || data.nextCircuitId < 1) throw Error("Invalid panel format.");
    if (data.name.length > 80 || data.circuits.length > MAX_CIRCUITS) throw Error("Panel data exceeds the supported size.");
    const occupied = new Set();
    const types = {};
    for (const [raw, type] of Object.entries(data.types)) {
      const n = Number(raw);
      if (!/^[1-9]\d*$/.test(raw) || !isPosition(n,data.spaces) || !["single","double","tandem","quad"].includes(type)) throw Error("Invalid breaker type or position.");
      if (spansTwo(type)) {
        if (n + 2 > data.spaces || occupied.has(n) || occupied.has(n + 2)) throw Error("Overlapping or out-of-range two-space breaker.");
        occupied.add(n); occupied.add(n + 2);
      }
      types[n] = type;
    }
    for (const n of occupied) if (types[n] && n > 2 && spansTwo(types[n - 2])) throw Error("A covered position has its own breaker type.");
    const allowed = new Set();
    for (let n = 1; n <= data.spaces; n++) {
      if (occupied.has(n) && n > 2 && spansTwo(types[n - 2])) continue;
      const type = types[n] || "single";
      for (const key of (type === "tandem" ? [`${n}a`,`${n}b`] : type === "quad" ? [`${n}a`,`${n}b/${n+2}a`,`${n+2}b`] : [type === "double" ? `${n}/${n + 2}` : String(n)])) allowed.add(key);
    }
    if (Object.hasOwn(data,"ratings") && (!data.ratings || Array.isArray(data.ratings) || typeof data.ratings!=="object" ||
        Object.entries(data.ratings).some(([key,amps])=>!allowed.has(key) || !Number.isInteger(amps) || amps<1 || amps>400))) {
      throw Error("Invalid breaker rating or position.");
    }
    if (data.unused !== undefined && (!data.unused || Array.isArray(data.unused) || typeof data.unused!=="object" || Object.values(data.unused).some(value=>!["spare","blank"].includes(value)))) throw Error("Invalid spare breaker.");
    const usedIds = new Set(), usedAssignments = new Set();
    const circuits = data.circuits.map(c => {
      if (!c || !Number.isSafeInteger(c.id) || c.id < 1 || c.id >= data.nextCircuitId || usedIds.has(c.id) || typeof c.name !== "string" || c.name.length > 100 || ![120,240].includes(c.voltage) || !["circuits","points"].includes(c.labelMode) || typeof c.assignment !== "string" || (c.assignment && (!allowed.has(c.assignment) || usedAssignments.has(c.assignment))) || !isCompatible(c.voltage,c.assignment) || !(c.amps === null || (Number.isInteger(c.amps) && c.amps > 0 && c.amps <= 400)) || typeof c.gauge !== "string" || ![undefined,"aluminum"].includes(c.metal) || (c.gauge && !Object.hasOwn(WIRE_AMPS[c.metal||"copper"],c.gauge))) throw Error("Invalid, conflicting, or incompatible circuit record.");
      usedIds.add(c.id); if (c.assignment) usedAssignments.add(c.assignment);
      if (c.previousAmps!==undefined && (!Number.isInteger(c.previousAmps) || c.previousAmps<1 || c.previousAmps>400)) throw Error("Invalid previous rating.");
      return {id:c.id,name:c.name,assignment:c.assignment,voltage:c.voltage,amps:c.amps,...(c.previousAmps?{previousAmps:c.previousAmps}:{}),gauge:c.gauge,...(c.metal?{metal:c.metal}:{}),...assertWireOk(c.wireOk),...assertLook(c),labelMode:c.labelMode,
        verification:assertVerification(c.verification===undefined?{}:c.verification,!!c.assignment),protection:assertProtection(c.protection===undefined?{}:c.protection)};
    });
    if (!Array.isArray(data.points) || data.points.length > 1000 || !Number.isSafeInteger(data.nextPointId) || data.nextPointId < 1) throw Error("Invalid point data.");
    const ids=new Set();
    const points=data.points.map(p=>{
      if (!p || !Number.isSafeInteger(p.id) || p.id < 1 || p.id >= data.nextPointId || ids.has(p.id) || typeof p.name !== "string" || p.name.length > 160 || typeof p.location !== "string" || p.location.length > 500 || !(p.circuitId === null || Number.isSafeInteger(p.circuitId) && usedIds.has(p.circuitId))) throw Error("Invalid or duplicate point of consumption.");
      if(p.room!==undefined && (typeof p.room!=="string"||p.room.length>80))throw Error("Invalid room name.");
      if(p.spot!=null && (![p.spot.x,p.spot.y].every(v=>Number.isInteger(v)&&Math.abs(v)<=PLAN_LIMIT)||p.spot.face!==undefined&&!Object.hasOwn(FACES,p.spot.face)))throw Error("Invalid outlet position.");
      if(p.height!==undefined&&!(Number.isInteger(p.height)&&p.height>=1&&p.height<=HIGHEST))throw Error("Invalid outlet height.");
      if(p.box!==undefined&&!(p.box&&Number.isSafeInteger(p.box.id)&&p.box.id>0&&Number.isInteger(p.box.place)&&p.box.place>=0&&p.box.place<MOST_IN_BOX))throw Error("Invalid gang box.");
      const wiring=assertSwitches(p,usedIds);
      if(p.kind!==undefined&&!Object.hasOwn(KINDS,p.kind)||p.number!==undefined&&!(Number.isInteger(p.number)&&p.number>0&&p.number<=9999)||p.icon!==undefined&&!Object.hasOwn(ICONS,p.icon))throw Error("Invalid outlet type or number.");
      ids.add(p.id);
      return {id:p.id,circuitId:p.circuitId,name:p.name,location:p.location,...(p.kind?{kind:p.kind}:{}),...(iconOf(p)?{icon:p.icon}:{}),...(p.number?{number:p.number}:{}),...(p.room?.trim()?{room:p.room.trim(),...(p.spot?{spot:{x:p.spot.x,y:p.spot.y,...(p.spot.face?{face:p.spot.face}:{})},...(p.box?{box:{id:p.box.id,place:p.box.place}}:{})}:{})}:{}),...(p.height?{height:p.height}:{}),...wiring,
        verification:assertVerification(p.verification===undefined?{}:p.verification,p.circuitId!==null),protection:p.protection==null?null:assertProtection(p.protection)};
    });
    for(const record of [...circuits,...points]){
      const protection=record.protection,circuitId=Object.hasOwn(record,"circuitId")?record.circuitId:record.id;
      if(!protection || protection.deviceKind==="custom")continue;
      if(circuitId===null || (protection.deviceKind==="point" && !points.some(p=>p.id===protection.devicePointId && p.circuitId===circuitId)))throw Error("Choose a protective outlet on the same circuit.");
    }
    return normalizeRatings({name:data.name,spaces:data.spaces,types,...(data.ratings?{ratings:{...data.ratings}}:{}),...(data.unused?{unused:{...data.unused}}:{}),circuits,nextCircuitId:data.nextCircuitId,points,nextPointId:data.nextPointId});
  }
  function assertImport(data) {
    if (!data || data.version!==4 || !Array.isArray(data.homes) || !data.homes.length || data.homes.length>100 || !Number.isSafeInteger(data.nextHomeId) || !Number.isSafeInteger(data.nextPanelId)) throw Error("Invalid file or unsupported version (requires version 4).");
    const homeIds=new Set(),panelIds=new Set();
    const homes=data.homes.map(h=>{
      if(!h || !Number.isSafeInteger(h.id) || h.id<1 || h.id>=data.nextHomeId || homeIds.has(h.id) || typeof h.name!=="string" || h.name.length>80 || !Array.isArray(h.panels) || !h.panels.length || h.panels.length>100) throw Error("Invalid home data.");
      homeIds.add(h.id);
      const panels=h.panels.map(p=>{
        if(!p || !Number.isSafeInteger(p.id) || p.id<1 || p.id>=data.nextPanelId || panelIds.has(p.id) || !["main","sub"].includes(p.kind) || !(p.parentPanelId===null || Number.isSafeInteger(p.parentPanelId)) || !(p.parentCircuitId===null || Number.isSafeInteger(p.parentCircuitId))) throw Error("Invalid panel link.");
        panelIds.add(p.id);
        return {id:p.id,kind:p.kind,parentPanelId:p.parentPanelId,parentCircuitId:p.parentCircuitId,...assertPanel(p)};
      });
      const byId=new Map(panels.map(p=>[p.id,p]));
      if(!panels.some(p=>p.kind==="main")) throw Error("Each home requires a main panel.");
      for(const p of panels){
        if(p.kind==="main" && (p.parentPanelId!==null || p.parentCircuitId!==null)) throw Error("A main panel cannot have a feeder.");
        if(p.kind==="sub"){
          const parent=byId.get(p.parentPanelId);
          if(!parent || parent.id===p.id || (p.parentCircuitId!==null && !parent.circuits.some(c=>c.id===p.parentCircuitId && c.assignment))) throw Error("Invalid subpanel feeder.");
          const seen=new Set([p.id]); let cursor=parent;
          while(cursor){if(seen.has(cursor.id)) throw Error("Circular panel link.");seen.add(cursor.id);cursor=byId.get(cursor.parentPanelId);}
        }
      }
      const rooms=assertRooms(h.rooms);
      return {id:h.id,name:h.name,...(h.autoColors===true?{autoColors:true}:{}),panels,rooms,floors:assertFloors(h.floors,rooms)};
    });
    if(!homeIds.has(data.selectedHomeId) || !homes.find(h=>h.id===data.selectedHomeId).panels.some(p=>p.id===data.selectedPanelId)) throw Error("Invalid selected panel.");
    return {version:4,homes,nextHomeId:data.nextHomeId,nextPanelId:data.nextPanelId,selectedHomeId:data.selectedHomeId,selectedPanelId:data.selectedPanelId};
  }
  function load() {
    try {
      const raw=localStorage.getItem(SORT_KEY);
      if (raw) {
        const stored=JSON.parse(raw);
        if (["circuits","points"].every(table=>stored?.[table] && SORT_FIELDS[table].includes(stored[table].key) && [1,-1].includes(stored[table].dir))) sorts=stored;
      }
    } catch { /* Keep the default order if a stored preference is damaged. */ }
  }
  function totals() {
    const result = {A:0,B:0};
    for (const [key,amps] of Object.entries(state.ratings)) {
      if (key.includes("/")) { result.A += amps; result.B += amps; }
      else result[leg(breakerNumber(key))] += amps;
    }
    return result;
  }
  function renderTotals() {
    const t = totals(), diff = Math.abs(t.A-t.B), max = Math.max(t.A,t.B), balanced = diff <= max * .1;
    el("phaseA").textContent = `${t.A} A`; el("phaseB").textContent = `${t.B} A`; el("phaseDifference").textContent = `${diff} A`;
    const badge = el("balanceBadge"); badge.textContent = balanced ? "Balanced" : "Unbalanced"; badge.className = `badge ${balanced ? "balanced" : "unbalanced"}`;
    badge.title="Balanced when the difference is within 10% of the larger leg total.";
    if (!max) {badge.textContent="No ratings";badge.className="badge";}
    for (const side of ["A","B"]) {
      el("leg"+side).max=max||1;
      el("leg"+side).value=t[side];
    }
  }
  function breakerNumber(key) { return key ? Number.parseInt(key,10) : Infinity; }
  function breakerOrder(a,b) {
    const n=breakerNumber(a)-breakerNumber(b);
    if (Number.isFinite(n) && n) return n;
    if (!a || !b) return a ? -1 : b ? 1 : 0;
    return a.localeCompare(b,undefined,{numeric:true});
  }
  function compareValues(a,b) {
    if (a === null || a === "" || a === undefined) return b === null || b === "" || b === undefined ? 0 : 1;
    if (b === null || b === "" || b === undefined) return -1;
    return typeof a === "number" && typeof b === "number" ? a-b : String(a).localeCompare(String(b),undefined,{numeric:true,sensitivity:"base"});
  }
  function sortedRows(table) {
    const {key,dir}=sorts[table];
    const items=(table === "circuits" ? state.circuits : state.points).slice();
    const breakerKey=item => table === "circuits" ? item.assignment : circuitFor(item.circuitId)?.assignment || "";
    return items.sort((a,b)=>{
      const primary=key === "assignment" || key === "circuitId" ? breakerOrder(breakerKey(a),breakerKey(b)) : compareValues(a[key],b[key]);
      return primary*dir || a.id-b.id;
    });
  }
  function searchFields(table,item,panel=state) {
    if(table==="circuits")return {
      assignment:item.assignment||"Unassigned",name:item.name||"",voltage:`${item.voltage} V`,
      amps:item.amps==null?"":`${item.amps} A`,gauge:wireWords(item),
      labelMode:item.labelMode==="points"?"Outlet names":"Circuit name",
      verification:VERIFICATION_LABELS[verificationOf(item).status],
      protection:[protectionSearch(protectionOf(item),item,panel),...panel.points.filter(p=>p.circuitId===item.id&&p.protection).map(p=>protectionSearch(p.protection,item,panel))].join(" ")
    };
    const circuit=panel.circuits.find(c=>c.id===item.circuitId);
    const words=c=>c?`${c.assignment||"Unassigned"} · ${c.name||"Unnamed circuit"}`:"Unassigned";
    return {circuitId:words(circuit)+(ownHalf(item)?", bottom half "+words(panel.circuits.find(c=>c.id===item.bottom.circuitId)):""),
      name:pointName(item),room:item.room||"",location:item.location||"",id:String(item.id),verification:VERIFICATION_LABELS[verificationOf(item).status],
      protection:protectionSearch(protectionOf(circuit,item),circuit,panel)};
  }
  function searchPanels(scope) {
    if(scope==="panel")return [state];
    if(scope==="home")return home().panels;
    let root=state;
    while(root.parentPanelId!==null){
      const parent=panelById(root.parentPanelId);
      if(!parent)break;
      root=parent;
    }
    const ids=descendants(root.id);
    return home().panels.filter(panel=>ids.has(panel.id));
  }
  function normalizeSearch(value) { return String(value).toLocaleLowerCase().replace(/\s+/gu,""); }
  // Every word has to appear somewhere, in any order.
  function hasWords(text,query) {
    const all=normalizeSearch(text);
    return query.trim().split(/\s+/).every(word=>all.includes(normalizeSearch(word)));
  }
  function matchesSearch(fields,column,query) {
    return !query || (column==="all"?Object.values(fields):[fields[column]??""]).some(value=>normalizeSearch(value).includes(query));
  }
  function searchResultRow(table,panel,item,fields) {
    const values=table==="circuits"
      ? [panel.name||"Untitled panel",fields.assignment,item.name||"—",fields.voltage,fields.amps||"—",fields.gauge||"—",fields.labelMode]
      : [panel.name||"Untitled panel",fields.circuitId,item.name||"—",[item.room,item.location].filter(Boolean).join(" · ")||"—",String(item.id)];
    return `<tr>${values.map(value=>`<td>${escapeHTML(value)}</td>`).join("")}<td>${table==="circuits"?`<button class="button" type="button" data-detail-circuit="${item.id}" data-detail-panel="${panel.id}">Circuit details</button>`:`<button class="button" type="button" data-open-search-panel="${panel.id}">Open panel</button>`}</td>${table==="circuits"?circuitLine(item,panel,true):pointLine(item,panel,true)}</tr>`;
  }
  // The outlet table can show only one breaker, on the way from its map or for someone without room plans.
  let tableOnly=null;
  function showTable(only) {
    const section=document.querySelector(".points-section");
    if(only.panel!==state.id)choosePanel(only.panel);
    openBoard();
    tableOnly={...only,home:home().id,rooms:section.classList.contains("rooms-view")};
    el("pointSearch").value="";
    setMobileView("points");
    showRooms(false);
    applyTableSearch("points");
  }
  function leaveTable() {
    const rooms=tableOnly?.rooms;
    if(!tableOnly)return;
    tableOnly=null;
    applyTableSearch("points");
    if(rooms)showRooms();
  }
  function renderTableOnly() {
    const c=tableOnly&&tableOnly.home===home().id&&tableOnly.panel===state.id&&circuitFor(tableOnly.circuit),bar=el("tableOnly");
    if(!c)tableOnly=null;
    document.querySelector(".points-section").classList.toggle("one-breaker",!!c);
    bar.hidden=!c;
    if(!c)return;
    bar.innerHTML=`${breakerTag(c)}<div><h3>${escapeHTML(c.name||"Unnamed circuit")}</h3><p>${countKinds(pointsOn(c.id))}</p></div><span class="only-acts">${home().role==="viewer"||!c.assignment?"":'<button class="button" data-only="assign">Add or remove</button>'}${bestFloor(tableOnly)?'<button class="button" data-only="map">See on map</button>':""}</span><button class="icon-btn" data-only="" aria-label="Show all outlets">×</button>`;
  }
  function applyTableSearch(table) {
    const prefix=table==="circuits"?"circuit":"point";
    if(table==="points")renderTableOnly();
    const query=normalizeSearch(el(`${prefix}Search`).value);
    const column=el(`${prefix}SearchColumn`).value;
    const scope=el(`${prefix}SearchScope`).value;
    // On a phone these are out of sight, so the button says when they are in use.
    el(`${prefix}Filter`).classList.toggle("on",column!=="all"||scope!=="panel");
    const wide=scope!=="panel"&&!!query;
    const items=table==="circuits"?state.circuits:state.points;
    const byId=new Map(items.map(item=>[item.id,item]));
    let visible=0;
    for(const row of el(table==="circuits"?"circuitRows":"pointRows").rows){
      const item=byId.get(Number(table==="circuits"?row.dataset.circuitId:row.dataset.pointId));
      const fields=searchFields(table,item);
      row.hidden=!matchesSearch(fields,column,query)||table==="points"&&!!tableOnly&&![item?.circuitId,item?.bottom?.circuitId].includes(tableOnly.circuit);
      if(!row.hidden)visible++;
    }
    const results=el(`${prefix}SearchResults`);
    el(`${prefix}TableScroll`).hidden=wide;
    results.hidden=!wide;
    el(table==="circuits"?"emptyCircuits":"emptyPoints").hidden=wide||items.length>0;
    if(wide){
      const matches=[];
      let total=0;
      for(const panel of searchPanels(scope)){
        for(const item of table==="circuits"?panel.circuits:panel.points){
          total++;
          const fields=searchFields(table,item,panel);
          if(matchesSearch(fields,column,query))matches.push(searchResultRow(table,panel,item,fields));
        }
      }
      el(`${prefix}SearchRows`).innerHTML=matches.join("");
      visible=matches.length;
      const status=el(`${prefix}SearchStatus`);
      status.hidden=false;
      status.textContent=visible?`Showing ${visible} of ${total} ${table==="circuits"?"circuits":"outlets"} in ${scope==="tree"?"the connected panels":"this home"}.`:`No ${table==="circuits"?"circuits":"outlets"} match your search.`;
      return;
    }
    const status=el(`${prefix}SearchStatus`);
    status.hidden=!query||!items.length;
    if(!status.hidden)status.textContent=visible?`Showing ${visible} of ${items.length} ${table==="circuits"?"circuits":"outlets"}.`:`No ${table==="circuits"?"circuits":"outlets"} match your search.`;
  }
  function renderSortHeaders() {
    for (const [name,id] of [["circuits","circuitTable"],["points","pointTable"]]) {
      for (const button of el(id).querySelectorAll("[data-sort-key]")) {
        const active=sorts[name].key === button.dataset.sortKey;
        button.dataset.direction=active ? (sorts[name].dir === 1 ? "asc" : "desc") : "";
        button.closest("th").setAttribute("aria-sort",active ? (sorts[name].dir === 1 ? "ascending" : "descending") : "none");
      }
      document.querySelector(`[data-sort-by="${name}"]`).value=sorts[name].key;
      document.querySelector(`[data-sort-turn="${name}"]`).textContent=sorts[name].dir===1?"↑ Ascending":"↓ Descending";
    }
  }
  function changeSort(table,key) {
    if (!SORT_FIELDS[table]?.includes(key)) return;
    sorts[table].dir=sorts[table].key === key ? -sorts[table].dir : 1;
    sorts[table].key=key;
    if (table === "circuits") renderRows(); else renderPointRows();
    renderSortHeaders();applyRole();
    try { localStorage.setItem(SORT_KEY,JSON.stringify(sorts)); }
    catch { /* The order is only remembered where the browser allows it. */ }
  }
  // A breaker may have a rating even when no circuit is connected. Keep amps
  // on circuit records as a read-only projection for older v4 exports.
  function normalizeRatings(panel) {
    if (!Object.hasOwn(panel,"ratings")) {
      panel.ratings = {};
      for (const c of panel.circuits) {
        if (c.assignment && c.amps) panel.ratings[c.assignment] = c.amps;
        if (!c.assignment && c.amps) c.previousAmps = c.amps;
      }
    }
    for (const c of panel.circuits) c.amps = panel.ratings[c.assignment] ?? null;
    tidyUnused(panel);
    return panel;
  }
  function highestRating(panel) {
    return Math.max(0,...Object.values(panel?.ratings || {}));
  }
  function checkFeeder(c, key, rating) {
    if (!c) return true;
    for (const child of feederChildren(state.id,c.id)) {
      if (!key || !rating || rating < highestRating(child)) {
        notify(`Choose a rated 240 V breaker for ${child.name}. Its highest breaker rating is ${highestRating(child)} A.`);
        return false;
      }
    }
    return true;
  }
  function wireAlert(c, amps) {
    return wireOver(c,amps) && !wireHidden(c,amps) ? overWords(c,amps) : "";
  }
  function wireNote(c) {
    if (!wireOver(c,c.amps)) return "";
    const button=home().role==="viewer"?"":`<button type="button" class="detail-link" data-wire="${danger(c)?"hide":"show"}">${danger(c)?"Dismiss":"Show it again"}</button>`;
    if (danger(c)) return `<div class="detail-wide wire-note warn"><p>⚠ ${escapeHTML(overWords(c,c.amps))}</p>${button}</div>`;
    const when=new Date(c.wireOk.at).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});
    return `<div class="detail-wide wire-note"><p>Wire warning dismissed${c.wireOk.by?` by ${escapeHTML(c.wireOk.by)}`:""} on ${when}. ${escapeHTML(overWords(c,c.amps))}</p>${button}</div>`;
  }
  function askHideWire(c) {
    if (!c || home().role==="viewer" || !danger(c)) return;
    const dialog=el("wireDialog"),panel=state,amps=c.amps;
    el("wireText").textContent=`${overWords(c,amps)} Some situations allow it, so check your local electrical code or ask an electrician first.`;
    dialog.returnValue="";
    dialog.addEventListener("close",()=>{
      const now=panel===state&&circuitFor(c.id);
      if (dialog.returnValue!=="hide" || !now || !danger(now) || now.amps!==amps) return;
      now.wireOk={amps,gauge:now.gauge,...(now.metal?{metal:now.metal}:{}),at:new Date().toISOString(),by:currentUser?.isLocal?"":currentUser?.username||""};
      renderAll();notify("Warning dismissed for this circuit.",true);
    },{once:true});
    dialog.showModal();
  }
  function assertWireOk(value) {
    if (value===undefined) return {};
    const {amps,gauge,metal,at,by}=value||{};
    if (!Number.isInteger(amps) || amps<1 || amps>400 || ![undefined,"aluminum"].includes(metal) || !Object.hasOwn(WIRE_AMPS[metal||"copper"],gauge) || typeof by!=="string" || by.length>120
      || typeof at!=="string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at) || !Number.isFinite(Date.parse(at))) throw Error("Invalid wire warning.");
    return {wireOk:{amps,gauge,...(metal?{metal}:{}),at,by}};
  }
  function setRating(key, raw) {
    if (home().role === "viewer") return;
    const value = raw.trim(), amps = value ? Number(value) : null;
    const c = circuitAt(key);
    if (value && (!/^\d+$/.test(value) || amps < 1 || amps > 400)) {
      notify("Enter a whole number from 1 to 400 A.");
      return;
    }
    const feeder = panelById(state.parentPanelId)?.circuits.find(item=>item.id===state.parentCircuitId);
    if (feeder?.amps && amps > feeder.amps) {
      notify(`This subpanel’s feeder is rated ${feeder.amps} A.`);
      return;
    }
    if (!checkFeeder(c,key,amps)) return;
    if (amps) state.ratings[key] = amps;
    else delete state.ratings[key];
    if (amps && unusedAt(key)==="blank") delete state.unused[key];
    if (c && amps) delete c.previousAmps;
    normalizeRatings(state);
    if (wireAlert(c,amps)) notify(wireAlert(c,amps));
    renderAll();
  }
  function markMoved(c, key) {
    if (c.assignment === key) return;
    if (c.amps) c.previousAmps = c.amps;
    c.assignment = key;
    if (state.ratings[key]) delete c.previousAmps;
    invalidateMapping(c);
    for (const point of pointsFor(c.id)) invalidateMapping(point);
  }
  function finishMove(before, key, message) {
    normalizeRatings(state);
    lastMove = {panel:state,before,after:JSON.stringify(state)};
    if (key) { selected=owner(breakerNumber(key)); selectedKey=key; }
    renderAll();
    notify(message,true);
    return true;
  }
  function canUndo() {
    if (home().role === "viewer" || !lastMove) return false;
    if (lastMove.home) return lastMove.home===home() && lastMove.after===homeSnapshot(home());
    return lastMove.panel === state && lastMove.after === JSON.stringify(state);
  }
  // A deletion can reach further than one panel, so the whole home is kept until something else changes.
  function changeWithUndo(message, change) {
    const h=home(),panelId=state.id,before=homeSnapshot(h);
    change();
    for (const panel of h.panels) normalizeRatings(panel);
    lastMove={home:h,panelId,before,after:homeSnapshot(h)};
    renderAll();
    notify(message,true,true);
  }
  function updateUndo(){
    const available=canUndo();
    el("undoMove").hidden=!available;
    for(const button of document.querySelectorAll(".undo-batch"))button.hidden=!available;
  }
  function undoMove() {
    if (!canUndo()) {notify("Something else changed since, so this can’t be undone any more.");return;}
    const last=lastMove;
    lastMove=null;
    if (last.home) {
      Object.assign(home(),JSON.parse(last.before));
      state=panelById(last.panelId)||home().panels[0];
      workbook.selectedPanelId=state.id;
      showLatest();
    } else {
      delete state.unused;
      Object.assign(state,JSON.parse(last.before));
      renderAll();
    }
    notify("Change undone.",true);
  }
  function renameCircuit(id, name) {
    const c = circuitFor(id);
    if (c) { c.name = name; renderAll(); }
  }
  // A new name typed over a circuit can be meant for that circuit, so there it can also be renamed.
  function reviewAssignment(warnings, apply, typed) {
    const dialog = el("reviewDialog"), confirm = el("reviewConfirm"), rename = el("reviewRename");
    el("reviewTitle").textContent = typed ? `Rename ${typed.from}?` : "Review assignment";
    el("reviewWarnings").innerHTML = warnings.map(w=>`<li>${escapeHTML(w)}</li>`).join("");
    el("reviewNote").textContent = typed ? `Renaming it to “${typed.name}” keeps its wire and outlets.` :
      "Breaker ratings will stay in place. Verify the actual wiring and breaker labels before making physical changes.";
    confirm.textContent = typed ? "Create new circuit" : "Record change";
    confirm.classList.toggle("primary",!typed);
    rename.hidden = !typed;
    dialog.returnValue = "";
    dialog.addEventListener("close",()=>{
      if (dialog.returnValue==="confirm") apply();
      if (typed && dialog.returnValue==="rename") renameCircuit(typed.id,typed.name);
    },{once:true});
    dialog.showModal();
    if (typed) rename.focus();
  }
  function assignCircuit(c, key, create=false) {
    if (!c || home().role === "viewer" || key === c.assignment) return;
    if (key && (!assignments().includes(key) || !isCompatible(c.voltage,key))) {
      notify(`Choose a ${c.voltage} V breaker for ${c.name || "this circuit"}.`);
      return;
    }
    if (create && state.circuits.length >= MAX_CIRCUITS) { notify(`This panel already has ${MAX_CIRCUITS} circuits.`); return; }
    const from = c.assignment, other = key && circuitAt(key);
    const changes = [[c,key]];
    if (other) changes.push([other,from]);
    const warnings = [];
    for (const [item,to] of changes) {
      const amps = state.ratings[to], previous = item.amps || item.previousAmps;
      const name = item.name || "Unnamed circuit";
      if (!checkFeeder(item,to,amps)) return;
      if (!to && other) warnings.push(`${create ? "With a new circuit, " : ""}${name} will be unassigned. Its record and outlets will be kept.`);
      if (!to) continue;
      if (previous && previous !== amps) {
        warnings.push(`${name} moves from ${previous} A to ${amps ? amps+" A" : "an unknown rating"} on breaker ${to}.`);
      }
      if (wireAlert(item,amps)) warnings.push(`${name} at ${to}: ${wireAlert(item,amps)}`);
    }
    function apply() {
      const before = JSON.stringify(state);
      if (create) { state.nextCircuitId++; state.circuits.push(c); }
      for (const [item,to] of changes) markMoved(item,to);
      return finishMove(before,key,other && from ? "Circuits swapped. Breaker ratings stayed in place." :
        key ? `${c.name || "Circuit"} assigned to breaker ${key}.` : "Circuit unassigned.");
    }
    if (!warnings.length) return apply();
    reviewAssignment(warnings,apply,create && other && {id:other.id,from:other.name ? `“${other.name}”` : "this circuit",name:c.name});
  }
  // The spaces two breakers trade, or null without enough room for both of them whole.
  function tradedSpaces(from, to) {
    // A two-space assembly may trade places with two one-space assemblies.
    // Refuse partial overlaps or an exchange that would split another breaker.
    const size = spansTwo(kind(from)) || spansTwo(kind(to)) ? 2 : 1;
    const positions = n => size === 2 ? [n,n+2] : [n];
    const all = [...positions(from),...positions(to)];
    return new Set(all).size !== all.length || all.some(n=>!isPosition(n)) ||
      [from,to].some(n=>owner(n)!==n || (size===2 && spansTwo(kind(n+2)))) ? null : [positions(from),positions(to)];
  }
  function tradeBreakers([here,there]) {
    const types = {}, ratings = {}, unused = {}, moves = [], all = [...here,...there];
    for (const [spaces,start,end] of [[here,here[0],there[0]],[there,there[0],here[0]]]) {
      for (const n of spaces) {
        if (owner(n)!==n) continue;
        const target = end+n-start, type = kind(n);
        if (type!=="single") types[target] = type;
        const targets = keysAt(target,type);
        keysAt(n).forEach((key,i)=>{
          if (state.ratings[key]) ratings[targets[i]] = state.ratings[key];
          if (unusedAt(key)) unused[targets[i]] = unusedAt(key);
          const c = circuitAt(key);
          if (c) moves.push([c,targets[i]]);
        });
      }
    }
    for (const n of all) {
      for (const key of keysAt(n)) { delete state.ratings[key]; delete state.unused?.[key]; }
      delete state.types[n];
    }
    Object.assign(state.types,types);
    Object.assign(state.ratings,ratings);
    if (Object.keys(unused).length) state.unused = {...state.unused,...unused};
    for (const [c,key] of moves) markMoved(c,key);
  }
  function swapBreakers(from, to) {
    if (home().role === "viewer" || from === to) return;
    const spaces = tradedSpaces(from,to);
    if (!spaces) {
      notify("Choose two separate areas with enough room for the whole breaker.");
      return;
    }
    const before = JSON.stringify(state);
    tradeBreakers(spaces);
    return finishMove(before,keysAt(to)[0],"Breakers moved with their ratings and circuits.");
  }
  // Why something held can't be dropped on a position, in a few words.
  function whyNotMove(key, target, mode) {
    if (mode==="breaker") return tradedSpaces(owner(breakerNumber(key)),owner(breakerNumber(target))) ? "" : "Not enough room to swap here";
    const c = circuitAt(key);
    return !c ? "No circuit here to move" : isCompatible(c.voltage,target) ? "" : `Needs a ${c.voltage} V breaker`;
  }
  // Draws the panel as it would be after a move, over the real one. It works on a copy, so nothing changes yet.
  function showMovePreview(key, target, mode) {
    const grid = el("movePreview"), real = state, c = circuitAt(key);
    let arrived, displaced;
    state = JSON.parse(JSON.stringify(real));
    try {
      if (mode==="breaker") {
        const spaces = tradedSpaces(owner(breakerNumber(key)),owner(breakerNumber(target)));
        tradeBreakers(spaces);
        [displaced,arrived] = spaces.map(list=>list.filter(n=>owner(n)===n).flatMap(n=>keysAt(n)));
      } else {
        const other = circuitAt(target);
        circuitFor(c.id).assignment = target;
        if (other) other.assignment = key;
        [displaced,arrived] = [[key],[target]];
      }
      normalizeRatings(state);
      buildGrid(grid,buildSlot);
      fillSlots(grid);
      for (const [list,name] of [[displaced,"displaced"],[arrived,"arrived"]])
        for (const at of list) grid.querySelector(`[data-key="${at}"]`).classList.add(name);
    } finally { state = real; }
    grid.classList.toggle("whole",mode==="breaker");
    grid.hidden = false;
    el("panelGrid").classList.add("previewed");
  }
  function hideMovePreview() {
    el("movePreview").hidden = true;
    el("movePreview").replaceChildren?.();
    el("panelGrid").classList.remove("previewed");
  }
  // Says that nothing is meant to be here, so it no longer counts as empty. An empty word takes that back.
  function setUnused(key, word) {
    if (home().role==="viewer" || circuitAt(key) || unusedAt(key)===word) return;
    const before = JSON.stringify(state);
    state.unused = {...state.unused};
    if (word) state.unused[key] = word; else delete state.unused[key];
    if (word==="blank") delete state.ratings[key];
    return finishMove(before,key,word==="blank"?`Space ${key} is blank. It no longer counts as empty.`:word?`Breaker ${key} is a spare. It no longer counts as empty.`:`Breaker ${key} counts as empty again.`);
  }
  function newCircuit(name="", key="") {
    return {id:state.nextCircuitId,name,assignment:"",voltage:key.includes("/")?240:120,amps:null,
      gauge:"",labelMode:"circuits",verification:emptyVerification(),protection:emptyProtection()};
  }
  function selectKey(key) {
    selected = owner(breakerNumber(key));
    selectedKey = key;
    picked = true;
    showPicked();
    // On a phone the card covers the bottom of the panel, so what was tapped moves clear of it.
    if (cardTop()<window.innerHeight) rowFor(key).scrollIntoView({block:"nearest",behavior:calm.matches?"auto":"smooth"});
  }
  function unpick() {
    picked = false;
    showPicked();
  }
  function showPicked() {
    for (const row of el("panelGrid").querySelectorAll("[data-key]")) row.classList.toggle("selected",picked&&row.dataset.key===selectedKey);
    renderInspector();
    measureCard();
  }
  const measureCard = () => document.body.style.setProperty("--sheet",el("breakerCard").offsetHeight+"px");
  // Where the card of the picked breaker begins, if it lies over the page instead of beside the panel.
  function cardTop() {
    const card = el("breakerCard");
    return !card.hidden && getComputedStyle(card).position==="fixed" ? card.getBoundingClientRect().top : window.innerHeight;
  }
  function gaugeOptions(c) {
    return '<option value="">Unknown</option>'+WIRE_SIZES.filter(g=>Object.hasOwn(WIRE_AMPS[c?.metal||"copper"],g))
      .map(g=>`<option value="${g}"${g===c?.gauge?" selected":""}>${sizeWords(g)}</option>`).join("");
  }
  // One menu for the table, where two would double the height of every row.
  const wireOptions = c => '<option value="">Unknown</option>'+["copper","aluminum"].map(metal=>`<optgroup label="${metal==="copper"?"Copper":"Aluminum"}">${WIRE_SIZES.filter(g=>Object.hasOwn(WIRE_AMPS[metal],g))
    .map(g=>`<option value="${g} ${metal}"${g===c.gauge&&metal===(c.metal||"copper")?" selected":""}>${wireWords({gauge:g,metal:metal==="copper"?"":metal})}</option>`).join("")}</optgroup>`).join("");
  const metalOptions = c => `<option value="">Copper</option><option value="aluminum"${c?.metal?" selected":""}>Aluminum</option>`;
  function breakerHardware(key,type,editable) {
    const tied = key.includes("/");
    const mark = {single:"1 POLE",double:"2 POLE",tandem:"TANDEM",quad:"QUAD"}[type];
    const tag = "span";
    const amps = state.ratings[key];
    const rating = editable
      ? `<input class="slot-amps" inputmode="numeric" enterkeyhint="done" placeholder="—" autocomplete="off" aria-label="Breaker ${key} amps">`
      : `<span class="printed-amps">${amps || "—"}</span>`;
    // Two recesses, but only one top, continuous grip and rating per circuit.
    const pole = top => `<span class="pole" aria-hidden="true"><svg>
      <use href="#breaker-lever"/>${top?'<use href="#lever-hood"/>':""}
    </svg></span>`;
    return `<${tag} class="hardware${tied?" tied":""}">
      <span class="case-stamp" aria-hidden="true">${mark}<b>${tied?"240":"120"} V</b></span>
      ${pole(true)}${tied?pole(false):""}
      <span class="handle${amps>=100?" three-digits":""}">${rating}</span>
    </${tag}>`;
  }
  function syncHandle(input) {
    input.parentElement.classList.toggle("three-digits",input.value.length>=3);
  }
  function buildSlot(key,type) {
    const row = document.createElement("div");
    row.dataset.key = key;
    row.innerHTML = `
      <div class="tile">
        <span class="grip" title="Drag to move this circuit" aria-hidden="true"><svg viewBox="0 0 20 14"><path d="M2 2h16M2 7h16M2 12h16"/></svg></span>
        <span class="slot-icon"></span>
        <div class="label-wrap"><input class="slot-name" aria-label="Circuit at ${key}" role="combobox" aria-expanded="false" aria-autocomplete="list" maxlength="100" autocomplete="off" placeholder="Add circuit">
        <span class="wrapped-name" aria-hidden="true"></span><small></small>
        <div class="matches" role="listbox" hidden></div></div>
        <button class="num" aria-label="Select breaker ${key}">${key}</button>
      </div>
      ${breakerHardware(key,type,true)}`;
    return row;
  }
  function buildGrid(grid,makeRow) {
    grid.replaceChildren();
    for (let n=1;n<=state.spaces;n++) {
      if (owner(n)!==n) continue;
      const type=kind(n),slot=document.createElement("div");
      slot.className = `slot ${type} ${n%2?"left":"right"}`;
      slot.dataset.position = n;
      slot.style.gridColumn = n%2?"1":"2";
      slot.style.gridRow = `${Math.ceil(n/2)} / span ${spansTwo(type)?2:1}`;
      for (const key of keysAt(n)) slot.append(makeRow(key,type));
      grid.append(slot);
    }
  }
  function halfSpace(key) { return !key.includes("/") && /[ab]$/.test(key); }
  function compareRow(key,type) {
    const c=circuitAt(key),row=document.createElement("button");
    const name=c?c.name||"Unnamed circuit":emptyWord(key);
    row.className="breaker-row"+(halfSpace(key)?" half-space":"")+(c?" assigned":"")+(c&&danger(c)?" warning":"")+(unusedAt(key)?" "+unusedAt(key):"");
    row.dataset.compareKey=key;
    row.setAttribute("aria-label",unusedAt(key)==="blank"?`Space ${key}, blank`:`Breaker ${key}, ${name}, ${state.ratings[key]?state.ratings[key]+" amps":"unknown amperage"}`);
    row.dataset.color=colorOf(c);
    row.innerHTML=`<span class="tile"><span class="compare-label">${escapeHTML(name)}</span><span class="num">${key}</span></span>
      ${breakerHardware(key,type,false)}`;
    return row;
  }
  function highlightPosition(key) {
    const c=circuitAt(key),amps=state.ratings[key];
    for(const row of el("compareGrid").querySelectorAll("[data-compare-key]")){
      const active=row.dataset.compareKey===key;
      row.classList.toggle("selected",active);
      row.setAttribute("aria-pressed",active);
    }
    el("compareName").textContent=`${key} · ${c?c.name||"Unnamed circuit":emptyWord(key)}`;
    el("compareInfo").textContent=unusedAt(key)==="blank"?UNUSED.blank[1]:[amps?amps+" A":"Amps unknown",key.includes("/")?"240 V":"120 V",unusedAt(key)&&UNUSED.spare[1],
      wireWords(c),c&&pointsOn(c.id).length+" linked",c&&danger(c)&&"Check wire"].filter(Boolean).join(" · ");
    el("openBreaker").dataset.keyToOpen=key;
  }
  function showComparison() {
    const grid=el("compareGrid");
    el("compareTitle").textContent=state.name||"Panel";
    grid.style.setProperty("--rows",state.spaces/2);
    buildGrid(grid,compareRow);
    highlightPosition(selectedKey);
    el("compareDialog").showModal();
    grid.parentElement.scrollTop=0;
    grid.querySelector(".selected").scrollIntoView({block:"nearest"});
  }
  function fillSlots(grid) {
    const readonly = home().role==="viewer";
    for (const row of grid.querySelectorAll("[data-key]")) {
      const key = row.dataset.key, c = circuitAt(key), amps = state.ratings[key];
      const name = row.querySelector(".slot-name"), rating = row.querySelector(".slot-amps");
      const warning = wireAlert(c,amps), unused = unusedAt(key);
      row.className = "breaker-row"+(picked&&key===selectedKey?" selected":"")+(warning?" warning":"")+(c?" assigned":"")+(unused?" "+unused:"");
      row.classList.toggle("half-space",halfSpace(key));
      row.dataset.color = colorOf(c);
      if (name!==typingIn) name.value = c?.name || "";
      row.querySelector(".slot-icon").innerHTML = c ? icon(symbolFor(c)) : unused || readonly ? "" : icon("plus");
      row.querySelector(".wrapped-name").textContent = name.value;
      name.placeholder = c ? "Unnamed circuit" : unused ? UNUSED[unused][0] : readonly ? "Unassigned" : "Add circuit";
      name.title = c?.name || "Type to create or assign a circuit";
      if (rating!==typingIn) rating.value = amps ?? "";
      syncHandle(rating);
      rating.title = `Breaker ${key} · ${amps ? amps+" A" : "Amperage unknown"}${readonly?"":" · Edit amperage"}`;
      name.readOnly = rating.readOnly = readonly;
      const meta = row.querySelector("small");
      const points = c?.labelMode==="points" ? pointsOn(c.id).map(p=>nameOn(p,c.id)).join(", ") || "No outlets linked" : c && pointsOn(c.id).length ? outletCount(pointsOn(c.id).length) : "";
      // A phone only has room for the first of these.
      const [first="",...more] = unused ? [] : (warning ? ["⚠ Check wire"] : [wireWords(c),points]).filter(Boolean);
      meta.innerHTML = escapeHTML(first)+(more.length?`<span> · ${escapeHTML(more.join(" · "))}</span>`:"");
      meta.title = warning || [first,...more].join(" · ");
    }
  }
  function renderPanel() {
    const grid = el("panelGrid");
    const layout = layoutOf(state), here = home().id+":"+state.id;
    if (pickedIn!==here) { pickedIn = here; picked = false; }
    selected = owner(Math.min(selected,state.spaces));
    if (!keysAt(selected).includes(selectedKey)) selectedKey = keysAt(selected)[0];
    // Retain inputs across commits so Tab, clicks and drags don't lose focus.
    if (grid.dataset.layout!==layout) {
      grid.dataset.layout = layout;
      buildGrid(grid,buildSlot);
    }
    fillSlots(grid);
    el("panelCaption").textContent = state.name.trim() || "Untitled panel";
    el("tabPointCount").textContent = home().panels.reduce((count,p)=>count+p.points.length,0) || "";
    const loose = state.circuits.filter(c=>!c.assignment);
    el("looseCircuits").innerHTML = loose.length ? `<span>Not on a breaker</span>${loose.map(c=>`<button type="button" data-detail-circuit="${c.id}">${escapeHTML(c.name||"Unnamed circuit")}</button>`).join("")}` : "";
    updateUndo();
    const spaces = assignments().filter(key=>unusedAt(key)!=="blank"), review = reviewItems(state).length;
    const used = spaces.filter(key=>circuitAt(key)).length, spare = spaces.filter(unusedAt).length, empty = spaces.length-used-spare;
    const rest = [spare&&spare+" spare",empty&&empty+" empty"].filter(Boolean);
    inUse = [used+" in use",...rest].join(", ");
    el("mappedCount").textContent = `${used} of ${spaces.length} in use`;
    el("spareCount").textContent = rest.join(" · ");
    el("mappingBar").innerHTML = spaces.map(key=>`<i class="${circuitAt(key)?"filled":unusedAt(key)}"></i>`).join("");
    const rooms = groupRooms(state.points).filter(g=>g.name).length, free = state.points.filter(p=>!p.circuitId).length;
    el("outletTotal").textContent = state.points.length ? outletCount(state.points.length) : "No outlets yet";
    el("roomTotal").textContent = [rooms&&rooms+" room"+(rooms===1?"":"s"),free&&free+" without a breaker"].filter(Boolean).join(" · ");
    el("reviewStat").hidden = !review;
    el("reviewStat").textContent = review+" to review";
    el("aiStat").hidden = !(suggestsAi() && (empty || review));
    renderWhere();
    el("wireAlerts").innerHTML = state.circuits.filter(danger).map(c=>
      `<div><button data-alert="${escapeHTML(c.assignment)}">⚠ ${escapeHTML(c.assignment)} · ${escapeHTML(c.name || "Unnamed circuit")}: ${wireAlert(c,c.amps)}</button>${home().role==="viewer"?"":`<button data-dismiss="${c.id}" aria-label="Dismiss the warning for ${escapeHTML(c.name || "this circuit")}">Dismiss</button>`}</div>`).join("");
    renderInspector();
  }
  let inUse = "";
  // Beside the name of the home: how full the panel is, or which panel the table of outlets is about.
  function renderWhere() {
    const outlets = document.body.dataset.mobileView==="points", several = outlets && home().panels.length>1 && el("listView").getAttribute("aria-pressed")==="true";
    el("whereNote").textContent = several ? " · "+(state.name||"Untitled panel") : outlets ? "" : " · "+inUse;
    document.body.classList.toggle("one-list",outlets&&!several);
  }
  const outletCount = n => `${n} outlet${n===1?"":"s"}`;
  // An empty position has no circuit to move, only its breaker.
  const moveDefault = () => circuitAt(selectedKey)?"circuit":"breaker";
  const placeWords = key => (unusedAt(key)==="blank"?"Space ":"Breaker ")+key;
  function factWords(c, key) {
    if (key && unusedAt(key)==="blank") return UNUSED.blank[1];
    const amps = key && state.ratings[key];
    return [amps&&amps+" A",(c?.voltage||(key.includes("/")?240:120))+" V",wireWords(c),key&&unusedAt(key)&&UNUSED.spare[1],c&&danger(c)&&"⚠ Check wire"].filter(Boolean).join(" · ");
  }
  const lookSymbol = (c, key) => c?symbolFor(c):unusedAt(key)?"dash":"plus";
  // What someone can do with a breaker, the most likely first. The card and the full sheet share these.
  function breakerActions(c, key, card=false) {
    const readonly = home().role==="viewer", unused = key && unusedAt(key), count = c?pointsOn(c.id).length:0, list = [];
    // Where its outlets are, or a list of them while none are on the plan of the house.
    if (count) list.push(["seeOutlets",...bestFloor({panel:state.id,circuit:c.id})?["map","Show on map"]:["table","Show in table"]]);
    if (!readonly && key) {
      if (c) {
        if (!count) list.push(["assignOutlets","plus","Add outlets"]);
        list.push(["confirmBtn","check","Confirm"]);
      } else {
        if (unused!=="blank") list.push(["focusName","plus","Add circuit"]);
        list.push(["markSpare",unused?"undo":"dash",unused?"Use it again":"Mark as spare"]);
      }
      if (unused!=="blank") list.push(["moveBtn","move","Move"]);
    }
    if (card) list.push(["moreBtn","more",readonly?"Details":"More"]);
    return list.map(([act,symbol,words])=>`<button type="button"${card?` id="${act}"`:""} data-do="${act}">${icon(symbol)}<span>${words}</span></button>`).join("");
  }
  // Everything on a breaker, a room at a time, and whether someone saw it lose power.
  const confirmMark = record => {
    const status = verificationOf(record).status, note = checkNote(record);
    return `<i class="mark ${status}"${note?` title="${escapeHTML(note)}"`:""}>${status==="confirmed"?icon("check"):""}${VERIFICATION_LABELS[status]}</i>`;
  };
  function pointList(c) {
    return groupRooms(pointsOn(c.id)).flatMap(g=>g.items).map(p=>{
      const place = p.circuitId===c.id ? [p.room,p.location].filter(Boolean).join(" · ") : `The top half is on ${p.circuitId===null?"no circuit yet":circuitLabel(circuitFor(p.circuitId))}`;
      return `<button class="sheet-row" type="button" data-edit-point="${p.id}"><span class="row-icon">${icon(symbolOf(p))}</span><span class="row-words">${escapeHTML(nameOn(p,c.id,true))}${place?`<small>${escapeHTML(place)}</small>`:""}</span>${p.circuitId===c.id?confirmMark(p):""}</button>`;
    }).join("");
  }
  const linkRow = (act, words) => `<button class="sheet-row act" type="button" data-do="${act}"><span class="row-words">${words}</span>${icon("go")}</button>`;
  let cardButtons = "";
  function renderInspector() {
    const key = selectedKey, c = circuitAt(key), card = el("breakerCard"), actions = breakerActions(c,key,true), points = c?pointsOn(c.id):[];
    card.hidden = !picked;
    card.dataset.color = colorOf(c);
    document.body.classList.toggle("picked",picked);
    el("selectionInfo").innerHTML = `<span class="look-icon">${icon(lookSymbol(c,key))}</span><span class="card-words"><span id="selectionTitle">${placeWords(key)}</span><strong>${escapeHTML(c?c.name||"Unnamed circuit":emptyWord(key))}</strong><small>${escapeHTML([factWords(c,key),points.length&&outletCount(points.length).replace(" ","\u00a0")].filter(Boolean).join(" · "))}</small></span>`;
    // Left alone unless something changed, so a press that also ends an edit still lands on its button.
    if (cardButtons!==actions) el("cardActions").innerHTML = cardButtons = actions;
    el("linkedPanels").innerHTML = (c?feederChildren(state.id,c.id):[]).map(p=>`<button class="detail-link" type="button" data-open-panel="${p.id}">Feeds ${escapeHTML(p.name || "Untitled subpanel")} →</button>`).join("");
    el("connected").innerHTML = points.length ? `<h3>On this breaker</h3><div class="sheet-list">${pointList(c)}${home().role==="viewer"?"":linkRow("assignOutlets","Add or remove outlets")}</div>` : "";
  }
  const homeTitle = h => (h.name||"Untitled home")+(h.sharedBy?` · ${h.sharedBy}`:"");
  function renderNavigation() {
    const current=home(),select=el("homeSelect");
    select.innerHTML=workbook.homes.map(h=>`<option value="${h.id}"${h.id===current.id?" selected":""}>${escapeHTML(homeTitle(h))}</option>`).join("");
    el("removeHomeBtn").textContent=current.role==="owner"?"Delete home":"Leave home";

    el("mobileContextHome").textContent=el("homeLabel").textContent=homeTitle(current);
    el("quickPanels").innerHTML=current.panels.map(p=>`<button data-panel="${p.id}" class="${p===state?"active":""}">${icon("panel")}<span>${escapeHTML(p.name||"Untitled panel")}</span></button>`).join("");
    const nav=el("panelNav");nav.innerHTML="";
    function appendPanel(p,container){
      const tree=document.createElement("div");tree.className="panel-tree";
      const button=document.createElement("button");button.type="button";button.className=`sheet-row${p.id===state.id?" active":""}`;
      button.dataset.openPanel=String(p.id);
      const source=p.kind==="sub"?current.panels.find(x=>x.id===p.parentPanelId):null;
      const feeder=source?.circuits.find(c=>c.id===p.parentCircuitId);
      let feedValid=false;
      if(p.kind==="sub")try{validateFeeder(p.parentPanelId,p.parentCircuitId,p.id,p);feedValid=true;}catch{}
      button.innerHTML=`<span class="row-icon">${icon("panel")}</span><span class="row-words">${escapeHTML(p.name||"Untitled panel")}<small>${p.kind==="main"?"Main panel":`Subpanel · ${feedValid?`fed by ${escapeHTML(feeder.assignment)}`:"feeder required"}`}</small></span>${p.id===state.id?icon("check"):""}`;
      tree.append(button);
      const children=current.panels.filter(x=>x.parentPanelId===p.id);
      if(children.length){
        const branches=document.createElement("div");branches.className="panel-branches";
        for(const child of children)appendPanel(child,branches);
        tree.append(branches);
      }
      container.append(tree);
    }
    for(const p of current.panels.filter(p=>p.kind==="main")) appendPanel(p,nav);
    const row=el("feedRow");row.hidden=state.kind!=="sub";
    if(state.kind==="sub"){
      const blocked=descendants(state.id);
      el("parentPanelSelect").innerHTML=current.panels.filter(p=>!blocked.has(p.id)).map(p=>`<option value="${p.id}"${p.id===state.parentPanelId?" selected":""}>${escapeHTML(p.name||"Untitled panel")}</option>`).join("");
      const parent=panelById(state.parentPanelId);
      el("feederCircuitSelect").innerHTML=feederOptions(parent?.id,state.parentCircuitId,state.id,state);
      try{validateFeeder(state.parentPanelId,state.parentCircuitId,state.id,state);el("feederStatus").textContent="";}
      catch(error){el("feederStatus").textContent=error.message;}
    }
  }
  // One row of a table on a phone. All of it opens the record, where everything can be changed.
  const wordsCell = (name,notes) => `<span class="line-words"><b>${escapeHTML(name)}</b>${notes.length?`<small>${notes.join(" · ")}</small>`:""}</span>`;
  const againNote = record => verificationOf(record).status==="needs-recheck"&&"<em>Confirm again</em>";
  function circuitLine(c,panel=state,named=false) {
    const notes=[named&&escapeHTML(panel.name||"Untitled panel"),c.voltage===240&&"240 V",c.labelMode==="points"&&"Outlet names on the directory",danger(c)&&"<em>Check wire</em>",againNote(c)].filter(Boolean);
    return `<td class="line-cell"><button class="line" type="button" data-detail-circuit="${c.id}" data-detail-panel="${panel.id}" data-color="${colorOf(c)}"><span class="line-key">${escapeHTML(c.assignment||"–")}</span>${wordsCell(c.name||"Unnamed circuit",notes)}<span class="line-value">${c.amps?c.amps+" A":"–"}</span><span class="line-value">${escapeHTML(sizeOnly(c))}</span></button></td>`;
  }
  const sizeOnly = c => c.gauge?sizeWords(c.gauge)+(c.metal?" Al":""):"–";
  function pointLine(p,panel=state,named=false) {
    const c=panel.circuits.find(item=>item.id===p.circuitId),half=ownHalf(p)&&panel.circuits.find(item=>item.id===p.bottom.circuitId);
    const notes=[named&&panel.name,p.room,p.location].filter(Boolean).map(escapeHTML).concat(againNote(p)||[]);
    return `<td class="line-cell"><button class="line" type="button" data-edit-point="${p.id}" data-edit-panel="${panel.id}" data-color="${colorOf(c)}"><span class="line-icon">${icon(symbolOf(p))}</span>${wordsCell(pointName(p,true),notes)}<span class="line-key${c?.assignment?"":" none"}">${escapeHTML([c?.assignment||"–",ownHalf(p)&&(half?.assignment||"–")].filter(Boolean).join(" "))}</span></button></td>`;
  }
  const tableBadge = record => verificationOf(record).status==="unverified"?"":verificationBadge(record);
  function breakerOptions(c) {
    const keys = assignments();
    return [`<option value="">Unassigned</option>`,...keys.filter(k => isCompatible(c.voltage,k)).map(k => `<option value="${escapeHTML(k)}"${k === c.assignment ? " selected" : ""}>${escapeHTML(k)}${state.ratings[k]?" · "+state.ratings[k]+" A":""}${circuitAt(k) && c.assignment!==k?" ⇄ "+escapeHTML(circuitAt(k).name || "Unnamed"):""}</option>`)].join("");
  }
  function renderRows() {
    const body = el("circuitRows"); body.innerHTML = "";
    for (const c of sortedRows("circuits")) {
      const tr = document.createElement("tr"), name = escapeHTML(c.name||"circuit"); tr.dataset.circuitId = c.id; tr.dataset.color = colorOf(c); tr.className = danger(c) ? "row-warning" : "";
      tr.innerHTML = `<td class="assignment-cell"><select data-field="assignment" aria-label="Breaker for ${name}" title="${c.voltage} V positions only">${breakerOptions(c)}</select></td><td class="name-cell"><div class="named"><span class="line-icon">${icon(symbolFor(c))}</span><input data-field="name" aria-label="Circuit name for breaker ${escapeHTML(c.assignment || "unassigned")}" maxlength="100" placeholder="Kitchen lights" value="${escapeHTML(c.name)}">${tableBadge(c)}<button class="detail-link" type="button" data-detail-circuit="${c.id}" aria-label="Details for ${escapeHTML(c.name||"unnamed circuit")}">Details</button></div></td><td class="voltage-cell"><select data-field="voltage" aria-label="Voltage for ${name}"><option value="120"${c.voltage === 120 ? " selected" : ""}>120 V</option><option value="240"${c.voltage === 240 ? " selected" : ""}>240 V</option></select></td><td class="amps-cell">${c.assignment?`<button class="detail-link" data-go="${escapeHTML(c.assignment)}" title="Edit on breaker">${c.amps?c.amps+" A":"Set amps"}</button>`:"—"}</td><td class="gauge-cell"><select data-field="wire" aria-label="Wire for ${name}">${wireOptions(c)}</select><div class="wire-warning">${danger(c) ? "Check wire" : ""}</div></td><td class="label-cell"><select data-field="labelMode" aria-label="What the printed directory shows for ${name}"><option value="circuits"${c.labelMode === "circuits" ? " selected" : ""}>Circuit name</option><option value="points"${c.labelMode === "points" ? " selected" : ""}>Outlet names</option></select></td><td><button class="delete-btn" type="button" data-delete="${c.id}" aria-label="Delete circuit at ${escapeHTML(c.assignment || "unassigned")}" title="Delete circuit">×</button></td>${circuitLine(c)}`;
      body.append(tr);
    }
    const count = state.circuits.length;
    el("emptyCircuits").hidden = count > 0;
    el("circuitSearch").placeholder = count ? `Search ${count} circuit${count===1?"":"s"}` : "Search circuits";
    applyTableSearch("circuits");
  }
  function renderPointRows() {
    const body=el("pointRows"); body.innerHTML="";
    for (const p of sortedRows("points")) {
      const tr=document.createElement("tr"); tr.dataset.pointId=String(p.id); tr.dataset.color=colorOf(circuitFor(p.circuitId));
      const options=[`<option value="">Unassigned</option>`,...state.circuits.slice().sort((a,b)=>breakerOrder(a.assignment,b.assignment)).map(c=>`<option value="${c.id}"${p.circuitId === c.id ? " selected" : ""}>${escapeHTML(c.assignment || "Unassigned")} · ${escapeHTML(c.name || "Unnamed circuit")}</option>`)].join("");
      tr.innerHTML=`<td class="point-circuit-cell"><select data-point-field="circuitId" aria-label="Circuit for ${escapeHTML(pointName(p))}">${options}</select></td><td class="name-cell"><div class="named"><span class="line-icon">${icon(symbolOf(p))}</span><input data-point-field="name" aria-label="Name of outlet ${p.id}" maxlength="160" placeholder="${escapeHTML(pointName({...p,name:""}))}" value="${escapeHTML(p.name)}">${tableBadge(p)}<button class="detail-link" type="button" data-edit-point="${p.id}" data-edit-panel="${state.id}" aria-label="Details for ${escapeHTML(pointName(p))}">Details</button></div></td><td class="point-location-cell"><input data-point-field="room" maxlength="80" list="roomNames" placeholder="Room" aria-label="Room for ${escapeHTML(pointName(p))}" value="${escapeHTML(p.room)}"><textarea data-point-field="location" rows="1" aria-label="Location notes for ${escapeHTML(pointName(p))}" maxlength="500" placeholder="Location notes">${escapeHTML(p.location)}</textarea></td><td class="serial-cell"><span>${p.id}</span></td><td><button class="delete-btn" type="button" data-delete-point="${p.id}" aria-label="Delete ${escapeHTML(pointName(p))}" title="Delete">×</button></td>${pointLine(p)}`;
      body.append(tr);
    }
    const count=state.points.length;
    el("emptyPoints").hidden=count>0;
    el("pointSearch").placeholder=count?`Search ${outletCount(count)}`:"Search outlets";
    applyTableSearch("points");
    if(document.body.dataset.mobileView==="points")openBoard();
    renderBoard();roomOptions();
  }
  function renderAll() {
    el("panelName").value = state.name; el("spaceCount").value = String(state.spaces); el("autoColors").checked = !!home().autoColors;
    el("convertPanelBtn").textContent=state.kind==="main"?"Make subpanel":"Make main panel";
    renderNavigation();renderPanel(); renderTotals(); renderRows(); renderPointRows(); renderSortHeaders(); applyRole(); save();
    if(el("circuitDetailDialog").open)renderCircuitDetail();
    if(el("houseDialog").open)renderHouse(false);
    if(el("planDialog").open)renderPlan();
    if(el("wallDialog").open)renderWall();
    if(el("existing").open)renderExisting();
  }
  function applyRole() {
    const role=home().role,readonly=role==="viewer";
    document.body.dataset.role=role;
    el("shareHomeBtn").hidden=role!=="owner" || currentUser?.isLocal;
    el("importBtn").disabled=readonly;
    el("historyBtn").hidden=readonly;
    for(const id of ["renameHomeBtn","addMainBtn","addSubBtn","convertPanelBtn","deletePanelBtn","addCircuitBtn","addPointBtn","addRoomBtn","panelName","spaceCount","autoColors","parentPanelSelect","feederCircuitSelect"])
      el(id).disabled=readonly;
    for(const field of document.querySelectorAll("#circuitRows input,#circuitRows select,#circuitRows button:not([data-detail-circuit]),#pointRows input,#pointRows select,#pointRows textarea,#pointRows button:not([data-edit-point])"))field.disabled=readonly;
  }
  function convert(n,type) {
    const current = kind(n), marked = keysAt(n).some(unusedAt);
    if (type==="blank") { makeBlank(n); return; }
    if (current === type) { if (unusedAt(String(n))==="blank") setUnused(String(n),""); return; }
    if (spansTwo(type) && !spansTwo(current)) {
      const below = nextInColumn(n);
      if (below > state.spaces) { notify("A two-space breaker needs a free position below in the same column."); el("breakerType").value=current; return; }
      if (owner(below) !== below || kind(below) !== "single" || circuitAt(String(below)) || state.ratings[below]) { notify(`Position ${below} must be an unused single space before placing a two-space breaker.`); el("breakerType").value=current; return; }
    }
    const oldKeys=keysAt(n,current);
    const oldKey=current==="quad" ? (type==="double" ? oldKeys[1] : oldKeys[0]) : oldKeys[0];
    for(const key of oldKeys) if(key!==oldKey && (circuitAt(key)||state.ratings[key])) { notify(`Clear the circuit and rating at ${key} before changing this breaker type.`);el("breakerType").value=current;return; }
    const existing = circuitAt(oldKey);
    const newKey=type==="quad" ? (current==="double" ? `${n}b/${n+2}a` : `${n}a`) : type==="tandem" ? `${n}a` : designation(n,type);
    if (existing && !isCompatible(existing.voltage,newKey)) {
      notify(`Move the ${existing.voltage} V circuit off position ${oldKey} before changing its breaker type.`);el("breakerType").value=current;return;
    }
    if (existing) {
      if(existing.assignment!==newKey){invalidateMapping(existing);for(const p of pointsFor(existing.id))invalidateMapping(p);}
      existing.assignment=newKey;
    }
    const rating = state.ratings[oldKey];
    delete state.ratings[oldKey];
    if (rating) state.ratings[newKey]=rating;
    selectedKey = newKey;
    if (marked) for (const key of oldKeys) delete state.unused[key];
    if (spansTwo(type)) delete state.unused?.[n+2];
    if (type === "single") delete state.types[n]; else state.types[n] = type;
    tidyUnused(state);
    renderAll(); notify(`Position ${n} is now ${type.replace("double","double-pole")}.`,true);
  }
  // Takes the breaker out, so its spaces are blank. Circuits have to go first.
  function makeBlank(n) {
    const used=keysAt(n).find(circuitAt);
    if (used) { notify(`Move or unassign the circuit at ${used} first.`); el("breakerType").value=kind(n); return; }
    const before=JSON.stringify(state),spaces=spansTwo(kind(n))?[n,n+2]:[n];
    for (const key of keysAt(n)) { delete state.ratings[key]; delete state.unused?.[key]; }
    delete state.types[n];
    state.unused={...state.unused,...Object.fromEntries(spaces.map(space=>[space,"blank"]))};
    finishMove(before,String(n),`Space ${spaces.join(" and ")} ${spaces.length>1?"are":"is"} blank now.`);
  }
  function setSpaces(spaces) {
    if (spaces < state.spaces) {
      const beyond = state.circuits.some(c => c.assignment && (Number.parseInt(c.assignment,10) > spaces || (c.assignment.includes("/") && Number(c.assignment.split("/")[1]) > spaces)));
      if (beyond || Object.keys(state.ratings).some(key=>breakerNumber(key)>spaces)) { el("spaceCount").value = String(state.spaces); notify("Move circuits and ratings outside the new panel size before removing those spaces."); return; }
      for (let n=1;n<=spaces;n++) if (spansTwo(kind(n)) && n+2>spaces) { el("spaceCount").value=String(state.spaces); notify(`Convert the two-space breaker at ${n} before shrinking the panel.`); return; }
      for (const key of Object.keys(state.types)) if (Number(key)>spaces) delete state.types[key];
    }
    state.spaces=spaces; selected=Math.min(selected,spaces); tidyUnused(state); renderAll();
  }
  function addCircuit() {
    el("circuitSearch").value="";
    if (state.circuits.length>=MAX_CIRCUITS) {notify(`This panel already has ${MAX_CIRCUITS} circuits.`);return;}
    const id=state.nextCircuitId;
    state.circuits.push(newCircuit());
    state.nextCircuitId++;
    renderAll();
    // A phone's table only shows what there is. Its rows are filled in on their own sheet.
    if (phone.matches) { toType(el("circuitDetailDialog")); openCircuitDetail(id); el("detailName").focus({preventScroll:true}); }
    else el("circuitRows").querySelector(`[data-circuit-id="${id}"] [data-field="name"]`)?.focus();
  }
  // The face of a wall plate, drawn inside its 28 by 28 outline.
  const plateSymbols = {
    outlet:"M10 8.5v5M18 8.5v5M11.8 20.3v-.8a2.2 2.2 0 0 1 4.4 0v.8z",
    switch:"M11.6 6.8h4.8a1.4 1.4 0 0 1 1.4 1.4v11.6a1.4 1.4 0 0 1-1.4 1.4h-4.8a1.4 1.4 0 0 1-1.4-1.4V8.2a1.4 1.4 0 0 1 1.4-1.4zM10.4 14h7.2",
    light:"M11.7 18.6h4.6M12.7 21.6h2.6M11.7 18.6c0-1.6-.6-2.2-1.4-3.2a5 5 0 1 1 7.4 0c-.8 1-1.4 1.6-1.4 3.2",
    other:"M11.4 6.5v4M16.6 6.5v4M9.2 10.5h9.6v2.6a4.8 4.8 0 0 1-9.6 0zM14 18v3.5"};
  const symbols = {
    outlet:"M7.5 3.5h9a10 10 0 0 1 0 17h-9a10 10 0 0 1 0-17zM8.7 8v4M15.3 8v4M10.4 17v-.6a1.6 1.6 0 0 1 3.2 0v.6z",
    switch:"M8 2.5h8a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2zM10 7h4v10h-4zM10 12h4M12 8.7v1.6",
    light:"M9 18h6M10.2 21.5h3.6M9 18c0-2.2-.7-3-1.7-4.2a6.6 6.6 0 1 1 9.4 0C15.7 15 15 15.8 15 18",
    other:"M9 2.5v5M15 2.5v5M6 7.5h12V11a6 6 0 0 1-12 0zM12 17v4.5",
    move:"M7 4 3 8l4 4M3 8h13M17 12l4 4-4 4M21 16H8",more:"M5 12h.01M12 12h.01M19 12h.01",go:"m9 5 7 7-7 7",undo:"M9 5 3 11l6 6M3 11h11q7 0 7 8",
    kitchen:"M4 3v6q0 3 3 3t3-3V3M7 3v18m12 0V3q-5 2-5 10h5",
    laundry:"M4 2h16v20H4z M4 7h16 M8 4.5h.1 M16 14a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
    garage:"M3 21V8l9-5 9 5v13M7 21V11h10v10M7 15h10M7 19h10",
    bed:"M3 5v15m18 0v-8q0-3-4-3h-6v7M3 16h18M8 10a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0",
    bath:"M4 12V5.5a2.5 2.5 0 0 1 5 0M2.5 12h19v2.5a4.5 4.5 0 0 1-4.5 4.5H7a4.5 4.5 0 0 1-4.500-4.500zM6.500 19v2M17.500 19v2M7.300 6.500h3.400",
    sofa:"M5 11V7.500A2.500 2.500 0 0 1 7.500 5h9A2.500 2.500 0 0 1 19 7.500V11M3 10.500a2 2 0 0 1 4 0V14h10v-3.500a2 2 0 0 1 4 0V18H3zM5.500 18v2M18.500 18v2",
    office:"M3 4.500h18v11.500H3zM9 20h6M12 16v4",
    outside:"M12 21v-8M12 13C8 13 5.500 10.500 5.500 7.500S8.300 2.500 12 2.500s6.500 2 6.500 5S16 13 12 13zM12 13l3-3M8 21h8",
    plus:"M5 12h14M12 5v14",dash:"M6 12h12",check:"M4 12l5 5L20 6",
    panel:"M5 3h14v18H5zM12 3v18M5 9h14M5 15h14",
    bolt:"M14 2 4 14h7l-1 8 10-12h-7z",
    ai:"M10 4l2.3 5.7L18 12l-5.7 2.3L10 20l-2.3-5.7L2 12l5.7-2.3zM18.5 3v4.4M16.3 5.2h4.4M18.5 17v3.6M16.7 18.8h3.6",
    room:"M4 21h16M6 21V3h12v18M14 12h.1",
    map:"M9 4 3.5 6.5V20L9 17.5l6 2.5 5.5-2.5V4L15 6.5zM9 4v13.5M15 6.5V20",table:"M3.5 5h17v14h-17zM3.5 9.7h17M3.5 14.3h17M9.5 9.7V19",
    house:"M3 11 12 3l9 8M5 10v11h14V10M10 21v-6h4v6",
    plan:"M3 3h18v18h-7M10 21H3V3M3 12h7M14 12h7M14 21a7 7 0 0 0-4-6",
    "ev-charger":"M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M2.5 21h13M9.6 6.8 7 12h4l-2.6 5M14 12.5h1.5a2 2 0 0 1 2 2V16a1.8 1.8 0 0 0 3.6 0V9l-3-3.5",
    "water-heater":"M7.5 4.5h9a2 2 0 0 1 2 2V19a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2zM9.5 4.5v-3M14.5 4.5v-3M12 8.5c2 2.5 3 4 3 5.5a3 3 0 0 1-6 0c0-1.5 1-3 3-5.5z",
    "dishwasher":"M4 3h16v18H4zM4 7.5h16M8.5 11h7v1.5a3.5 3.5 0 0 1-7 0zM12 16v2.5M9.8 18.5h4.4",
    "disposal":"M2.5 4h19M8.5 4v3.5M15.5 4v3.5M6.5 7.5h11V17a3.5 3.5 0 0 1-3.5 3.5h-4A3.5 3.5 0 0 1 6.5 17zM17.5 12H21v8.5M10 12.5l4 3M14 12.5l-4 3",
    "range":"M4 7.5h16V21H4zM7.5 12h9v5h-9zM6.5 4.2h4M13.5 4.2h4",
    "oven":"M4 3h16v18H4zM4 8h16M7.5 12h9v5.5h-9zM8 5.5h.1M12 5.5h.1M16 5.5h.1",
    "range-hood":"M9 3h6v6l6 5.5V17H3v-2.5L9 9zM8 20.5h.1M12 20.5h.1M16 20.5h.1",
    "microwave":"M2.5 5.5h19v13h-19zM16 5.5v13M5.8 12.3c1.2-1.4 2.3-1.4 3.5 0s2.3 1.4 3.5 0M18.7 9.5h.1M18.7 13.5h.1",
    "refrigerator":"M6 2.5h12v19H6zM6 9.5h12M9.5 5.3v1.4M9.5 12.5v3.5",
    "washer":"M4 3h16v18H4zM4 7.2h16M16.3 14.2a4.3 4.3 0 1 1-8.6 0 4.3 4.3 0 1 1 8.6 0M7.9 14.2c1.4-1.2 2.7-1.2 4.1 0s2.7 1.2 4.1 0",
    "dryer":"M4 3h16v18H4zM4 7.2h16M16.5 14.2a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0M10.7 12.3q-1.2 1 0 2t0 2M13.7 12.3q-1.2 1 0 2t0 2",
    "air-conditioner":"M12 2.5v19M3.8 7.2l16.4 9.6M20.2 7.2 3.8 16.8M9.3 4.5 12 7l2.7-2.5M9.3 19.5 12 17l2.7 2.5",
    "heat-pump":"M4 4h16a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 17V5.5A1.5 1.5 0 0 1 4 4zM6 18.5V21M18 18.5V21M14.3 11.25a4.7 4.7 0 1 1-9.4 0 4.7 4.7 0 1 1 9.4 0M9.6 11.25c-1.5-1.3-1.5-3.2.1-4.7M9.6 11.25c1.9-.7 3.5.3 4 2.4M9.6 11.25c-.4 2-2 2.9-4 2.3M17.8 8.5h.7M17.8 11.25h.7M17.8 14h.7",
    "furnace":"M12.5 2.5c.5 3.5 5.5 6 5.5 12a6 6 0 0 1-12 0c0-2.3 1-4 2.3-5.2.3 1.7 1 2.6 2.2 3C10.5 9 10.3 5.5 12.5 2.5z",
    "heater":"M3.5 9h17v8.5h-17zM8 9v8.5M12 9v8.5M16 9v8.5M6.5 17.5v3M17.5 17.5v3M8 6q-1.2-1 0-2M12 6q-1.2-1 0-2M16 6q-1.2-1 0-2",
    "fan":"M12 10.4C8.2 9 8.4 3 12.2 3S14.6 7.6 12.9 10.3M13.4 12.8C16.5 10.2 21.6 13.4 19.7 16.7S14.5 16.5 13 13.6M10.6 12.8C11.3 16.8 6 19.6 4.1 16.3S6.9 11.9 10.1 12.1M13.7 12a1.7 1.7 0 1 1-3.4 0 1.7 1.7 0 1 1 3.4 0",
    "smoke-alarm":"M3.5 3.5h17V6a4 4 0 0 1-4 4h-9a4 4 0 0 1-4-4zM12 6.5h.1M8 21q-1.6-1.9 0-3.7t0-3.8M12 21q-1.6-1.9 0-3.7t0-3.8M16 21q-1.6-1.9 0-3.7t0-3.8",
    "door-opener":"M3 21V8l9-5 9 5v13M7 21V11h10v10M7 15h10M7 19h10",
    "pump":"M10 20a6 6 0 1 1 6-6V3.5h4.5V14M10 8h6M16 14A6 6 0 0 1 10 20M5 21.5h10M12 14a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
    "hot-tub":"M3 12h18v4.5a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4zM8 9q-1.6-1.5 0-3t0-3M12 9q-1.6-1.5 0-3t0-3M16 9q-1.6-1.5 0-3t0-3"
  };
  const icon = kind => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${symbols[kind]}"/></svg>`;
  // What a circuit is for, going by its name: an icon and a color. The first match counts.
  const GUESSES = [
    ["ev-charger","teal",/\bev\b|\bcar\b|charger|tesla/],["hot-tub","blue",/hot.?tub|\bspa\b|jacuzzi|sauna/],["water-heater","blue",/water.?heater|hot.?water|tankless/],
    ["heat-pump","teal",/heat.?pump/],["pump","blue",/pump\b(?!.*heat)|\bwell\b|\bsump|septic|\bpool\b/],["air-conditioner","teal",/air.?con|\bac\b|\ba\/c\b|mini.?split|cooling|condenser/],
    ["furnace","red",/furnace|boiler|air handler|\bhvac\b/],["heater","red",/heat|radiator|baseboard/],["microwave","orange",/microwave/],["dishwasher","orange",/dish.?washer/],
    ["disposal","orange",/disposal|garburator/],["range-hood","orange",/\bhood\b/],["oven","orange",/\boven/],["range","orange",/\brange\b|stove|cook.?top/],
    ["refrigerator","orange",/fridge|refrigerator|freezer/],["dryer","pink",/dryer/],["washer","pink",/washer|washing/],["laundry","pink",/laundry/],
    ["smoke-alarm","red",/smoke|\balarm/],["light","yellow",/light|lamp|sconce|chandelier|\bswitch/],["fan","teal",/\bfans?\b/],
    ["house","green",/\bshed|\bbarn|cabin|guest house|outbuilding/],["door-opener","green",/door opener/],["garage","green",/garage|\bshop\b|workshop|workbench/],
    ["outside","green",/outside|outdoor|porch|patio|\bdeck\b|\byard|garden|exterior/],["bath","blue",/\bbath|vanity|shower|toilet|powder/],["bed","purple",/bed.?room|nursery|closet/],
    ["kitchen","orange",/kitchen|counter|island|pantry|dining/],["office","purple",/office|computer|study|\bdesk\b|server|network/],["sofa","purple",/living|family|\bden\b|\btv\b|media|play.?room|lounge/],
    ["panel","",/sub.?panel|\bpanel\b/]];
  const guessFor = name => GUESSES.find(([,,words])=>words.test(name.toLowerCase()));
  const COLORS = {red:"Red",orange:"Orange",yellow:"Yellow",green:"Green",teal:"Teal",blue:"Blue",purple:"Purple",pink:"Pink"};
  const symbolFor = c => c.icon||guessFor(c.name)?.[0]||"outlet";
  // Circuits are plain until someone picks a color, or has the home color all of them. A name that says
  // nothing still gets one then, the same for "Cottage 1" and "Cottage 2".
  function autoColor(name) {
    const guess=guessFor(name)?.[1],words=name.toLowerCase().replace(/[^\p{L}]+/gu," ").trim(),all=Object.keys(COLORS);
    return guess||(words?all[[...words].reduce((sum,letter)=>(sum*31+letter.codePointAt(0))%9973,7)%all.length]:"");
  }
  const colorOf = c => c?.color==="none"?"":c?.color||(c&&home().autoColors?autoColor(c.name):"");
  const KINDS = {outlet:"Outlet",switch:"Switch",light:"Light",other:"Device"};
  function kindOf(p) {
    return KINDS[p.kind]?p.kind:/switch|dimmer/i.test(p.name||"")?"switch":/light|lamp|sconce|chandelier/i.test(p.name||"")?"light":"outlet";
  }
  // What a device wired in for good can be shown as. Until someone names it, it goes by these words.
  const ICONS = {"ev-charger":"EV charger","water-heater":"Water heater","dishwasher":"Dishwasher","disposal":"Disposal","range":"Range","oven":"Oven","range-hood":"Range hood","microwave":"Microwave","refrigerator":"Refrigerator","washer":"Washer","dryer":"Dryer","air-conditioner":"Air conditioner","heat-pump":"Heat pump","furnace":"Furnace","heater":"Heater","fan":"Fan","smoke-alarm":"Smoke alarm","door-opener":"Door opener","pump":"Pump","hot-tub":"Hot tub"};
  const CIRCUIT_ICONS = {outlet:"Outlets",light:"Lights",kitchen:"Kitchen",laundry:"Laundry",bath:"Bathroom",bed:"Bedroom",sofa:"Living room",office:"Office",garage:"Garage",house:"Building",outside:"Outside",panel:"Panel",...ICONS};
  const iconOf = p => kindOf(p)==="other"&&Object.hasOwn(ICONS,p.icon||"")?p.icon:"";
  const symbolOf = p => iconOf(p)||kindOf(p);
  const kindWords = p => ICONS[iconOf(p)]||KINDS[kindOf(p)];
  const lowered = words => /^[A-Z]{2}/.test(words)?words:words.toLowerCase();
  const editLabel = p => "Edit "+lowered(kindWords(p));
  // Naming an outlet is optional. One without a name goes by its room, type and number. A room's only dishwasher needs no number.
  function pointName(p,short=false) {
    if(p.name?.trim())return p.name;
    const name=kindWords(p)+(iconOf(p)&&p.number===1?"":" "+(p.number||"#"+p.id));
    return !short&&p.room?p.room+" "+lowered(name):name;
  }
  const ownHalf = p => !!p.bottom&&kindOf(p)==="outlet"&&p.bottom.circuitId!==p.circuitId;
  // For a list of what is on one circuit: which half of an outlet that is, if it isn't all of it.
  const nameOn = (p,id,short=false) => pointName(p,short)+(ownHalf(p)?p.circuitId===id?" (top half)":" (bottom half)":"");
  const pointWords = p => [p.room,p.name,kindWords(p),pointName(p)].join(" ");
  function numberPoint(p) {
    if(p.name?.trim()){delete p.number;return;}
    const taken=home().panels.flatMap(panel=>panel.points).filter(o=>o!==p&&!o.name?.trim()&&symbolOf(o)===symbolOf(p)&&normalizedName(o.room)===normalizedName(p.room)).map(o=>o.number||0);
    if(!p.number||taken.includes(p.number))p.number=Math.max(0,...taken)+1;
  }
  function glyph(kind) {return `<span class="glyph ${Object.hasOwn(ICONS,kind)?"other":kind}">${icon(kind)}</span>`;}
  const normalizedName = value => (value||"").trim().toLocaleLowerCase();
  function groupRooms(points) {
    const groups=new Map();
    for(const p of points){
      const id=normalizedName(p.room);
      if(!groups.has(id))groups.set(id,{name:p.room?.trim()||"",items:[]});
      groups.get(id).items.push(p);
    }
    return [...groups.values()].sort((a,b)=>!a.name-!b.name || a.name.localeCompare(b.name,undefined,{numeric:true}));
  }
  function roomOptions(extra=[]) {
    el("roomNames").innerHTML=groupRooms([...home().panels.flatMap(panel=>panel.points),...extra])
      .filter(g=>g.name).map(g=>`<option value="${escapeHTML(g.name)}"></option>`).join("");
  }
  function circuitLabel(c) {
    return c ? [c.assignment && "#"+c.assignment,c.name||"Unnamed circuit"].filter(Boolean).join(" · ") : "Unassigned";
  }
  function linkPoint(p,next) {
    if(p.circuitId===next)return;
    preservePointProtection(p,next);
    invalidateMapping(p);
    // The lower half follows, unless it is on a breaker of its own.
    if(p.bottom&&p.bottom.circuitId===p.circuitId)p.bottom.circuitId=next;
    p.circuitId=next;
    tidyHalves(p);
  }
  // Switches. One that controls something has a link: a number of its own, that everything it controls keeps a list of.
  // An outlet whose halves differ keeps the lower one in "bottom". The rest of it is then about the upper one.
  const MOST_SWITCHES = 12;
  const HALVES = {top:"Top half",bottom:"Bottom half"};
  const newLink = () => 1+Math.floor(Math.random()*2**40);
  // Every switch in the home that has a link. A list can still hold one that was deleted, which then means nothing.
  function switchKeys() {
    return new Map(home().panels.flatMap(panel=>panel.points.filter(p=>p.link&&kindOf(p)==="switch").map(p=>[p.link,panel.id+":"+p.id])));
  }
  const alive = (list,live) => (list||[]).filter(id=>live.has(id));
  const alike = (a,b) => a.length===b.length&&a.every(id=>b.includes(id));
  function tidyHalves(p) {
    for(const part of [p,p.bottom])if(part?.switches&&!part.switches.length)delete part.switches;
    if(p.bottom&&p.bottom.circuitId===p.circuitId&&alike(p.switches||[],p.bottom.switches||[]))delete p.bottom;
  }
  // One device with its panel, its circuit and what switches it. "half" is the lower half of an outlet, when that differs.
  function entryOf(panel,p,live=switchKeys()) {
    const find=id=>panel.circuits.find(c=>c.id===id),kind=kindOf(p),by=kind==="switch"?[]:alive(p.switches,live),e={key:panel.id+":"+p.id,p,panel,c:find(p.circuitId)};
    if(by.length)e.by=by;
    if(p.bottom&&kind==="outlet"){
      const lower=alive(p.bottom.switches,live);
      if(p.bottom.circuitId!==p.circuitId||!alike(by,lower))e.half={c:find(p.bottom.circuitId),by:lower};
    }
    return e;
  }
  const allEntries = () => {const live=switchKeys();return home().panels.flatMap(panel=>panel.points.map(p=>entryOf(panel,p,live)));};
  const entryAt = key => {const [panel,id]=key.split(":").map(Number),there=panelById(panel),p=there?.points.find(p=>p.id===id);return p?entryOf(there,p):null;};
  // Everything that is switched together: all of its switches, and what each of them turns on.
  function setups(entries=allEntries()) {
    const live=switchKeys(),groups=new Map();
    for(const e of entries)for(const [by,half] of e.half?[[e.by,"top"],[e.half.by,"bottom"]]:[[e.by,""]]){
      if(!by?.length)continue;
      const id=[...by].sort().join();
      if(!groups.has(id))groups.set(id,{switches:by.map(link=>live.get(link)),loads:[]});
      groups.get(id).loads.push({key:e.key,half});
    }
    return [...groups.values()];
  }
  const setupsOf = (key,all=setups()) => all.filter(s=>s.switches.includes(key)||s.loads.some(l=>l.key===key));
  const breakerWords = c => c.assignment?"breaker "+c.assignment:c.name||"an unnamed circuit";
  // One half of an outlet on a breaker of its own.
  function linkHalf(p,half,next) {
    p.bottom||={circuitId:p.circuitId,...(p.switches?{switches:[...p.switches]}:{})};
    const {bottom}=p;
    if(half==="top"){delete p.bottom;linkPoint(p,next);p.bottom=bottom;}
    else if(bottom.circuitId!==next){invalidateMapping(p);bottom.circuitId=next;}
    tidyHalves(p);
  }
  // Let a switch control something, or only half of an outlet. Whichever of the two has no breaker yet gets the other's.
  // Returns what to tell about it, if anything.
  function connect(sw,load,half="") {
    const {p}=load,s=sw.p,live=switchKeys(),near=load.panel===sw.panel,name=pointName(p,true),own=pointName(s,true);
    // Changing a breaker works on the panel that is open.
    const link=(point,id,part="")=>{const shown=state;state=sw.panel;try{if(part)linkHalf(point,part,id);else linkPoint(point,id);}finally{state=shown;}};
    s.link||=newLink();
    live.set(s.link,sw.key);
    const add=part=>{part.switches=[...new Set([...alive(part.switches,live),s.link])];};
    if(half&&!p.bottom)p.bottom={circuitId:p.circuitId,...(p.switches?{switches:[...p.switches]}:{})};
    const part=half==="bottom"?p.bottom:p,was=part.circuitId,there=load.panel.circuits.find(c=>c.id===was);
    if(half)add(part);else for(const each of [p,p.bottom])if(each)add(each);
    let note="",keep=null;
    if(near&&!sw.c&&there){link(s,was);note=`${own} is on ${breakerWords(there)} now, like ${name}.`;}
    else if(near&&sw.c&&was!==sw.c.id){
      if(half){
        link(p,sw.c.id,half);
        note=`The ${half} half is on ${breakerWords(sw.c)} now, like its switch.`;
        keep=there?{words:`Keep it on ${there.assignment||"its circuit"}`,id:was}:null;
      }else if(!there){link(p,sw.c.id);note=`${name} is on ${breakerWords(sw.c)} now, like its switch.`;}
      else note=`${name} is on ${breakerWords(there)}, but its switch is on ${breakerWords(sw.c)}. One of them is probably wrong.`;
    }
    tidyHalves(p);
    return {note,keep};
  }
  function disconnect(sw,load) {
    for(const part of [load.p,load.p.bottom])if(part?.switches)part.switches=part.switches.filter(id=>id!==sw.p.link);
    tidyHalves(load.p);
  }
  function makePoints(names,room,location,circuitId,offset=0,kind="",icon="") {
    return names.map((name,i)=>({id:state.nextPointId+offset+i,name,location,...(room?{room}:{}),...(kind?{kind}:{}),...(kind==="other"&&icon?{icon}:{}),circuitId,
      verification:emptyVerification(),protection:null}));
  }
  let draft=null;
  function openPicker(organize=false){
    if(home().role==="viewer")return;
    const c=organize?null:circuitAt(selectedKey);
    draft={organize,key:selectedKey,circuit:c,added:[],chosen:new Set(c?pointsFor(c.id).map(p=>p.id):[])};
    el("pickerTitle").textContent=organize?"Set room for selected outlets":"Assign outlets";
    el("pickerContext").textContent=organize?state.name:`${state.name} · Breaker ${selectedKey} · ${c?.name|| (c?"Unnamed circuit":"New circuit")}`;
    el("roomField").hidden=!organize;
    el("newCircuitField").hidden=organize||!!c;
    el("pickAdd").hidden=organize;
    el("targetRoom").value=el("pickerName").value=el("pickSearch").value="";
    el("pickFilter").value="all";
    roomOptions();
    // On the plan as soon as there is more than one room to look at. The list stays a tap away.
    const drawn=organize?0:drawnRooms().length;
    el("pickView").hidden=!drawn;
    draft.view=drawn>1?"map":"list";
    openPickMap(assignWay,el("pickGroups"));
    el("picker").showModal();
    renderPicker();
    el("pickGroups").scrollTop=0;
    el(draft.view==="list"&&!touch.matches?"pickSearch":"picker").focus();
  }
  function showPick(view,filter="all"){
    draft.view=view;
    el("pickSearch").value="";
    el("pickFilter").value=filter;
    renderPicker();
    el("pickGroups").scrollTop=0;
  }
  function matchingPoints(items,query,filter){
    return items.filter(p=>{
      if(filter==="selected"&&!draft.chosen.has(p.id) || filter==="free"&&p.circuitId!==null ||
         filter==="missing"&&p.room || filter==="unplaced"&&!offMap(p) || filter==="recheck"&&verificationOf(p).status!=="needs-recheck")return false;
      return hasWords([pointWords(p),p.location,"#"+p.id,circuitLabel(circuitFor(p.circuitId))].join(" "),query);
    });
  }
  function pointTile(p){
    const c=circuitFor(p.circuitId),fresh=p.id>=state.nextPointId;
    return `<button class="point-tile" data-point="${p.id}" aria-pressed="${draft.chosen.has(p.id)}">
      ${glyph(symbolOf(p))}<span><strong>${escapeHTML(pointName(p,true))}</strong>
      <small>${fresh?"":"#"+p.id}${p.location?" · "+escapeHTML(p.location):""}</small>
      <span class="source ${c?"linked":""}">${escapeHTML(fresh?"New outlet":circuitLabel(c))}</span></span>
      <i>${icon("check")}</i></button>`;
  }
  function renderGroups(root,items){
    root.innerHTML=groupRooms(items).map(({name,items})=>`<section class="room-group"><h3>${icon("room")}<span>${escapeHTML(name||"No room")}</span><b>${items.length}</b>
      <button data-toggle-room>${items.every(p=>draft.chosen.has(p.id))?"Deselect":"Select"} all</button></h3>
      <div class="tiles">${items.map(pointTile).join("")}</div></section>`).join("")||
      `<div class="empty">${state.points.length||draft.added.length?"No matching outlets. Try another search or filter.":"No outlets yet. Add a room’s outlets and switches together, one name per line."}</div>`;
  }
  function renderPicker(){
    const {added,view}=draft,map=view==="map";
    for(const button of el("pickView").children)button.setAttribute("aria-pressed",button.dataset.view===view);
    el("pickMap").hidden=!map;
    el("pickGroups").hidden=el("pickFilters").hidden=map;
    if(map){renderPickMap();updatePickSummary();return;}
    const root=el("pickGroups"), scroll=root.scrollTop, focus=document.activeElement;
    const id=focus?.dataset?.point;
    renderGroups(root,matchingPoints([...state.points,...added],el("pickSearch").value,el("pickFilter").value));
    root.scrollTop=scroll;
    if(id)root.querySelector(`[data-point="${id}"]`)?.focus({preventScroll:true});
    updatePickSummary();
  }
  // Choosing outlets where they are: the whole house once its rooms are together, otherwise one room at a time.
  // Confirming a breaker uses the same map, so who it is for decides what it shows, and what a tap does.
  let pickMap=null,pickWay=null;
  const assignWay={
    shows:()=>draft?.view==="map",
    draw:()=>renderPicker(),
    linked:()=>state.points.filter(p=>draft.chosen.has(p.id)),
    entry:pickEntry,
    wanted:e=>e.on,
    lit:()=>[...draft.chosen],
    count:on=>on?`${on} selected`:"",
    away:()=>state.points.filter(offMap).length,
    list:()=>showPick("list","unplaced"),
    toggle:togglePick,
    place:placeFromPicker,
    hint(page,here) {
      return page==="cards"?"Choose a room, then tap its outlets.":!here?"No outlets here yet.":
        page==="room"?"Tap the outlets on this breaker.":"Tap the outlets on this breaker, or a room to get closer.";
    }
  };
  const drawnRooms = () => (home().rooms||[]).filter(r=>r.walls.length);
  const offMap = p => !p.spot||!p.room||!roomPlan(p.room)?.walls.length;
  const pickMarks = scale => ({small:scale>1.05,tag:Math.max(.72,Math.min(1,1.3/scale))});
  function pickPages(){
    const joined=houseFloors().some(f=>f.rooms.length>1);
    return {floors:joined?houseFloors().filter(f=>f.rooms.length):[],loose:joined?waitingRooms():drawnRooms()};
  }
  function openPickMap(way,above){
    pickWay=way;
    if(above.nextElementSibling!==el("pickMap"))above.after(el("pickMap"));
    // Start on the floor where most of this breaker's outlets are.
    const linked=way.linked().filter(p=>!offMap(p)).map(p=>roomPlan(p.room).id);
    const count=f=>linked.filter(id=>f.rooms.some(r=>r.room===id)).length;
    const [first]=pickPages().floors.sort((a,b)=>count(b)-count(a));
    pickMap={floor:first?.id||0,room:"",near:0,note:"",box:null,zoomed:false,touches:new Map(),drag:null,pinch:null};
  }
  function showPickPage(floor,room=""){
    Object.assign(pickMap,{floor,room,near:0,note:"",box:null,zoomed:false});
    pickWay.draw();
  }
  function pickRooms(){
    const {floor,room}=pickMap,plan=room&&roomPlan(room);
    return plan?[{id:plan.id,plan,room:plan}]:floor?layoutFloor(houseFloors().find(f=>f.id===floor)).rooms:[];
  }
  // Every outlet looks the way it will once this is applied. Those on other panels can't be chosen here.
  function pickEntry(e){
    const {chosen,circuit,key}=draft,away=e.panel!==state,on=!away&&chosen.has(e.p.id);
    return {...e,away,on,c:on?{...circuit,assignment:key}:!away&&circuit&&e.c===circuit?undefined:e.c};
  }
  function pickCard(plan){
    const entries=roomEntries(plan.name).map(pickWay.entry),on=pickWay.count(entries.filter(e=>e.on).length,entries),box=planBox(plan,entries.map(e=>e.p),200,130,14);
    return `<button class="room-card" data-pick-room="${escapeHTML(plan.name)}"><span class="room-thumb"><svg class="plan" viewBox="${box.x} ${box.y} ${box.w} ${box.h}" aria-hidden="true">${planMarkup(plan,entries.map(e=>({...e,c:e.on?e.c:undefined})),{scale:box.scale,thumb:true})}</svg></span>
      <strong>${escapeHTML(plan.name)}</strong><small>${entries.length?`${entries.length} outlet${entries.length===1?"":"s"}`:"No outlets yet"}</small>${on?`<small class="on">${on}</small>`:""}</button>`;
  }
  function renderPickMap(){
    const {floors,loose}=pickPages(),{floor,room}=pickMap,cards=!floor&&!room;
    const tabs=floors.length+(floors.length&&loose.length?1:0)>1;
    el("pickTabs").innerHTML=room?`<button class="icon-btn" data-pick-floor="0" aria-label="Back to rooms"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg></button><strong>${escapeHTML(room)}</strong>`:
      tabs?floors.map(f=>`<button data-pick-floor="${f.id}" aria-pressed="${f.id===floor}">${escapeHTML(f.name)}</button>`).join("")+(loose.length?`<button data-pick-floor="0" aria-pressed="${cards}">Other rooms</button>`:""):"";
    el("pickCards").hidden=!cards;
    el("pickStage").hidden=cards;
    el("pickCards").innerHTML=cards?loose.map(pickCard).join(""):"";
    el("pickFit").hidden=true;
    el("pickAway").innerHTML="";
    drawPickMap();
    renderPickNote();
  }
  function renderPickNote(){
    const {room,floor,note}=pickMap,away=pickWay.away(),here=pickRooms().some(r=>roomEntries(r.plan.name).some(e=>e.p.spot));
    el("pickNote").textContent=note||pickWay.hint(room?"room":floor?"floor":"cards",here);
    el("pickPlace").hidden=!pickWay.place||!floor&&!room;
    el("pickOff").hidden=!away;
    el("pickOff").textContent=`${away} not on the map`;
  }
  // From here to the map where outlets are added, and back. The choice for the breaker waits meanwhile, and what is new is
  // selected afterwards. Everything else there works as if nobody was choosing anything.
  let placing=null;
  const placingNote = () => placing?`<p class="placing">What you add here gets selected for breaker ${escapeHTML(placing.draft.key)}. Choose <b>Done</b> to go back to it.</p>`:"";
  function placeFromPicker() {
    const {room,near,floor}=pickMap,plan=room?roomPlan(room):near&&planById(near);
    placing={draft,panel:state.id,next:state.nextPointId,on:new Set(state.points.filter(p=>!offMap(p)).map(p=>p.id))};
    draft=null;
    if(plan){openRoom(plan.name,"","outlets");return;}
    openHouse();
    houseView.floor=floor;
    editHouse("outlets");
  }
  function backToPicker() {
    if(!placing||el("planDialog").open||el("houseDialog").open)return;
    const {draft:was,panel,next,on}=placing;
    placing=null;
    if(!el("picker").open||!panelById(panel))return;
    if(state.id!==panel)choosePanel(panel);
    if(selectedKey!==was.key)pointAt(was.key);
    draft=was;
    if(was.circuit)was.circuit=circuitFor(was.circuit.id)||null;
    // Outlets that were only named so far have the numbers after the last one. That is further on now.
    const by=state.nextPointId-next,real=new Set(state.points.map(p=>p.id)),chosen=[...was.chosen].map(id=>id>=next?id+by:id);
    for(const p of was.added)p.id+=by;
    const fresh=state.points.filter(p=>!on.has(p.id)&&!offMap(p)&&p.circuitId===null);
    was.chosen=new Set([...chosen.filter(id=>real.has(id)||was.added.some(p=>p.id===id)),...fresh.map(p=>p.id)]);
    const drawn=drawnRooms().length,{floor,room}=pickMap;
    el("pickView").hidden=!drawn;
    if(!drawn)was.view="list";
    // Stay where it was, unless what is new is somewhere else or that place is gone.
    const there=room?roomPlan(room):houseFloors().some(f=>f.id===floor&&f.rooms.length),shown=there?new Set(pickRooms().map(r=>r.id)):null;
    if(!shown||fresh.some(p=>!shown.has(roomPlan(p.room).id)))openPickMap(assignWay,el("pickGroups"));
    Object.assign(pickMap,{near:0,box:null,zoomed:false,note:fresh.length?`${countKinds(fresh)} added and selected.`:""});
    renderPicker();
  }
  const pickLit = () => ({kind:"spot",open:true,mates:pickWay.lit().map(id=>state.id+":"+id)});
  function drawPickMap(refit=true){
    if(!pickMap||!pickWay.shows()||!pickMap.floor&&!pickMap.room)return;
    const canvas=el("pickCanvas"),{room,floor}=pickMap,rooms=pickRooms(),width=canvas.clientWidth||360,height=canvas.clientHeight||360;
    if(!pickMap.box||refit&&!pickMap.zoomed){
      pickMap.near=0;
      pickMap.box=room?planBox(rooms[0].plan,roomEntries(room).map(e=>e.p),width,height,46):frameHouse(rooms,width,height,width>700?52:34);
    }else Object.assign(pickMap.box,{w:width*pickMap.box.scale,h:height*pickMap.box.scale});
    const {x,y,w,h,scale}=pickMap.box,pick=pickLit(),names=scale<.5;
    canvas.setAttribute("viewBox",[x,y,w,h].join(" "));
    canvas.innerHTML=room?planMarkup(rooms[0].plan,withDots(gather(rooms[0].plan,roomEntries(room).map(pickWay.entry)),scale,{},pick),{scale,pick,names}):
      houseMarkup(houseFloors().find(f=>f.id===floor),{scale,pick,names,marks:pickMarks(scale),entry:pickWay.entry});
    el("pickFit").hidden=!pickMap.zoomed;
    pointAway(el("pickAway"),pickMap,width,height,rooms,new Set(rooms.filter(r=>roomEntries(r.plan.name).some(e=>e.p.spot&&pickWay.wanted(pickWay.entry(e)))).map(r=>r.id)));
  }
  function glidePick(frame){
    const canvas=el("pickCanvas");
    glide(pickMap,frame(canvas.clientWidth||360,canvas.clientHeight||360),()=>drawPickMap(false));
  }
  function nearPick(id){
    const {plan,fit,room}=pickRooms().find(r=>r.id===id);
    pickMap.near=id;
    const spots=roomEntries(plan.name).filter(e=>e.p.spot).map(e=>houseAnchor(plan,fit,e.p.spot));
    glidePick((width,height)=>boxAround([...cornersOf(room),...spots],width,height,44));
  }
  function togglePick({p,panel}){
    const {chosen,circuit}=draft,name=pointName(p);
    if(panel!==state)pickMap.note=`${name} is on ${panel.name}. Open that panel to change it.`;
    else{
      const on=!chosen.has(p.id),mine=!!circuit&&p.circuitId===circuit.id;
      if(on)chosen.add(p.id);else chosen.delete(p.id);
      pickMap.note=on?mine?`${name} stays on this breaker.`:p.circuitId?`${name} moves here from ${circuitLabel(circuitFor(p.circuitId))}.`:`${name} added.`:
        mine?`${name} comes off this breaker.`:`${name} left as it was.`;
    }
    updatePickSummary();
  }
  function tapPick(p,pointer){
    const {box:{scale},room,near}=pickMap,rooms=pickRooms(),marks=room?{small:false,tag:1}:pickMarks(scale),found=spotsNear(rooms,p,scale,marks,pickLit(),9,pickWay.entry);
    // From further away a finger covers several outlets, so get closer before choosing one.
    if((found.length>1||found[0]?.several)&&!room&&pointer!=="mouse"&&(marks.small||found[0].dot)&&near!==found[0].room){nearPick(found[0].room);return;}
    if(found.length){pickWay.toggle(found[0].e);drawPickMap(false);renderPickNote();return;}
    const id=room?0:roomUnder(rooms,p);
    if(id&&id!==near)nearPick(id);
  }
  function wirePickMap(){
    const canvas=el("pickCanvas"),at=e=>({x:e.clientX,y:e.clientY});
    canvas.onpointerdown=e=>{
      if(!pickMap?.box||e.button)return;
      e.preventDefault();
      if(document.activeElement?.matches("#picker input"))document.activeElement.blur();
      if(e.isPrimary){pickMap.touches.clear();pickMap.pinch=null;}
      pickMap.gliding=pickMap.drag=null;
      pickMap.touches.set(e.pointerId,at(e));
      canvas.setPointerCapture(e.pointerId);
      if(pickMap.touches.size>1)startPinch(canvas,pickMap);
      else pickMap.drag={at:at(e),place:placeIn(canvas,pickMap.box,at(e)),moved:false};
    };
    canvas.onpointermove=e=>{
      if(!pickMap?.touches.has(e.pointerId))return;
      const {drag,pinch}=pickMap,to=at(e);
      pickMap.touches.set(e.pointerId,to);
      if(pinch)movePinch(canvas,pickMap);
      else if(drag&&(drag.moved||Math.hypot(to.x-drag.at.x,to.y-drag.at.y)>=6)){drag.moved=true;moveView(canvas,pickMap,drag.place,to,pickMap.box.scale);}
      else return;
      drawPickMap(false);
    };
    const lift=(e,tap)=>{
      if(!pickMap?.touches.delete(e.pointerId))return;
      const {drag}=pickMap;
      pickMap.drag=null;
      if(pickMap.pinch)endPinch(canvas,pickMap);
      else if(tap&&drag&&!drag.moved)tapPick(drag.place,e.pointerType);
    };
    canvas.onpointerup=e=>lift(e,true);
    canvas.onpointercancel=e=>lift(e,false);
    canvas.addEventListener("wheel",e=>{
      if(!pickMap?.box)return;
      e.preventDefault();
      moveView(canvas,pickMap,placeIn(canvas,pickMap.box,at(e)),at(e),wheelZoom(e,pickMap.box.scale));
      drawPickMap(false);
    },{passive:false});
    el("pickFit").onclick=()=>{pickMap.zoomed=false;drawPickMap();};
    el("pickAway").onclick=e=>{
      const id=Number(e.target.closest("[data-away]")?.dataset.away);
      if(id)glidePick((width,height)=>frameBuilding(pickRooms(),id,width,height));
    };
    el("pickTabs").onclick=e=>{const id=e.target.closest("[data-pick-floor]")?.dataset.pickFloor;if(id)showPickPage(Number(id));};
    el("pickCards").onclick=e=>{const name=e.target.closest("[data-pick-room]")?.dataset.pickRoom;if(name)showPickPage(0,name);};
    el("pickOff").onclick=()=>pickWay.list();
    el("pickPlace").onclick=()=>pickWay.place();
    el("pickView").onclick=e=>{const view=e.target.closest("button")?.dataset.view;if(view&&view!==draft.view)showPick(view);};
    for(const id of ["picker","confirmDialog"])el(id).oncancel=e=>{if(e.target===el(id)&&pickMap?.room&&pickWay.shows()){e.preventDefault();showPickPage(0);}};
    new ResizeObserver(()=>{if(pickMap&&!pickMap.drag&&!pickMap.pinch)drawPickMap();}).observe(canvas);
  }
  function movingPoints({chosen,circuit}){
    return state.points.filter(p=>chosen.has(p.id)&&p.circuitId!==null&&p.circuitId!==circuit?.id);
  }
  function updatePickSummary(){
    const {circuit,chosen,added,organize}=draft;
    const newCount=added.filter(p=>chosen.has(p.id)).length;
    const moving=movingPoints(draft);
    const removed=circuit?pointsFor(circuit.id).filter(p=>!chosen.has(p.id)).length:0;
    const changed=removed>0||newCount>0||state.points.some(p=>chosen.has(p.id)&&p.circuitId!==circuit?.id);
    el("pickCount").textContent=`${chosen.size} selected`;
    el("pickSummary").textContent=organize?"Only selected outlets will change rooms.":
      [moving.length&&`${moving.length} to reassign`,removed&&`${removed} to unlink`,newCount&&`${newCount} new`].filter(Boolean).join(" · ")||"Tap to link or unlink.";
    el("applyPick").disabled=organize?!chosen.size:!changed;
    el("applyPick").textContent=!organize&&moving.length?"Review":"Apply";
  }
  function applyBatch(batch,name){
    if(home().role==="viewer")return;
    const {chosen,organize,added,key}=batch;
    let c=batch.circuit;
    if(organize){
      if(!name)throw Error("Enter a room name first.");
      for(const p of state.points)if(chosen.has(p.id))setRoom(p,name);
      return;
    }
    if(!c){
      if(!name)throw Error("Name the new circuit first.");
      if(state.circuits.some(item=>normalizedName(item.name)===normalizedName(name)))throw Error("That circuit exists. Assign it on the map first, or use a different name.");
      if(state.circuits.length>=MAX_CIRCUITS)throw Error(`This panel already has ${MAX_CIRCUITS} circuits.`);
      c=newCircuit(name,key);
      c.assignment=key;
      state.nextCircuitId++;
      state.circuits.push(c);
    }
    for(const p of state.points){
      if(chosen.has(p.id))linkPoint(p,c.id);
      else if(p.circuitId===c.id)linkPoint(p,null);
    }
    for(const p of added){
      if(!chosen.has(p.id))continue;
      state.points.push({...p,id:state.nextPointId++,circuitId:c.id});
      numberPoint(state.points.at(-1));
    }
  }
  function reviewLinks(){
    const moved=movingPoints(draft);
    if(draft.organize||!moved.length){commitPicker();return;}
    el("confirmLinksContext").textContent=`These ${moved.length} outlet or switch records will move to breaker ${draft.key}. If you had confirmed them, confirm them again there.`;
    el("linkChanges").innerHTML=moved.map(p=>`<li><strong>#${p.id} · ${escapeHTML(pointName(p))}</strong>
      <small>${escapeHTML([p.room,circuitLabel(circuitFor(p.circuitId))].filter(Boolean).join(" · "))}</small></li>`).join("");
    el("confirmLinks").showModal();
  }
  function commitPicker(){
    if(!draft||home().role==="viewer")return;
    const {organize}=draft;
    const before=JSON.stringify(state);
    try{applyBatch(draft,el(organize?"targetRoom":"pickerName").value.trim());}
    catch(error){el("pickSummary").textContent=error.message;return;}
    el("picker").close();
    finishMove(before,selectedKey,organize?"Rooms updated.":"Outlet assignments updated.");
  }
  let pointEditing=null,iconEditing="";
  // The icons to choose from, for anything that isn't an outlet, switch or light. Once one is chosen, only that one shows.
  function renderIcons(open) {
    const readonly=home().role==="viewer",other=el("editKind").value==="other",key=iconEditing||"other";
    el("editIcon").hidden=!other;
    el("iconNow").innerHTML=glyph(key)+`<span>${ICONS[iconEditing]||"Something else"}</span>`+(readonly?"":`<b>${open?"Close":"Change"}</b>`);
    el("iconNow").setAttribute("aria-expanded",open);
    el("iconNow").disabled=readonly;
    el("iconGrid").hidden=!open;
    el("iconGrid").innerHTML=[...Object.entries(ICONS),["","Something else"]].map(([value,words])=>`<button type="button" data-icon="${value}" aria-pressed="${value===iconEditing}">${icon(value||"other")}<span>${words}</span></button>`).join("");
    const p=pointEditing;
    if(!p)return;
    // The name it goes by if the name stays empty.
    const next={...p,name:"",kind:el("editKind").value,icon:iconEditing};
    if(symbolOf(next)!==symbolOf({...p,name:""})){delete next.number;numberPoint(next);}
    el("pointNames").placeholder=pointName(next);
  }
  // Most outlets are on one breaker, so the lower half only gets a field of its own when someone asks for it.
  let halvesOpen=false;
  function renderHalves(open=halvesOpen) {
    const p=pointEditing,outlet=!!p&&!draft&&kindOf({kind:el("editKind").value,name:el("pointNames").value})==="outlet";
    halvesOpen=open;
    el("editHalves").hidden=!outlet||open||home().role==="viewer";
    el("editLower").hidden=!outlet||!open;
    el("circuitWords").textContent=outlet&&open?"Circuit of the top half":"Circuit";
  }
  function editPoint(p=null,room=""){
    const readonly=home().role==="viewer";
    if(readonly&&!p)return;
    pointEditing=p;
    roomOptions(draft?.added);
    el("pointTitle").textContent=p?editLabel(p):"Add outlets & switches";
    el("savePoint").textContent=p?"Save":draft?"Add to selection":"Add outlets";
    el("nameLabel").textContent=p?"Name · optional":"Names · optional, one per line";
    el("pointNames").value=p?.name||"";
    el("pointNames").rows=p?1:4;
    el("editRoom").value=p?.room||room;
    el("editKind").value=p?.kind||"";
    iconEditing=p?iconOf(p):"";
    renderIcons(!iconEditing&&!p?.name&&!readonly);
    if(!p)el("pointNames").placeholder="Counter left\nCounter right\nOverhead switch";
    el("pointNotes").value=p?.location||"";
    el("pointError").textContent="";
    el("editLink").hidden=!!draft;
    const key=circuitFor(p?.circuitId)?.assignment;
    el("locatePoint").hidden=!key;
    el("locatePoint").textContent=key?"Show breaker "+key+" on map →":"";
    el("locatePoint").onclick=()=>{
      el("pointEditor").close();
      for(const id of ["wallDialog","planDialog","houseDialog"])el(id).close();
      setMobileView("layout");jumpTo(key);
    };
    el("editCircuit").innerHTML=el("editBottom").innerHTML='<option value="">Unassigned</option>'+state.circuits.map(c=>`<option value="${c.id}">${escapeHTML(circuitLabel(c))}</option>`).join("");
    el("editCircuit").value=p?.circuitId||"";
    el("editBottom").value=(p?.bottom||p)?.circuitId||"";
    renderHalves(!!p&&ownHalf(p));
    for(const field of el("pointForm").querySelectorAll("input,textarea,select"))field.disabled=readonly;
    el("savePoint").hidden=readonly;
    el("deletePoint").hidden=readonly||!p;
    el("pointForm").oninput=()=>el("locatePoint").hidden=true;
    el("pointEditor").showModal();
    // On a touch screen the keyboard would cover the form before anyone has read it.
    el(readonly||touch.matches?"pointEditor":room||p?"pointNames":"editRoom").focus();
  }
  function savePoint(event){
    event.preventDefault();
    if(home().role==="viewer")return;
    const room=el("editRoom").value.trim(),location=el("pointNotes").value.trim(),p=pointEditing;
    const names=el("pointNames").value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean),kind=el("editKind").value,icon=kind==="other"?iconEditing:"";
    if(!names.length)names.push("");
    const next=Number(el("editCircuit").value)||null;
    const error=message=>el("pointError").textContent=message;
    if(names.some(s=>s.length>160)||p&&names.length!==1)return error("Enter one name per line, up to 160 characters each.");
    if(!p&&state.points.length+(draft?.added.length||0)+names.length>1000)return error("A panel can have up to 1,000 outlets and switches.");
    if(draft){
      const added=makePoints(names,room,location,null,draft.added.length,kind,icon);
      draft.added.push(...added);
      for(const item of added)draft.chosen.add(item.id);
      el("pickSearch").value="";
      el("pickFilter").value="all";
      el("pointEditor").close();
      renderPicker();
      el("pickGroups").querySelector(`[data-point="${added[0].id}"]`)?.scrollIntoView({block:"nearest"});
      return;
    }
    const before=JSON.stringify(state);
    if(p){
      if(halvesOpen&&!el("editLower").hidden){linkHalf(p,"top",next);linkHalf(p,"bottom",Number(el("editBottom").value)||null);}
      else linkPoint(p,next);
      if(symbolOf(p)!==symbolOf({name:names[0],kind,icon}))delete p.number;
      p.name=names[0];p.location=location;
      if(kind)p.kind=kind;else delete p.kind;
      if(icon)p.icon=icon;else delete p.icon;
      if(kindOf(p)!=="outlet")delete p.bottom;
      if(kindOf(p)==="switch")delete p.switches;else delete p.link;
      setRoom(p,room);
      numberPoint(p);
    }else{
      const added=makePoints(names,room,location,next,0,kind,icon);
      state.points.push(...added);
      added.forEach(numberPoint);
      state.nextPointId+=names.length;
      el("roomSearch").value=el("pointSearch").value="";
    }
    el("pointEditor").close();
    finishMove(before,selectedKey,p?kindWords(p)+" updated.":"Outlets added.");
  }

  function reviewItems(panel){
    const items=[];
    for(const c of panel.circuits){
      const issues=[!c.assignment?"No breaker":!c.amps?"Missing amps":danger(c)?"Check wire":"",
        !c.gauge&&"Missing wire size",verificationOf(c).status==="needs-recheck"&&"Confirm again"];
      if(issues.some(Boolean))items.push({c,hint:issues.filter(Boolean).join(" · ")});
    }
    for(const p of panel.points){
      const c=panel.circuits.find(c=>c.id===p.circuitId);
      const hint=!c?"No circuit":ownHalf(p)&&p.bottom.circuitId===null?"No circuit for the bottom half":verificationOf(p).status==="needs-recheck"&&"Confirm again";
      if(hint)items.push({p,c,hint});
    }
    return items;
  }
  // The arrow keys go from the search field into what it found and back. Enter takes the first one.
  const listKeys = (field,results) => e => {
    const list=[el(field),...el(results).querySelectorAll("button")],index=list.indexOf(document.activeElement);
    if(e.key==="Enter"&&index===0){e.preventDefault();list[1]?.click();}
    else if(["ArrowUp","ArrowDown"].includes(e.key)){
      e.preventDefault();list[Math.max(0,Math.min(list.length-1,index+(e.key==="ArrowUp"?-1:1)))].focus();
    }
  };
  let reviewing=false;
  function renderFinder(){
    const q=el("findText").value.trim(),several=!reviewing&&home().panels.length>1,rooms=[],circuits=[],points=[],empty=[];
    const line=(...parts)=>parts.filter((part,i)=>part&&parts.indexOf(part)===i).join(" · ");
    const row=(data,sign,name,info)=>`<button ${data}>${sign}<span><strong>${escapeHTML(name)}</strong><small>${escapeHTML(info)}</small></span>→</button>`;
    for(const panel of reviewing?[state]:home().panels){
      const items=reviewing?reviewItems(panel):[...panel.circuits.map(c=>({c})),
        ...panel.points.map(p=>({p,c:panel.circuits.find(c=>c.id===p.circuitId),hint:ownHalf(p)?"Bottom half: "+circuitLabel(panel.circuits.find(c=>c.id===p.bottom.circuitId)):""}))];
      // A circuit is often named after its outlets, so it goes by its breaker here and only an outlet looks like one.
      for(const {p,c,hint} of items.sort((a,b)=>a.p||b.p?0:breakerOrder(a.c.assignment,b.c.assignment))){
        const name=p?pointName(p):c.name||"Unnamed circuit",breaker=c?.assignment?"Breaker "+c.assignment:c?"No breaker":"No circuit",hints=(hint||"").split(" · ");
        if(q&&!hasWords([name,panel.name,p?.room,p?.location,p?c?.name:"Circuit",breaker,...hints,"#"+(c?.assignment||""),p?"#"+p.id+" "+pointWords(p):""].join(" "),q))continue;
        const data=`data-panel="${panel.id}" data-cid="${c?.id||""}" data-pid="${p?.id||""}" data-color="${colorOf(c)}"`,where=several&&panel.name;
        if(p){points.push(row(data,glyph(symbolOf(p)),name,line(p.room,p.location,breaker,c?.name,...hints,where)));continue;}
        const count=panel.points.filter(p=>p.circuitId===c.id||ownHalf(p)&&p.bottom.circuitId===c.id).length,feeds=feederChildren(panel.id,c.id).map(p=>"Feeds "+(p.name||"Untitled subpanel"));
        circuits.push(row(data,breakerTag(c),name,line("Circuit",...(reviewing?hints:[!c.assignment&&breaker,...feeds,count?outletCount(count):!feeds.length&&"No outlets yet"]),where)));
      }
    }
    if(!reviewing){
      for(const name of roomNames())if(!q||hasWords("Room "+name,q)){
        const count=roomEntries(name).length;
        rooms.push(row(`data-room="${escapeHTML(name)}"`,glyph("room"),name,line("Room",count?outletCount(count):"No outlets yet")));
      }
      for(const key of assignments())if(!circuitAt(key)&&(!q||hasWords("Breaker #"+key,q)))
        empty.push(row(`data-go="${key}"`,`<span class="breaker-tag none">${key}</span>`,"Breaker "+key,line(emptyWord(key),several&&state.name)));
    }
    const part=(title,list)=>list.length?`<h3>${title} <span class="count">${list.length}</span></h3>${list.join("")}`:"";
    el("findResults").innerHTML=part("Rooms",rooms)+part("Circuits",circuits)+part("Outlets, switches and lights",points)+part("Breakers without a circuit",empty)||`<div class="empty">${reviewing&&!q?"Nothing to review.":"No results found."}</div>`;
    el("findResults").scrollTop=0;
  }
  function openFinder(review=false){
    reviewing=review;
    el("findTitle").textContent=review?"Review this panel":"Find in home";
    el("findText").value="";
    renderFinder();
    el("finder").classList.toggle("review",review);
    // The list is what matters when reviewing, so a phone's keyboard stays away.
    const typing=!(review&&touch.matches);
    if(typing)toType(el("finder"));
    el("finder").showModal();
    el(typing?"findText":"finder").focus({preventScroll:true});
  }
  // Someone who never drew a room gets the table first. After that, the page stays as it was left.
  let boardHome=null;
  function openBoard(){
    // Until the homes are here, there is only an empty one to go by.
    if(!currentUser||boardHome===home().id)return;
    boardHome=home().id;
    showRooms(drawnRooms().length>0||!home().panels.some(p=>p.points.length));
  }
  function showRooms(rooms=true){
    document.querySelector(".points-section").classList.toggle("rooms-view",rooms);
    el("roomView").setAttribute("aria-pressed",rooms);
    el("listView").setAttribute("aria-pressed",!rooms);
    renderWhere();
    if(rooms)renderBoard();
    else roomOptions();
  }
  // Room plans use whole inches from each room's own origin, so finished rooms
  // can later be positioned together on a floor without redrawing them.
  const PLAN_LIMIT = 2400;
  // Windows are kept with the doors, since both sit in a wall and move with it.
  const DOOR_KINDS = {single:"Single door",double:"Double door",sliding:"Sliding or folding",open:"No door, just an opening"};
  const copy = value => JSON.parse(JSON.stringify(value));
  const snap = (value,step=6) => Math.round(value/step)*step;
  const samePlace = (a,b) => Math.abs(a.x-b.x)<1 && Math.abs(a.y-b.y)<1;
  const wallEnds = w => [{x:w.x1,y:w.y1},{x:w.x2,y:w.y2}];
  const wallLength = w => Math.hypot(w.x2-w.x1,w.y2-w.y1);
  const nextPlanId = items => items.reduce((max,item)=>Math.max(max,item.id),0)+1;
  const feet = inches => `${Math.floor(inches/12)}′${inches%12?` ${inches%12}″`:""}`;
  function roomPlan(name) { return (home().rooms||[]).find(r=>normalizedName(r.name)===normalizedName(name)); }
  function roomEntries(name) {
    const id=normalizedName(name);
    const live=switchKeys();
    return home().panels.flatMap(panel=>panel.points.filter(p=>normalizedName(p.room)===id).map(p=>entryOf(panel,p,live)))
      .sort((a,b)=>!a.c-!b.c || a.panel.id-b.panel.id || breakerOrder(a.c?.assignment||"",b.c?.assignment||"") || a.p.id-b.p.id);
  }
  function setRoom(p,name) {
    // A position only makes sense on the plan of the room it was placed in.
    const moved=normalizedName(p.room)!==normalizedName(name);
    if(moved)takeOff(p);
    if(name)p.room=name;else delete p.room;
    if(moved&&p.number){delete p.number;numberPoint(p);}
  }
  // Where a device is on its plan: its place, how high it is, and the gang box it shares with the ones next to it.
  const PLACING = ["spot","height","box"];
  function takeOff(p) { delete p.spot;delete p.box; }
  function onWall(w,p) {
    const dx=w.x2-w.x1,dy=w.y2-w.y1,length=wallLength(w)||1;
    const at=Math.max(0,Math.min(length,((p.x-w.x1)*dx+(p.y-w.y1)*dy)/length));
    const x=w.x1+dx*at/length,y=w.y1+dy*at/length;
    return {wall:w,at,x,y,distance:Math.hypot(p.x-x,p.y-y)};
  }
  function alongWall(w,at) {
    const length=wallLength(w)||1;
    return {x:w.x1+(w.x2-w.x1)*at/length,y:w.y1+(w.y2-w.y1)*at/length};
  }
  function nearestWall(room,p,reach=Infinity,skip=[]) {
    let best=null;
    for(const w of room.walls){
      if(skip.includes(w.id))continue;
      const hit=onWall(w,p);
      if(hit.distance<=reach && (!best || hit.distance<best.distance))best=hit;
    }
    return best;
  }
  // Which way an outlet faces. Kept for a wall with the room on both sides, and for the outside of any other wall.
  const FACES = {north:{x:0,y:-1},east:{x:1,y:0},south:{x:0,y:1},west:{x:-1,y:0}};
  const flipped = n => ({x:-n.x,y:-n.y});
  const facing = n => Math.abs(n.x)>Math.abs(n.y)?n.x>0?"east":"west":n.y>0?"south":"north";
  // Where an outlet touches its wall and the way it faces, or just its place when it isn't on one.
  function anchorOf(room,spot) {
    const hit=nearestWall(room,spot,1.5);
    if(!hit)return {x:spot.x,y:spot.y};
    const {n,both}=wallSides(room,hit.wall),face=FACES[spot.face],away=!!face&&face.x*n.x+face.y*n.y<-.01;
    return {x:hit.x,y:hit.y,wall:hit.wall,n:away?flipped(n):n,both,outside:away&&!both};
  }
  // Markers stay the same size on screen, so on a wall it is their edge that stays put, not their middle.
  const wallWidth = scale => Math.max(Math.min(5,12*scale),2.6*scale);
  // Walls that meet end to end are drawn as one line, so their corners are clean at any angle.
  function wallLines(room) {
    const left=[...room.walls],lines=[];
    const next=end=>{
      const i=left.findIndex(w=>wallEnds(w).some(p=>samePlace(p,end)));
      if(i<0)return null;
      const [a,b]=wallEnds(left.splice(i,1)[0]);
      return samePlace(a,end)?b:a;
    };
    while(left.length){
      const line=wallEnds(left.shift());
      for(let p;!samePlace(line[0],line.at(-1))&&(p=next(line.at(-1)));)line.push(p);
      for(let p;!samePlace(line[0],line.at(-1))&&(p=next(line[0]));)line.unshift(p);
      lines.push(line);
    }
    return lines;
  }
  const HIGHEST = 240, MOST_IN_BOX = 6;
  // How high things are, in inches from the floor. Until someone enters it, the usual height.
  const DOOR_HIGH = 80, SILL = 36, COUNTER_HIGH = 36, CEILING = 96;
  const counterTop = c => c.top||COUNTER_HIGH;
  const ceilingOf = room => room.ceiling||CEILING;
  // A wall goes up to the ceiling, unless it is a half wall or a banister.
  const isLow = (room,wall) => wall.top<ceilingOf(room);
  const wallTop = (room,wall) => isLow(room,wall)?wall.top:ceilingOf(room);
  // An opening without a door goes all the way up, until someone enters a height.
  function spanOf(d,high=CEILING) {
    const bottom=doorKind(d)==="window"?d.bottom??SILL:0;
    return {bottom,top:Math.max(d.top||(d.open?high:DOOR_HIGH),bottom+6)};
  }
  const members = e => e.rows?e.rows.flat():[e];
  const flush = (a,b) => a.wall===b.wall&&(!a.n||a.n.x*b.n.x+a.n.y*b.n.y>0);
  // To the right for someone who faces the wall.
  const rightOf = n => n?{x:n.y,y:-n.x}:{x:1,y:0};
  // Devices that share a gang box, left to right. One without a box is on its own.
  function boxesOf(entries) {
    const boxes=new Map();
    for(const e of entries){
      const id=e.p.box?e.p.box.id:e;
      if(boxes.has(id))boxes.get(id).push(e);else boxes.set(id,[e]);
    }
    return [...boxes.values()].map(row=>row.sort((a,b)=>(a.p.box?.place||0)-(b.p.box?.place||0)));
  }
  // Until someone enters a height, the usual one for its kind, or for above a counter.
  const isSet = row => row.some(e=>e.p.height);
  function heightOf(room,row,at=anchorOf(room,row[0].p.spot)) {
    const set=row.find(e=>e.p.height),kinds=row.map(e=>kindOf(e.p));
    if(set)return set.p.height;
    const fit=high=>at.wall&&isLow(room,at.wall)?Math.max(2,Math.min(high,at.wall.top-10)):high;
    if(kinds.includes("light"))return fit(72);
    const counter=at.wall&&room.counters.find(c=>overCounter(c,{x:at.x+at.n.x*4,y:at.y+at.n.y*4}));
    if(counter)return fit(counterTop(counter)+8);
    return fit(kinds.some(kind=>kind!=="outlet")?48:16);
  }
  // The way things sit on their walls: on their own, side by side in a box, or one above the other. Rows go from the highest to the lowest.
  function gather(room,entries,place=at=>at) {
    const stacks=[];
    for(const row of boxesOf(entries.filter(e=>e.p.spot))){
      const at=anchorOf(room,row[0].p.spot),box={row,at,height:heightOf(room,row,at)};
      const on=at.wall&&stacks.find(s=>s.every(o=>flush(o.at,at)&&Math.hypot(o.at.x-at.x,o.at.y-at.y)<=6&&Math.abs(o.height-box.height)>=8));
      if(on)on.push(box);else stacks.push([box]);
    }
    return stacks.map(s=>{
      s.sort((a,b)=>b.height-a.height);
      return {...s[0].row[0],at:place(s[0].at),...(s.length>1||s[0].row.length>1?{rows:s.map(o=>o.row)}:{})};
    });
  }
  // Cells in pixels around the middle of the shape. A box lies along its wall, so on a side wall it runs down.
  // One above the other is shown as seen from the front, with a pointer to its place on the wall.
  function shapeOf({rows,dot,front},n,small) {
    const wide=!!n&&Math.abs(n.x)>Math.abs(n.y),right=rightOf(n),keyOf=tagOf,cells=[];
    // Upright, the two halves of an outlet have their numbers above each other.
    const upright=rows.length<2&&!small&&!wide,longest=Math.max(...rows.flat().map(e=>upright&&e.half?Math.max(...halvesOf(e).map(half=>half.key.length))+1:keyOf(e).length)),any=rows.flat().some(e=>e.half||keyOf(e));
    if(rows.length>1){
      const h=small?18:21,fit=row=>row.length>1||small?Math.max(small&&!any?18:22,...row.map(e=>keyOf(e).length*7+8)):Math.max(any?44:28,30+keyOf(row[0]).length*7);
      const w=Math.max(...rows.map(row=>row.length*fit(row))),high=rows.length*h,tip=small?7:10.5;
      rows.forEach((row,i)=>row.forEach((e,k)=>cells.push({e,x:-w/2+k*w/row.length,y:-high/2+i*h,w:w/row.length,h,look:row.length>1||small?"text":"wide",
        ends:{left:!k,right:k===row.length-1,top:!i,bottom:i===rows.length-1}})));
      return dot?{w:dot==="lit"?21:18,h:dot==="lit"?21:18,cells,tip:0}:{w,h:high,cells,tip:n?tip:0};
    }
    const row=(wide?right.y:right.x)<0?[...rows[0]].reverse():rows[0],count=row.length;
    if(front){
      // Seen from the front, a box has the shape of a real one: one wide is narrow, and two are about as wide as they are high.
      const h=42,w=count>1?Math.max(22,longest*6.4+3.6):Math.max(27,longest*7+6);
      row.forEach((e,i)=>cells.push({e,x:(i-count/2)*w,y:-h/2,w,h,look:"tall",ends:{left:!i,right:i===count-1,top:true,bottom:true}}));
      return {w:w*count,h,cells,tip:0};
    }
    const w=small?Math.max(19,longest*7+(wide?9:6)):wide?any?Math.max(46,31+longest*7):30:Math.max(27,longest*7+7),h=wide?small?17:25:small?any?21:18:any?41:28;
    row.forEach((e,i)=>cells.push({e,x:wide?-w/2:(i-count/2)*w,y:wide?(i-count/2)*h:-h/2,w,h,look:small?"text":wide?"wide":"tall",
      ends:{left:wide||!i,right:wide||i===count-1,top:!wide||!i,bottom:!wide||i===count-1}}));
    const long=5+6*count,thick=dot==="lit"?15:11;
    return dot?{w:wide?thick:long,h:wide?long:thick,cells,tip:0}:{w:wide?w:w*count,h:wide?h*count:h,cells,tip:0};
  }
  // The breaker of a device in short. An outlet with two different halves has two.
  const tagOf = e => e.half?halvesOf(e).map(half=>half.key||"–").join("·"):e.c?.assignment||"";
  const halvesOf = e => [["top",e],["bottom",e.half]].map(([name,{c,by}])=>({name,key:c?.assignment||"",by}));
  const hasBreaker = e => !!(e.c?.assignment||e.half?.c?.assignment);
  function markOf(e,at,scale,small=false,tag=1) {
    if(e.rows){
      const size=e.dot?scale:scale*tag,shape=shapeOf(e,at.n,small),{w,h,tip}=shape;
      const off=at.n?(Math.abs(at.n.x)*w/2+Math.abs(at.n.y)*h/2+tip)*size+wallWidth(scale)/2:0;
      return {...shape,x:at.x+(at.n?.x||0)*off,y:at.y+(at.n?.y||0)*off,size,off,n:at.n};
    }
    const key=tagOf(e),size=e.dot?scale:scale*tag,round=e.dot==="lit"?15:11,lamp=!e.dot&&kindOf(e.p)==="light";
    // The plate grows a second row for the breaker once that is known.
    let w=e.dot?round:small?key?Math.max(22,key.length*7.5+9):18:Math.max(28,key.length*7+10),h=e.dot?round:small?key?21:18:key?41:28,more={};
    if(lamp){
      // A light is the light itself, so it is round, with its breaker below it. Against a wall at the bottom, the number is above.
      const r=small?7.5:11,line=key?small?11:12:0,way=at.n?.y<-.5?-1:1;
      w=Math.max(r*2+2,key.length*6.8+2);h=r*2+2+line;
      more={lamp:{r,y:-way*line/2,text:way*(r+1)}};
    }else if(e.half&&!e.dot&&!small){w=Math.max(30,Math.max(...halvesOf(e).map(half=>half.key.length))*7+16);h=41;}
    const off=at.n?(Math.abs(at.n.x)*w/2+Math.abs(at.n.y)*h/2)*size+wallWidth(scale)/2:0;
    return {x:at.x+(at.n?.x||0)*off,y:at.y+(at.n?.y||0)*off,w,h,size,off,...more};
  }
  // Plates that would cover each other shrink to dots. Once many have to, the few left over would look odd, so all do.
  // The further away, the fewer it takes. Up close it takes most of them, because the numbers matter there. What is lit up is judged on its own and goes first.
  function withDots(entries,scale,{small=false,tag=1}={},pick=null) {
    const lit=e=>members(e).some(o=>o.key===pick?.id||pick?.mates?.includes(o.key)),most=scale>1.2?.15:small||scale>.9?.4:.75;
    const all=entries.map(e=>({e:{...e,dot:""},lit:lit(e),kept:members(e).some(o=>o.key===pick?.id)})),place=o=>{o.mark=markOf(o.e,o.e.at,scale,small,tag);};
    const shrink=o=>{o.e.dot=o.lit?"lit":"plain";place(o);};
    const cover=({mark:a},{mark:b})=>Math.min((a.w*a.size+b.w*b.size)/2-Math.abs(a.x-b.x),(a.h*a.size+b.h*b.size)/2-Math.abs(a.y-b.y))>2*scale;
    all.forEach(place);
    const settled=[];
    for(const group of [all.filter(o=>o.lit),all.filter(o=>!o.lit)]){
      const full=o=>!o.e.dot&&!o.kept;
      const tight=group.filter(o=>full(o)&&(settled.some(s=>cover(o,s))||group.some(s=>s!==o&&cover(o,s))));
      tight.forEach(shrink);
      // A plate can also be in the way of a new dot.
      for(let next=tight;next.length;){
        next=group.filter(o=>full(o)&&next.some(s=>cover(o,s)));
        next.forEach(shrink);
      }
      if(group.filter(o=>o.e.dot).length>group.length*most)group.filter(full).forEach(shrink);
      settled.push(...group);
    }
    return all.map(o=>o.e);
  }
  // How far outside a marker a tap is, in inches. Fingers get a little extra room around it.
  const missedBy = (mark,p) => Math.max(0,Math.abs(p.x-mark.x)-mark.w/2*mark.size,Math.abs(p.y-mark.y)-mark.h/2*mark.size);
  // Which one of several in a shape is nearest, and how far from it. Shrunk to a dot, its cells are squeezed in with it.
  function cellAt(e,mark,p) {
    if(!e.rows)return {e,missed:missedBy(mark,p),...(e.half&&!e.dot?{half:(mark.h>40?p.y<mark.y:p.x<mark.x)?"top":"bottom"}:{})};
    const all=boundsOf(mark.cells.flatMap(boxCorners)),k={x:mark.w/all.w*mark.size,y:mark.h/all.h*mark.size};
    const near=mark.cells.map(c=>{
      const dx=Math.abs(p.x-mark.x-(c.x+c.w/2)*k.x),dy=Math.abs(p.y-mark.y-(c.y+c.h/2)*k.y);
      const half=c.e.half&&!e.dot&&(c.look==="tall"?p.y<mark.y+(c.y+c.h/2)*k.y:p.x<mark.x+(c.x+c.w/2)*k.x);
      return {e:c.e,missed:Math.max(0,dx-c.w/2*k.x,dy-c.h/2*k.y),d:Math.hypot(dx,dy),...(c.e.half&&!e.dot?{half:half?"top":"bottom"}:{})};
    });
    return near.sort((a,b)=>a.missed-b.missed||a.d-b.d)[0];
  }
  // Until someone chooses, a wide door is drawn as a pair.
  const doorKind = d => d.open?"open":d.kind||(d.width>=48?"double":"single");
  const swings = d => ["single","double"].includes(doorKind(d));
  function doorEnds(room,d) {
    const w=room.walls.find(w=>w.id===d.wall);
    return [-1,1].map(side=>alongWall(w,d.at+side*d.width/2));
  }
  function fitDoor(w,d) {
    const half=Math.min(d.width,wallLength(w))/2;
    return Math.round(Math.max(half,Math.min(wallLength(w)-half,d.at)));
  }
  // The walls each side of a counter sits against, and outlets that belong to it.
  function counterSides(room,c) {
    const against=(edge,low,high,axis)=>{
      const [near,far]=axis==="x"?["y1","y2"]:["x1","x2"];
      return room.walls.find(w=>w[axis+"1"]===w[axis+"2"]&&Math.abs(w[axis+"1"]-edge)<=1&&Math.min(w[near],w[far])<high&&Math.max(w[near],w[far])>low)?.id;
    };
    return {x:[against(c.x,c.y,c.y+c.h,"x"),against(c.x+c.w,c.y,c.y+c.h,"x")],y:[against(c.y,c.x,c.x+c.w,"y"),against(c.y+c.h,c.x,c.x+c.w,"y")]};
  }
  function onCounter(room,points,c) {
    return points.filter(p=>p.spot&&p.spot.x>=c.x&&p.spot.x<=c.x+c.w&&p.spot.y>=c.y&&p.spot.y<=c.y+c.h&&!nearestWall(room,p.spot,1.5));
  }
  // Doors, outlets and counters keep their place against a wall while the wall moves or stretches.
  function reshape(room,points,change) {
    const before=copy([room.walls,room.doors]);
    const counters=room.counters.map(c=>({c,sides:counterSides(room,c),carried:onCounter(room,points,c)}));
    const doors=room.doors.map(d=>[d,alongWall(room.walls.find(w=>w.id===d.wall),d.at)]);
    const held=points.filter(p=>p.spot).map(p=>[p,nearestWall(room,p.spot,1.5)?.wall.id]).filter(([,id])=>id);
    change();
    if(room.walls.some(w=>wallLength(w)<6 || [w.x1,w.y1,w.x2,w.y2].some(v=>Math.abs(v)>PLAN_LIMIT))){
      [room.walls,room.doors]=before;
      return false;
    }
    for(const [d,place] of doors){
      const w=room.walls.find(w=>w.id===d.wall);
      if(w){d.width=Math.min(d.width,Math.floor(wallLength(w)));d.at=fitDoor(w,{...d,at:onWall(w,place).at});}
    }
    room.doors=room.doors.filter(d=>room.walls.some(w=>w.id===d.wall));
    for(const [p,id] of held){
      const w=room.walls.find(w=>w.id===id);
      if(w){const {x,y}=onWall(w,p.spot);p.spot={...p.spot,x:Math.round(x),y:Math.round(y)};}
    }
    for(const {c,sides,carried} of counters)for(const [axis,size] of [["x","w"],["y","h"]]){
      const [low,high]=sides[axis].map(id=>room.walls.find(w=>w.id===id)?.[axis+"1"]),from=c[axis];
      // A counter that runs wall to wall stretches; otherwise it slides along with its wall.
      if(low!==undefined&&high!==undefined&&high-low>=6){c[axis]=low;c[size]=high-low;}
      else if(low!==undefined)c[axis]=low;
      else if(high!==undefined)c[axis]=high-c[size];
      for(const p of carried)p.spot={...p.spot,[axis]:p.spot[axis]+c[axis]-from};
    }
    return true;
  }
  function shiftCorners(room,corners,dx,dy) {
    for(const w of room.walls){
      const [a,b]=wallEnds(w).map(end=>corners.some(c=>samePlace(c,end)));
      if(a){w.x1+=dx;w.y1+=dy;}
      if(b){w.x2+=dx;w.y2+=dy;}
    }
  }
  // Every wall end that touches this wall, including ones that meet it partway along.
  function touching(room,wall) {
    return room.walls.filter(w=>w!==wall).flatMap(wallEnds).filter(end=>onWall(wall,end).distance<1);
  }
  // A straight wall in parts moves as one, so it stays straight.
  function moveWall(room,wall,dx,dy) {
    const {run}=wallRun(room,wall),ends=run.flatMap(wallEnds),joined=run.flatMap(w=>touching(room,w));
    if(joined.length || ends.some(end=>nearestWall(room,end,1,run.map(w=>w.id)))){
      if(wall.y1===wall.y2)dx=0;else if(wall.x1===wall.x2)dy=0;
    }
    shiftCorners(room,[...ends,...joined],dx,dy);
  }
  function moveCorner(room,wall,end,to) {
    const from=wallEnds(wall)[end],dx=to.x-from.x,dy=to.y-from.y;
    const joined=room.walls.filter(w=>wallEnds(w).some(p=>samePlace(p,from)));
    const flat=joined.find(w=>w.y1===w.y2),upright=joined.find(w=>w.x1===w.x2),other=joined.find(w=>w!==wall);
    // Where two parts of a straight wall meet, it slides along the wall, unless it is pulled well away from it.
    if(joined.length===2 && wallRun(room,wall).run.includes(other)){
      const far=wallEnds(wall)[1-end],length=wallLength(wall),u={x:(from.x-far.x)/length,y:(from.y-far.y)/length};
      if(Math.abs(dx*u.y-dy*u.x)<12){
        const by=Math.max(6-length,Math.min(wallLength(other)-6,dx*u.x+dy*u.y));
        shiftCorners(room,[from],Math.round(u.x*by),Math.round(u.y*by));
        return;
      }
    }
    if(joined.length===2 && flat && upright){moveWall(room,upright,dx,0);moveWall(room,flat,0,dy);}
    else shiftCorners(room,[from],dx,dy);
  }
  // On a house plan, a whole wall that is matched with another is the same as both of its ends being matched.
  function matchEnds(plan,ids) {
    for(const floor of houseFloors()){
      floor.joins=floor.joins.flatMap(j=>{
        if(j.kind!=="wall"||!(j.a===plan.id&&ids.includes(j.aw)||j.b===plan.id&&ids.includes(j.bw)))return [j];
        const back=opposed(...joinEnds(floor,j))?1:0;
        return [{...j,kind:"corner",ae:0,be:back},{...j,id:0,kind:"corner",ae:1,be:1-back}];
      });
      for(const j of floor.joins)if(!j.id)j.id=nextPlanId(floor.joins);
    }
  }
  function matchWhole() {
    for(const floor of houseFloors())for(const j of floor.joins){
      const other=j.kind==="corner"&&floor.joins.find(o=>o!==j&&o.kind==="corner"&&["a","aw","b","bw"].every(key=>o[key]===j[key])&&o.ae!==j.ae&&o.be!==j.be);
      if(other){floor.joins=floor.joins.filter(o=>o!==other);Object.assign(j,{kind:"wall",ae:0,be:0});}
    }
  }
  const matchesOn = (plan,id) => houseFloors().flatMap(f=>f.joins).flatMap(j=>[["a","aw","ae"],["b","bw","be"]].filter(([room,wall])=>j[room]===plan.id&&j[wall]===id).map(([,wall,end])=>({j,wall,end})));
  // Cuts a wall in two, so each part can have its own height. What is on it stays where it is.
  function cutWall(plan,wall,at) {
    const place=alongWall(wall,at),added={id:nextPlanId(plan.walls),x1:Math.round(place.x),y1:Math.round(place.y),x2:wall.x2,y2:wall.y2,...(wall.top?{top:wall.top}:{})};
    matchEnds(plan,[wall.id]);
    for(const {j,wall:key,end} of matchesOn(plan,wall.id))if(j.kind==="corner"&&j[end])j[key]=added.id;
    Object.assign(wall,{x2:added.x1,y2:added.y1});
    plan.walls.splice(plan.walls.indexOf(wall)+1,0,added);
    for(const d of plan.doors)if(d.wall===wall.id&&d.at>at){d.wall=added.id;d.at=fitDoor(added,{...d,at:d.at-wallLength(wall)});}
    return added;
  }
  // The opposite: the first wall goes on where the other one was.
  function mergeWalls(plan,wall,gone) {
    const end=wallEnds(wall).findIndex(p=>wallEnds(gone).some(q=>samePlace(p,q))),seam=wallEnds(gone).findIndex(q=>samePlace(q,wallEnds(wall)[end])),to=wallEnds(gone)[1-seam];
    const doors=plan.doors.filter(d=>d.wall===wall.id||d.wall===gone.id).map(d=>[d,alongWall(d.wall===wall.id?wall:gone,d.at)]);
    matchEnds(plan,[wall.id,gone.id]);
    const drop=new Set([...matchesOn(plan,wall.id).filter(m=>m.j.kind==="corner"&&m.j[m.end]===end),...matchesOn(plan,gone.id).filter(m=>m.j.kind==="corner"&&m.j[m.end]===seam)].map(m=>m.j));
    for(const {j,wall:key,end:side} of matchesOn(plan,gone.id))Object.assign(j,{[key]:wall.id},j.kind==="corner"?{[side]:end}:{});
    for(const floor of houseFloors())floor.joins=floor.joins.filter(j=>!drop.has(j));
    Object.assign(wall,end?{x2:to.x,y2:to.y}:{x1:to.x,y1:to.y});
    plan.walls=plan.walls.filter(w=>w!==gone);
    for(const [d,place] of doors){d.wall=wall.id;d.at=fitDoor(wall,{...d,at:onWall(wall,place).at});}
    matchWhole();
  }
  function setWallLength(room,wall,length) {
    const old=wallLength(wall),end=wallEnds(wall)[1];
    const dx=Math.round((wall.x2-wall.x1)/old*(length-old)),dy=Math.round((wall.y2-wall.y1)/old*(length-old));
    const corners=[end];
    for(const w of room.walls){
      if(w===wall || !wallEnds(w).some(p=>samePlace(p,end)))continue;
      const parallel=(wall.x2-wall.x1)*(w.y2-w.y1)-(wall.y2-wall.y1)*(w.x2-w.x1)===0;
      if(!parallel)corners.push(...wallEnds(w),...touching(room,w).filter(p=>!samePlace(p,wallEnds(wall)[0])));
    }
    shiftCorners(room,corners,dx,dy);
  }
  function snapCorner(room,p,reach,from=null,skip=[]) {
    const corners=room.walls.filter(w=>!skip.includes(w.id)).flatMap(wallEnds);
    const near=corners.filter(c=>!from||!samePlace(c,from)).map(c=>({...c,d:Math.hypot(c.x-p.x,c.y-p.y)})).sort((a,b)=>a.d-b.d)[0];
    if(near && near.d<=reach)return {x:near.x,y:near.y};
    const q={x:snap(p.x),y:snap(p.y)};
    if(from){
      const dx=Math.abs(p.x-from.x),dy=Math.abs(p.y-from.y);
      if(dy<dx*.2)q.y=from.y;else if(dx<dy*.2)q.x=from.x;
    }
    const hit=nearestWall(room,q,reach*.7,skip);
    if(hit && (!from || Math.hypot(hit.x-from.x,hit.y-from.y)>reach))return {x:Math.round(hit.x),y:Math.round(hit.y)};
    return q;
  }
  // Past an outer wall by more than the slack, it goes on the outside.
  function snapSpot(room,p,reach,hit=nearestWall(room,p,reach),slack=0) {
    if(!hit)return {x:snap(p.x),y:snap(p.y)};
    const place=alongWall(hit.wall,Math.min(wallLength(hit.wall),snap(hit.at,3))),{n,both}=wallSides(room,hit.wall);
    const behind=(p.x-hit.x)*n.x+(p.y-hit.y)*n.y<(both?0:-slack);
    return {x:Math.round(place.x),y:Math.round(place.y),...(both||behind?{face:facing(behind?flipped(n):n)}:{})};
  }
  // The same place on the other side of its wall.
  function crossWall(room,spot) {
    const {wall,n,both,outside}=anchorOf(room,spot);
    return {x:spot.x,y:spot.y,...(wall&&(both||!outside)?{face:facing(flipped(n))}:{})};
  }
  // A marker that looks like it touches a wall is on it: this is half its height and a little more.
  const spotReach = scale => Math.max(6,26*scale);
  // Move an outlet with the finger that holds it. It slides along its wall until it is clearly pulled away.
  function dragSpot(room,mark,anchor,by,scale) {
    const at={x:mark.x+by.x,y:mark.y+by.y};
    if(anchor.wall){
      const wall=room.walls.find(w=>w.id===anchor.wall.id),hit=onWall(wall,{x:anchor.x+by.x,y:anchor.y+by.y});
      if(hit.distance<=8*scale)return snapSpot(room,{x:hit.x+anchor.n.x,y:hit.y+anchor.n.y},0,hit);
    }
    // A wide box touches a wall with its edge sooner.
    return snapSpot(room,at,Math.max(spotReach(scale),(Math.max(mark.w,mark.h)/2+6)*scale),undefined,6*scale);
  }
  // Everything in the same box as this one, or just this one.
  function boxmates(e) {
    const {box,spot}=e.p;
    return box&&spot?boxesOf(roomEntries(e.p.room).filter(o=>o.p.spot&&o.p.box?.id===box.id))[0]:[e];
  }
  // A light is a light itself, so it never goes in a box with switches.
  const canShare = (a,b) => a.length+b.length<=MOST_IN_BOX&&![...a,...b].some(e=>kindOf(e.p)==="light");
  function setHeight(row,height) { for(const {p} of row)if(height)p.height=height;else delete p.height; }
  // Put these in another one's box, at its place and its height.
  function share(row,others,index) {
    const id=others.find(e=>e.p.box)?.p.box.id||1+Math.floor(Math.random()*2**40),{spot}=others[0].p,height=[...others,...row].find(e=>e.p.height)?.p.height,all=[...others];
    all.splice(index,0,...row);
    all.forEach(({p},place)=>{p.spot={...spot};p.box={id,place};});
    setHeight(all,height);
  }
  // Out of its box and onto the wall beside it, by at least this many inches.
  function takeOut(room,e,gap) {
    const row=boxmates(e),i=row.indexOf(row.find(o=>o.key===e.key)),at=anchorOf(room,e.p.spot),right=rightOf(at.n),by=Math.max(8,Math.min(30,gap*(.5+row.length/2)));
    if(row.length<2)return;
    const place=way=>({x:Math.round(at.x+right.x*by*way),y:Math.round(at.y+right.y*by*way)}),fits=p=>!at.wall||onWall(at.wall,p).distance<1;
    const spots=[i<row.length/2?-1:1,i<row.length/2?1:-1].map(place),spot=spots.find(fits)||{x:Math.round(onWall(at.wall,spots[0]).x),y:Math.round(onWall(at.wall,spots[0]).y)};
    e.p.spot={...e.p.spot,...spot};
    delete e.p.box;
    const left=row.filter(o=>o.key!==e.key);
    left.forEach((o,place)=>{if(left.length>1)o.p.box={...o.p.box,place};else delete o.p.box;});
  }
  // The others on the same side of the same wall, how far along they are from this one, and whether they are level with it.
  function besides(room,row,entries,from=null) {
    const at=anchorOf(room,row[0].p.spot),right=rightOf(at.n),height=heightOf(room,row,at),keys=row.map(e=>e.key);
    return boxesOf(entries.filter(e=>e.p.spot&&!keys.includes(e.key))).flatMap(others=>{
      const there=anchorOf(room,others[0].p.spot),{x,y}=from||at,dx=x-there.x,dy=y-there.y;
      if(at.wall?!flush(at,there):there.wall)return [];
      const along=dx*right.x+dy*right.y,high=heightOf(room,others,there);
      return [{row:others,along,far:at.wall?Math.abs(along):Math.hypot(dx,dy),height:high,below:height<high,level:!at.wall||Math.abs(high-height)<8,wall:at.wall}];
    });
  }
  // Let go on top of another one, it joins that: in its box at the same height, otherwise right above or below it.
  // The finger's own place tells which side it comes from, because places on a wall go in steps.
  function joinNear(room,row,entries,scale,finger=anchorOf(room,row[0].p.spot)) {
    const found=besides(room,row,entries,finger).flatMap(o=>{
      const reach=o.level?Math.min(12,Math.max(3.1,(o.row.length*13.5-3.5)*scale)):Math.max(6,Math.min(9,10*scale));
      return o.far<=reach&&(!o.level||canShare(row,o.row))?[{...o,reach}]:[];
    }).sort((a,b)=>b.level-a.level||a.far-b.far)[0];
    if(!found)return "";
    if(found.level)share(row,found.row,Math.max(0,Math.min(found.row.length,Math.round((found.along/found.reach+1)/2*found.row.length))));
    else for(const {p} of row)p.spot={...found.row[0].p.spot};
    return found.level?"Let go to share a box":`Let go to put it ${found.below?"below":"above"}`;
  }
  // One next to it that could be in the same box. Unless both heights are known, a different one doesn't rule that out.
  // Next to it means close to touching on the screen, where a pixel is this many inches.
  function neighborOf(room,row,entries,pixel=0) {
    if(!row[0].p.spot)return null;
    const near=besides(room,row,entries).filter(o=>o.far<=Math.max(12,Math.min(36,((row.length+o.row.length)*13.5+24)*pixel))&&canShare(row,o.row)&&(o.level||!isSet(row)||!isSet(o.row))).sort((a,b)=>a.far-b.far||b.level-a.level)[0];
    return near?{...near,before:near.along<0}:null;
  }
  function dragHint() {
    const {drag,box:{x,y,w,h,scale}}=planView;
    if(!drag?.hint)return "";
    const room=roomPlan(planView.name),unit=gather(room,roomEntries(planView.name)).find(e=>members(e).some(o=>o.key===drag.id)),mark=markOf(unit,unit.at,scale),wide=drag.hint.length*6.4+22;
    // Above the finger, or below it at the top edge.
    const up=mark.y-(mark.h/2+30)*scale,at={x:Math.max(x+(wide/2+6)*scale,Math.min(x+w-(wide/2+6)*scale,mark.x)),y:up<y+18*scale?mark.y+(mark.h/2+44)*scale:up};
    return hintMarkup(at.x,at.y,drag.hint,scale);
  }
  const hintMarkup = (x,y,text,scale=1) => `<g class="plan-hint" transform="translate(${+x.toFixed(1)} ${+y.toFixed(1)}) scale(${+scale.toFixed(4)})"><rect x="${-text.length*3.2-11}" y="-13" width="${text.length*6.4+22}" height="26" rx="9"/><text>${escapeHTML(text)}</text></g>`;
  function snapBox(room,box,reach) {
    const {w,h}=box;
    let x=snap(box.x),y=snap(box.y),nearX=reach,nearY=reach;
    for(const wall of room.walls){
      if(wall.x1===wall.x2)for(const edge of [wall.x1,wall.x1-w])if(Math.abs(edge-box.x)<nearX){nearX=Math.abs(edge-box.x);x=edge;}
      if(wall.y1===wall.y2)for(const edge of [wall.y1,wall.y1-h])if(Math.abs(edge-box.y)<nearY){nearY=Math.abs(edge-box.y);y=edge;}
    }
    return {x,y};
  }
  function wallsFrom(corners) {
    return corners.map((p,i)=>{const q=corners[(i+1)%corners.length];return {id:i+1,x1:p[0],y1:p[1],x2:q[0],y2:q[1]};});
  }
  function shapeWalls(shape,w,h) {
    if(shape==="blank")return [];
    if(shape==="ell"){const a=snap(w*.55),b=snap(h*.55);return wallsFrom([[0,0],[a,0],[a,h-b],[w,h-b],[w,h],[0,h]]);}
    return wallsFrom([[0,0],[w,0],[w,h],[0,h]]);
  }
  function floorOutline(room) {
    const left=[...room.walls],path=left.length>2?wallEnds(left.shift()):[];
    while(left.length && path.length){
      const i=left.findIndex(w=>wallEnds(w).some(end=>samePlace(end,path.at(-1))));
      if(i<0)return [];
      const [a,b]=wallEnds(left.splice(i,1)[0]);
      path.push(samePlace(a,path.at(-1))?b:a);
      if(samePlace(path.at(-1),path[0]))return path;
    }
    return [];
  }
  function doorLeaves(room,d) {
    const w=room.walls.find(w=>w.id===d.wall),c=alongWall(w,d.at),length=wallLength(w)||1;
    const u={x:(w.x2-w.x1)/length,y:(w.y2-w.y1)/length},side=d.flip&2?-1:1,half=d.width/2;
    const leaf=(end,size)=>{
      const hinge={x:c.x+u.x*half*end,y:c.y+u.y*half*end};
      const latch={x:hinge.x-u.x*size*end,y:hinge.y-u.y*size*end};
      const tip={x:hinge.x-u.y*size*side,y:hinge.y+u.x*size*side};
      const sweep=(tip.x-hinge.x)*(latch.y-hinge.y)-(tip.y-hinge.y)*(latch.x-hinge.x)>0?1:0;
      return {hinge,latch,tip,sweep,size};
    };
    return doorKind(d)==="double"?[leaf(-1,half),leaf(1,half)]:[leaf(d.flip&1?1:-1,d.width)];
  }
  function planBox(room,points,width,height,margin) {
    const places=[...room.walls.flatMap(wallEnds),...room.counters.flatMap(c=>[{x:c.x,y:c.y},{x:c.x+c.w,y:c.y+c.h}]),
      ...room.doors.filter(swings).flatMap(d=>doorLeaves(room,d).map(l=>l.tip)),...points.filter(p=>p.spot).map(p=>p.spot)];
    return boxAround(places,width,height,margin);
  }
  function boxAround(places,width,height,margin) {
    if(places.length<2)places.push({x:0,y:0},{x:192,y:168});
    const xs=places.map(p=>p.x),ys=places.map(p=>p.y);
    const x=Math.min(...xs),y=Math.min(...ys),w=Math.max(...xs)-x,h=Math.max(...ys)-y;
    const scale=Math.max(w/Math.max(40,width-margin*2),h/Math.max(40,height-margin*2),.12);
    return {x:x+w/2-width*scale/2,y:y+h/2-height*scale/2,w:width*scale,h:height*scale,scale};
  }
  const planLabel = (x,y,text,name,scale,turn=0) => `<text class="${name}" transform="translate(${+x.toFixed(1)} ${+y.toFixed(1)}) scale(${+scale.toFixed(4)})${turn?` rotate(${turn})`:""}">${escapeHTML(text)}</text>`;
  const markMarkup = ({x,y,w,h,size,lamp},e,classes,small,name) => {
    const type=kindOf(e.p),key=tagOf(e),n=v=>+v.toFixed(1),loose=hasBreaker(e)?"":" loose",at=`transform="translate(${n(x)} ${n(y)}) scale(${+size.toFixed(4)})"`;
    if(e.dot)return `<g class="plan-spot dot ${type}${loose}${classes}" ${at}><circle class="plate" r="${w/2-.8}"/></g>`;
    const label=name?`<text class="plan-name" y="${h/2+12}">${escapeHTML(name)}</text>`:"";
    if(lamp){
      const {r}=lamp,wide=n(r*1.86);
      return `<g class="plan-spot lamp ${type}${loose}${classes}" ${at}><g class="body">${classes.includes("picked")?`<circle class="ring" cy="${lamp.y}" r="${r+6.5}"/>`:""}<circle class="plate" cy="${lamp.y}" r="${r}"/><circle class="halo" cy="${lamp.y}" r="${r+2.4}"/>${plateSymbol("light",-wide/2,lamp.y-wide/2,wide)}${key?`<text class="under" y="${lamp.y+lamp.text+(lamp.text>0?6:-6)}">${escapeHTML(key)}</text>`:""}</g>${label}</g>`;
    }
    const split=e.half&&!small;
    return `<g class="plan-spot ${type}${loose}${small?" small":""}${split?" split":""}${classes}" ${at}><g class="body">${classes.includes("picked")?plate(w+7,h+7,type,"ring"):""}${plate(w,h,type)}${split?sockets(e,-w/2+3.2,-h/2+3.2,w-6.4,h-6.4,classes):
      (small&&key?"":plateSymbol(symbolOf(e.p),small?-w/2:-14,-h/2-(key?1:0),small?18:28))+(key?`<text y="${small?0:9.5}">${escapeHTML(key)}</text>`:"")}${bySwitch(e,w/2-(small?2.5:1.5),-h/2+(small?2.5:1.5),small)}</g>${label}</g>`;
  };
  // An outlet whose halves differ is two sockets, each with its own breaker. The one that is switched is blue.
  const sockets = (e,x,y,w,h,classes) => halvesOf(e).map(({name,key,by},i)=>{
    const high=(h-2.4)/2,top=y+i*(high+2.4),lit=/picked|mate/.test(classes)&&!classes.includes(name==="top"?"half-bottom":"half-top");
    return `<g class="socket${by?.length?" switched":""}${lit?" lit":""}${e.away===name?" away":""}"><rect x="${+x.toFixed(1)}" y="${+top.toFixed(1)}" width="${+w.toFixed(1)}" height="${+high.toFixed(1)}" rx="6"/><text x="${+(x+w/2).toFixed(1)}" y="${+(top+high/2+.5).toFixed(1)}">${escapeHTML(key||"–")}</text></g>`;
  }).join("");
  // All of an outlet being switched is a surprise to whoever plugs something in, so it has a small switch in its corner.
  const bySwitch = (e,x,y,tiny) => !e.by?.length||e.half||kindOf(e.p)!=="outlet"?"":`<g class="by-switch" transform="translate(${+x.toFixed(1)} ${+y.toFixed(1)})"><circle r="${tiny?3.6:7.2}"/>${tiny?"":plateSymbol("switch",-7,-7,14)}</g>`;
  // The light a lamp gives. The gradient is in the page, once for every map.
  function glowOf(e,mark,lit,small) {
    if(e.rows||kindOf(e.p)!=="light"||!hasBreaker(e))return "";
    const r=e.dot?lit?24:15:small?lit?27:19:lit?38:27,n=v=>+v.toFixed(1);
    return `<circle class="glow${lit?" lit":""}" cx="${n(mark.x)}" cy="${n(mark.y+(mark.lamp?.y||0)*mark.size)}" r="${n(r*mark.size)}" fill="url(#lampGlow)"/>`;
  }
  // The shortest way to join a few places, a little curved, so that a whole setup is one line.
  function joinUp(places) {
    const [first,...left]=places,joined=[first],v=n=>+n.toFixed(1);
    let path="";
    while(left.length){
      let best=null;
      for(const a of joined)for(const b of left){const d=Math.hypot(a.x-b.x,a.y-b.y);if(!best||d<best.d)best={a,b,d};}
      const {a,b}=best;
      path+=`M${v(a.x)} ${v(a.y)}Q${v((a.x+b.x)/2-(b.y-a.y)*.13)} ${v((a.y+b.y)/2+(b.x-a.x)*.13)} ${v(b.x)} ${v(b.y)}`;
      joined.push(b);left.splice(left.indexOf(b),1);
    }
    return path;
  }
  // Lines from switches to what they control, under the marks of both.
  function wiresMarkup(units,scale,wires) {
    if(!wires?.length)return "";
    const at=new Map(),n=v=>+v.toFixed(2);
    for(const {e,mark} of units)for(const o of members(e)){
      const cell=!e.dot&&mark.cells?.find(c=>c.e===o),middle=cell?{x:mark.x+(cell.x+cell.w/2)*mark.size,y:mark.y+(cell.y+cell.h/2)*mark.size}:{x:mark.x,y:mark.y+(mark.lamp?.y||0)*mark.size};
      const tall=o.half&&!e.dot&&(cell?cell.look==="tall":mark.h>40),by=tall?(cell||mark).h/4*mark.size:0;
      at.set(o.key,middle);
      at.set(o.key+"top",{x:middle.x,y:middle.y-by});at.set(o.key+"bottom",{x:middle.x,y:middle.y+by});
    }
    return [...wires].sort((a,b)=>!!a.on-!!b.on).map(({switches,loads,on,dim})=>{
      const places=[...switches,...loads.map(l=>l.key+l.half)].map(key=>at.get(key)).filter(Boolean),d=places.length>1&&joinUp(places);
      if(!d)return "";
      return on?`<path class="plan-wire edge" stroke-width="${n(6*scale)}" d="${d}"/><path class="plan-wire on" stroke-width="${n(2.6*scale)}" stroke-dasharray="${n(scale)} ${n(6.2*scale)}" d="${d}"/>`:
        `<path class="plan-wire${dim?" dim":""}" stroke-width="${n(1.9*scale)}" stroke-dasharray="${n(.6*scale)} ${n(5*scale)}" d="${d}"/>`;
    }).join("");
  }
  // A line through these points, rounded where a third number says so.
  const trace = points => points.map(([x,y,r=0],i)=>{
    const v=(a,b)=>`${+a.toFixed(1)} ${+b.toFixed(1)}`,to=([u,w])=>{const d=Math.hypot(u-x,w-y)||1;return v(x+(u-x)*r/d,y+(w-y)*r/d);};
    return (i?"L":"M")+(r?`${to(points.at(i-1))}Q${v(x,y)} ${to(points[(i+1)%points.length])}`:v(x,y));
  }).join("")+"Z";
  // Cells share their edges, so a box is one plate with thin lines in it. The pointer grows out of the cells next to it.
  function cellMarkup({e,x,y,w,h,look,ends},{n,tip=0,rows=1},classes) {
    const type=kindOf(e.p),key=tagOf(e),split=e.half&&look==="tall",l=x+(ends.left?.7:0),r=x+w-(ends.right?.7:0),t=y+(ends.top?.7:rows?.3:0),b=y+h-(ends.bottom?.7:rows?.3:0),half=8.5;
    const wide=!!n&&Math.abs(n.x)>Math.abs(n.y),side=!tip?"":wide?n.x>0?"left":"right":n.y>0?"top":"bottom",points=ends[side]||false;
    const [low,high]=wide?[y,y+h]:[x,x+w],a=Math.max(low,-half),z=Math.min(high,half),rise=v=>tip*(1-Math.abs(v)/half);
    const bump=points&&a<z?[[a,rise(a)],...(a<0&&z>0?[[0,tip]]:[]),[z,rise(z)]]:[];
    const round=(one,two,at)=>ends[one]&&ends[two]&&!(bump.length&&(one===side||two===side)&&at>-half&&at<half)?7:0;
    const path=trace([[l,t,round("left","top",wide?t:l)],...(side==="top"?bump.map(([v,d])=>[v,t-d]):[]),[r,t,round("right","top",wide?t:r)],...(side==="right"?bump.map(([v,d])=>[r+d,v]):[]),
      [r,b,round("right","bottom",wide?b:r)],...(side==="bottom"?bump.map(([v,d])=>[v,b+d]).reverse():[]),[l,b,round("left","bottom",wide?b:l)],...(side==="left"?bump.map(([v,d])=>[l-d,v]).reverse():[])]);
    const cx=x+w/2,cy=y+h/2,tall=look==="tall",bare=!key||look==="text",size=tall?28:look==="wide"?20:16,left=!tall&&!bare?cx-(size+key.length*7)/2-1:cx-size/2;
    const face=split?sockets(e,x+3,y+3.4,w-6,h-6.8,classes):(look==="text"&&key?"":(type==="light"?`<circle class="bulb" cx="${left+size/2}" cy="${cy}" r="${size/2-1.6}"/>`:"")+plateSymbol(symbolOf(e.p),type==="light"?left+1.6:left,tall?y-(key?1:0)+(key?0:(h-28)/2):cy-size/2+(type==="light"?1.6:0),type==="light"?size-3.2:size))+
      (key?`<text x="${tall||look==="text"?cx:left+size+key.length*3.5+1}" y="${tall?y+h/2+9.5:cy+.5}">${escapeHTML(key)}</text>`:"");
    return `<g class="plan-spot ${type}${hasBreaker(e)?"":" loose"}${tall?"":" small"}${split?" split":""}${classes}"><path class="plate" d="${path}"/>${face}${bySwitch(e,tall?x+w-8:x+w-4.5,tall?y+8:y+4.5,!tall)}</g>`;
  }
  function gangMarkup(mark,e,state,names,held) {
    const {x,y,w,h,size,cells,tip,n}=mark,at=`transform="translate(${+x.toFixed(1)} ${+y.toFixed(1)}) scale(${+size.toFixed(4)})"`,stack=e.rows.length>1;
    if(e.dot){
      const all=cells.map(c=>state(c.e)),lit=all.find(s=>/picked|mate/.test(s)),classes=`plan-spot dot ${kindOf(e.p)}${cells.some(c=>hasBreaker(c.e))?"":" loose"}${lit||(all.every(s=>/faded/.test(s))?" faded":"")}`;
      return `<g class="${classes}" ${at}>${stack?`<circle class="plate" r="${w/2-4.8}"/><circle class="orbit" r="${w/2-1.6}"/>`:`<rect class="plate" x="${.8-w/2}" y="${.8-h/2}" width="${w-1.6}" height="${h-1.6}" rx="${Math.min(w,h)/2-.8}"/>`}</g>`;
    }
    const ring=c=>`<rect class="ring" x="${c.x-3.5}" y="${c.y-3.5}" width="${c.w+7}" height="${c.h+7}" rx="10"/>`,own=held?.length?boundsOf(cells.filter(c=>held.includes(c.e.key)).flatMap(boxCorners)):null;
    const under=c=>held?.length>1&&c.e.key===held.picked?`<rect class="mine" x="${c.x+c.w/2-7}" y="${c.y+c.h-4.6}" width="14" height="2" rx="1"/>`:"";
    // Whatever is lit goes last, so its edge is whole.
    const order=[...cells].sort((a,b)=>/picked|mate/.test(state(a.e))-/picked|mate/.test(state(b.e)));
    return `<g class="plan-gang${e.front&&cells.length>1?" slim":""}${cells.some(c=>/fresh/.test(state(c.e)))?" fresh":""}" ${at}><g class="body">${own?ring(own):cells.filter(c=>/picked/.test(state(c.e))).map(ring).join("")}${order.map(c=>cellMarkup(c,{n,tip,rows:stack},state(c.e))+under(c)).join("")}</g>${names.map((name,i)=>`<text class="plan-name" y="${h/2+12+i*13+(tip&&n.y<-.5?tip:0)}">${escapeHTML(name)}</text>`).join("")}</g>`;
  }
  // A line in the wall behind a box, or a dot where the pointer of an above-and-below pair ends.
  function gangBack({w,h,size,n,x,y,off},e,scale) {
    if(!n||e.dot)return "";
    const at={x:x-n.x*off,y:y-n.y*off},v=k=>+k.toFixed(1),thick=Math.min(3.2*scale,wallWidth(scale)*.45);
    if(e.rows.length>1)return `<circle class="plan-pin" cx="${v(at.x)}" cy="${v(at.y)}" r="${v(Math.min(2.8*scale,wallWidth(scale)*.4))}"/>`;
    const wide=Math.abs(n.x)>Math.abs(n.y),half=((wide?h:w)/2-3)*size,u=rightOf(n);
    return `<path class="plan-bar" stroke-width="${v(thick)}" d="M${v(at.x-u.x*half)} ${v(at.y-u.y*half)}L${v(at.x+u.x*half)} ${v(at.y+u.y*half)}"/>`;
  }
  // Every outlet, switch and light is a small wall plate: outlined until its breaker is known, then filled in.
  const plate = (w,h,type,name="plate") => `<rect class="${name}" x="${-w/2+.7}" y="${-h/2+.7}" width="${w-1.4}" height="${h-1.4}" rx="${Math.min(w,h)*(type!=="light"?.29:w===h?.5:.42)}"/>`;
  // The other symbols are drawn 24 by 24, so they are fitted inside it.
  const plateSymbol = (type,x,y,size) => {
    const fit=plateSymbols[type]?0:4.4,k=size/28;
    return `<path class="symbol${fit?" fitted":""}" transform="translate(${+(x+fit*k).toFixed(2)} ${+(y+fit*k).toFixed(2)}) scale(${+(k*(fit?.8:1)).toFixed(3)})" d="${plateSymbols[type]||symbols[type]}"/>`;
  };
  const plateIcon = e => `<svg class="plate-icon" viewBox="-15 -15 30 30" aria-hidden="true"><g class="plan-spot ${kindOf(e.p)}${hasBreaker(e)?"":" loose"}">${plate(28,28,kindOf(e.p))}${plateSymbol(symbolOf(e.p),-14,-14,28)}</g></svg>`;
  const planMarkup = (room,entries,options) => planLayers(room,entries,options).flat().join("");
  // Floor, counters, walls, doors, light and lines, then labels and outlets, so rooms that share walls can be drawn together.
  function planLayers(room,entries,{scale,edit="",pick=null,thumb=false,small=false,tag=1,fresh="",names,wires}) {
    const n=value=>+value.toFixed(1),at=p=>n(p.x)+" "+n(p.y),wide=thumb?scale*Math.max(1.3,Math.min(2.2,6/scale)):wallWidth(scale);
    const picked=(kind,item)=>pick?.kind===kind&&pick.id===item.id?" picked":"";
    const outline=floorOutline(room),floors=[],counters=[],walls=[],doors=[],under=[],parts=[];
    if(outline.length)floors.push(`<path class="plan-floor" d="M${outline.map(at).join("L")}Z"/>`);
    // Counters that touch read as one worktop: every edge first, then every surface.
    const slab=(c,name)=>`<rect class="${name}" x="${n(c.x)}" y="${n(c.y)}" width="${n(c.w)}" height="${n(c.h)}" stroke-width="${n(2.4*scale)}"/>`;
    counters.push(...room.counters.map(c=>slab(c,"plan-counter edge")),...room.counters.map(c=>slab(c,"plan-counter")),...room.counters.filter(c=>picked("counter",c)).map(c=>slab(c,"plan-counter picked")));
    for(const line of wallLines(room)){
      const closed=line.length>3&&samePlace(line[0],line.at(-1));
      walls.push(`<path class="plan-wall" stroke-width="${n(wide)}" d="M${(closed?line.slice(1):line).map(at).join("L")}${closed?"Z":""}"/>`);
    }
    for(const w of room.walls)if(picked("wall",w))walls.push(`<path class="plan-wall picked" stroke-width="${n(wide)}" d="M${wallEnds(w).map(at).join("L")}"/>`);
    // A half wall is hollow, so it doesn't look like one that goes up to the ceiling.
    for(const w of room.walls)if(isLow(room,w)){
      const length=wallLength(w),inset=Math.min(wide/2,length/3);
      walls.push(`<path class="plan-wall low" stroke-width="${n(wide*.46)}" d="M${[inset,length-inset].map(d=>at(alongWall(w,d))).join("L")}"/>`);
    }
    for(const d of room.doors){
      const kind=doorKind(d),[a,b]=doorEnds(room,d),length=Math.hypot(b.x-a.x,b.y-a.y)||1,u={x:(b.x-a.x)/length,y:(b.y-a.y)/length};
      // A point along the opening, and a distance to one side of the wall's middle.
      const spot=(along,off)=>at({x:a.x+u.x*along-u.y*off,y:a.y+u.y*along+u.x*off}),bar=(from,to,off)=>`M${spot(from,off)}L${spot(to,off)}`;
      const wall=room.walls.find(w=>w.id===d.wall),turns=w=>Math.abs((wall.x2-wall.x1)*(w.y2-w.y1)-(wall.y2-wall.y1)*(w.x2-w.x1))>1;
      // Otherwise it reaches a little further, so no sliver of wall is left between two openings side by side.
      const clear=end=>room.walls.some(w=>w!==wall&&turns(w)&&onWall(w,end).distance<1)?wide/2:-Math.max(.6,.5*scale);
      const line=(name,thin,d)=>`<path class="${name}" stroke-width="${n(thin*scale)}" d="${d}"/>`,roomy=wide>=5*scale;
      let lines="";
      if(swings(d))for(const l of doorLeaves(room,d))lines+=line("arc",thumb?.7:1.1,`M${at(l.tip)}A${n(l.size)} ${n(l.size)} 0 0 ${l.sweep} ${at(l.latch)}`)+line("leaf",thumb?1:roomy?2.4:1.6,`M${at(l.hinge)}L${at(l.tip)}`);
      else if(kind==="sliding"){
        // Two panels that pass each other.
        const off=roomy?wide/4:.7*scale;
        lines=line("leaf",thumb?1:roomy?2.2:1.4,bar(0,length*.54,-off)+bar(length*.46,length,off));
      }else if(kind==="window"){
        const half=wide/2-.6*scale;
        lines=roomy&&!thumb?line("glass",1.2,`M${spot(0,-half)}L${spot(length,-half)}L${spot(length,half)}L${spot(0,half)}Z`+bar(0,length,0)):line("glass",thumb?1.6:2.2,bar(0,length,0));
      }else if(!thumb)lines=`<path class="open" stroke-width="${n(1.1*scale)}" stroke-dasharray="${n(3*scale)} ${n(4*scale)}" d="${bar(0,length,0)}"/>`;
      doors.push(`<g class="plan-door${kind==="window"?" window":""}${picked("door",d)}"><path class="gap" stroke-width="${n(wide+.5*scale)}" d="${bar(clear(a),length-clear(b),0)}"/>${lines}</g>`);
    }
    if(edit==="room"){
      const all=room.walls.flatMap(wallEnds),middle={x:all.reduce((t,p)=>t+p.x,0)/all.length,y:all.reduce((t,p)=>t+p.y,0)/all.length};
      for(const w of room.walls){
        const length=wallLength(w);
        if(length/scale<38)continue;
        let nx=-(w.y2-w.y1)/length,ny=(w.x2-w.x1)/length;
        const c=alongWall(w,length/2);
        if(nx*(c.x-middle.x)+ny*(c.y-middle.y)<0){nx=-nx;ny=-ny;}
        let turn=Math.atan2(w.y2-w.y1,w.x2-w.x1)*180/Math.PI;
        if(turn>=90)turn-=180;else if(turn<-90)turn+=180;
        parts.push(planLabel(c.x+nx*16*scale,c.y+ny*16*scale,feet(Math.round(length)),"plan-size"+picked("wall",w),scale,n(turn)));
      }
    }
    // Places are worked out here, unless they already were.
    const units=thumb||entries.some(e=>e.at)?entries:gather(room,entries);
    // Whatever is lit up goes on top.
    const lit=e=>pick?.kind==="spot"?Math.max(...members(e).map(o=>pick.id===o.key?2:pick.mates?.includes(o.key)?1:0)):0;
    // Zoomed in, everything shows its name, as long as that covers no other outlet or name.
    const lights=pick?.kind==="spot",taken=!thumb&&!edit&&(lights||!pick&&scale<.4)&&names===undefined?units.filter(e=>e.p.spot).map(e=>({...markOf(e,e.at||anchorOf(room,e.p.spot),scale,small,tag),key:e.key})):[];
    const nameIfClear=(e,mark,list=members(e))=>{
      // A full box has more names than fit until someone is close.
      if(e.dot||list.length>2&&scale>.2)return [];
      const names=list.map(o=>pointName(o.p,true)),high=13*names.length,box={x:mark.x,y:mark.y+(mark.h/2+5.5+high/2)*mark.size,w:Math.max(...names.map(name=>name.length))*6.6,h:high};
      if(taken.some(o=>o.key!==e.key&&Math.abs(o.x-box.x)<(o.w+box.w)/2*mark.size&&Math.abs(o.y-box.y)<(o.h+box.h)/2*mark.size))return [];
      taken.push(box);
      return names;
    };
    // The one that was tapped always shows its name. What lights up with it does where that covers nothing.
    const labels=new Map();
    if(lights&&taken.length)for(const e of [...units].filter(e=>e.p.spot&&lit(e)).sort((a,b)=>lit(b)-lit(a))){
      const mark=markOf(e,e.at||anchorOf(room,e.p.spot),scale,small,tag),list=members(e).filter(o=>o.key===pick.id||pick.mates?.includes(o.key)),clear=nameIfClear(e,mark,list);
      labels.set(e,clear.length||e.dot||lit(e)<2?clear:[pointName(list.find(o=>o.key===pick.id).p,true)]);
    }
    for(const e of [...units].sort((a,b)=>lit(a)-lit(b))){
      if(!e.p.spot)continue;
      const place=e.at||anchorOf(room,e.p.spot);
      if(thumb){parts.push(`<circle class="plan-dot${e.c?"":" loose"}" cx="${n(place.x)}" cy="${n(place.y)}" r="${n((scale>4?2.4:3.6)*scale)}"/>`);continue;}
      const mark=markOf(e,place,scale,small,tag),chosen=o=>pick?.kind==="spot"&&pick.id===o.key,mate=o=>!!pick?.mates?.includes(o.key);
      // While the walls are being changed, outlets are only shown for reference.
      const state=o=>(chosen(o)?" picked":mate(o)?" mate":"")+(pick?.part?.[o.key]?" half-"+pick.part[o.key]:"")+(edit==="room"||o.away||pick?.fade?.has(o.key)||!edit&&pick?.kind==="spot"&&!pick.open&&!chosen(o)&&!mate(o)?" faded":"")+(fresh===o.key?" fresh":"");
      if(!/faded/.test(state(e)))under.push(glowOf(e,mark,chosen(e)||mate(e),small));
      const named=e.dot?[]:members(e).filter(o=>names??(!edit&&(chosen(o)||mate(o)))).map(o=>pointName(o.p,true)),shown=labels.get(e)||(named.length||!taken.length?named:lights?[]:nameIfClear(e,mark));
      if(!e.rows){parts.push(markMarkup(mark,e,state(e),small,shown[0]));continue;}
      // Dragging takes the whole box along, so that is what the ring goes around.
      const held=edit==="outlets"&&e.rows.find(row=>row.some(chosen))?.map(o=>o.key);
      if(held)held.picked=pick.id;
      parts.push(gangBack(mark,e,scale),gangMarkup(mark,e,state,shown,held));
    }
    const grip=p=>`<circle class="plan-grip" cx="${n(p.x)}" cy="${n(p.y)}" r="${n(8*scale)}" stroke-width="${n(2.5*scale)}"/>`;
    if(edit&&pick?.kind==="wall")parts.push(...room.walls.filter(w=>w.id===pick.id).flatMap(wallEnds).map(grip));
    if(edit&&pick?.kind==="counter")parts.push(...room.counters.filter(c=>c.id===pick.id).flatMap(boxCorners).map(grip));
    if(edit&&pick?.kind==="door")parts.push(...room.doors.filter(d=>d.id===pick.id&&d.width>=44*scale).flatMap(d=>doorEnds(room,d)).map(grip));
    if(wires?.length)under.push(wiresMarkup(units.filter(e=>e.p.spot).map(e=>({e,mark:markOf(e,e.at||anchorOf(room,e.p.spot),scale,small,tag)})),scale,wires));
    return [floors,counters,walls,doors,under,parts];
  }
  const boxCorners = c => [{x:c.x,y:c.y},{x:c.x+c.w,y:c.y},{x:c.x+c.w,y:c.y+c.h},{x:c.x,y:c.y+c.h}];
  function assertRooms(rooms=[]) {
    const names=new Set(),ids=new Set(),whole=(v,low,high)=>Number.isInteger(v)&&v>=low&&v<=high;
    const place=[-PLAN_LIMIT,PLAN_LIMIT],size=[1,PLAN_LIMIT*2];
    const items=(list,fields,limit)=>{
      const seen=new Set();
      if(!Array.isArray(list)||list.length>limit)throw Error("Invalid room plan.");
      return list.map(item=>{
        if(!item||!Number.isSafeInteger(item.id)||item.id<1||seen.has(item.id)||Object.entries(fields).some(([key,range])=>!whole(item[key],...range)))throw Error("Invalid room plan.");
        seen.add(item.id);
        return Object.fromEntries(["id",...Object.keys(fields)].map(key=>[key,item[key]]));
      });
    };
    if(!Array.isArray(rooms)||rooms.length>200)throw Error("Invalid room plans.");
    return rooms.map(r=>{
      const name=typeof r?.name==="string"?r.name.trim():"";
      if(!name||name.length>80||names.has(normalizedName(name))||!Number.isSafeInteger(r.id)||r.id<1||ids.has(r.id))throw Error("Invalid or duplicate room plan.");
      names.add(normalizedName(name));ids.add(r.id);
      const walls=items(r.walls,{x1:place,y1:place,x2:place,y2:place},200);
      const doors=items(r.doors,{wall:[1,Number.MAX_SAFE_INTEGER],at:[0,PLAN_LIMIT*4],width:size,flip:[0,3]},100);
      // An opening is a doorway without a door. Without a kind, the width decides.
      r.doors.forEach((d,i)=>{if(d.open===true)doors[i].open=true;else if(["single","double","sliding","window"].includes(d.kind))doors[i].kind=d.kind;});
      if(doors.some(d=>!walls.some(w=>w.id===d.wall)))throw Error("A door needs a wall.");
      const counters=items(r.counters,{x:place,y:place,w:size,h:size},100),room={id:r.id,name,walls,doors,counters};
      const heights=(from,to,fields)=>{for(const [key,low] of Object.entries(fields))if(from[key]!==undefined){if(!whole(from[key],low,HIGHEST))throw Error("Invalid height in a room plan.");to[key]=from[key];}};
      r.doors.forEach((d,i)=>heights(d,doors[i],{top:1,...(doors[i].kind==="window"?{bottom:0}:{})}));
      r.counters.forEach((c,i)=>heights(c,counters[i],{top:1}));
      r.walls.forEach((w,i)=>heights(w,walls[i],{top:1}));
      heights(r,room,{ceiling:1});
      return room;
    });
  }

  // Outlets page, as rooms: one card per room, across every panel in the home.
  function breakerTag(c) {
    return c?.assignment?`<span class="breaker-tag">${escapeHTML(c.assignment)}${c.amps?`<i>${c.amps} A</i>`:""}</span>`:'<span class="breaker-tag none">?</span>';
  }
  // Both breakers of an outlet whose halves are on different ones, the upper one first.
  function breakerTags(e) {
    if(e.half&&e.half.c!==e.c)return `<span class="tag-pair">${halvesOf(e).map(half=>half.key?`<span class="breaker-tag">${escapeHTML(half.key)}</span>`:'<span class="breaker-tag none">?</span>').join("")}</span>`;
    return e.c?.assignment?breakerTag(e.c):"<em>No breaker yet</em>";
  }
  function roomNames() {
    const all=groupRooms([...home().panels.flatMap(p=>p.points),...(home().rooms||[]).map(r=>({room:r.name}))]);
    return all.map(g=>g.name).filter(Boolean);
  }
  // Suggestions to have an AI agent do the work. Hiding one hides them all on this device, and so does making a token.
  const HINT_KEY="panelbook-no-ai-hints";
  let aiHints=true;
  try{aiHints=!localStorage.getItem(HINT_KEY);}catch{ /* They show again next time. */ }
  const suggestsAi = () => aiHints&&home().role!=="viewer";
  function hideAiHints() {
    aiHints=false;
    try{localStorage.setItem(HINT_KEY,"1");}catch{ /* They show again next time. */ }
    renderAll();
  }
  const aiCard = () => `<div class="ai-card"><span class="ai-mark">${icon("ai")}</span><div><strong>Have AI draw your rooms</strong>
    <p>Give your AI agent a floor plan or a walkthrough video. It draws the rooms and places your outlets for you.</p>
    <button class="button primary" type="button" data-ai-setup>Set up AI access</button></div><button class="icon-btn" type="button" data-ai-hide aria-label="Hide this suggestion">×</button></div>`;
  function renderBoard() {
    const readonly=home().role==="viewer",q=el("roomSearch").value.trim(),cards=[];
    for(const name of roomNames()){
      const plan=roomPlan(name),entries=roomEntries(name);
      const found=q?entries.filter(({p,c})=>hasWords([pointWords(p),p.location,"#"+(c?.assignment||""),c?.name].join(" "),q)):[];
      if(q&&!hasWords(name,q)&&!found.length)continue;
      const breakers=[...new Map(entries.flatMap(e=>[e.c,e.half?.c].filter(Boolean).map(c=>[e.panel.id+":"+c.id,c]))).values()];
      const loose=entries.filter(e=>!e.c).length;
      const box=plan&&planBox(plan,entries.map(e=>e.p),200,130,14);
      cards.push(`<button class="room-card" data-room="${escapeHTML(name)}">
        <span class="room-thumb">${plan?`<svg class="plan" viewBox="${box.x} ${box.y} ${box.w} ${box.h}" aria-hidden="true">${planMarkup(plan,entries,{scale:box.scale,thumb:true})}</svg>`:`${icon("plan")}<small>${readonly?"No plan yet":"Draw a plan"}</small>`}</span>
        <strong>${escapeHTML(name)}</strong>
        <small>${found.length?escapeHTML(found.map(e=>pointName(e.p,true)).join(", ")):entries.length?`${entries.length} outlet${entries.length===1?"":"s"}`:"No outlets yet"}</small>${loose?`<small><b>${loose} without a breaker</b></small>`:""}
        <span class="room-breakers">${breakers.slice(0,6).map(c=>`<i>${escapeHTML(c.assignment||"–")}</i>`).join("")}${breakers.length>6?`<small>+${breakers.length-6}</small>`:""}</span></button>`);
    }
    if(!q&&(home().rooms||[]).length){
      const floors=home().floors||[],first=floors.find(f=>f.rooms.length),used=floors.filter(f=>f.rooms.length).length,placed=floors.reduce((t,f)=>t+f.rooms.length,0);
      const box=first&&frameHouse(layoutFloor(first).rooms,200,130,10);
      cards.unshift(`<button class="room-card house-card" data-house><span class="room-thumb">${first?`<svg class="plan" viewBox="${box.x} ${box.y} ${box.w} ${box.h}" aria-hidden="true">${houseMarkup(first,{scale:box.scale,thumb:true})}</svg>`:icon("house")}</span>
        <span><strong>Whole house</strong><small>${placed?`${placed} room${placed===1?"":"s"} on ${used} floor${used===1?"":"s"}`:readonly?"Not put together yet":"Put your rooms together, floor by floor"}</small></span></button>`);
    }
    if(!q)for(const panel of home().panels){
      const count=panel.points.filter(p=>!p.room).length;
      if(count)cards.push(`<button class="room-card homeless" data-homeless="${panel.id}"${readonly?" disabled":""}><span class="room-thumb">${icon("outlet")}</span><strong>No room yet</strong>
        <small>${count} outlet${count===1?"":"s"}${home().panels.length>1?" · "+escapeHTML(panel.name):""}</small>${readonly?"":"<small><b>Choose rooms</b></small>"}</button>`);
    }
    if(!cards.length)cards.push(`<div class="empty">${q?"No matching rooms or outlets.":readonly?"No rooms yet.":"No rooms yet. Add one, then draw it and place its outlets."}</div>`);
    // At the top until the first room is drawn, and then below the rooms for as long as one has no plan or outlets.
    const names=roomNames();
    if(!q&&suggestsAi()&&(!names.length||names.some(name=>!roomPlan(name)||!roomEntries(name).length)))cards[drawnRooms().length?"push":"unshift"](aiCard());
    el("roomGroups").innerHTML=cards.join("");
    el("organizeBtn").disabled=!state.points.length;
    // Rooms have their own buttons for outlets. These are for homes without rooms, and for the table.
    document.querySelector(".points-section").classList.toggle("has-rooms",!!roomNames().length);
  }

  // What the maps show. It stays that way until the tab is closed, so a new visit starts with everything.
  const SHOWN_KEY="panelbook.map",SHOWN={outlet:"Outlets",switch:"Switches",light:"Lights",other:"Other"};
  const mapShows={off:new Set(),lines:false};
  function readShown() {
    try{
      const {off=[],lines}=JSON.parse(sessionStorage.getItem(SHOWN_KEY))||{};
      mapShows.off=new Set(off.filter(kind=>Object.hasOwn(SHOWN,kind)));mapShows.lines=lines===true;
    }catch{ /* Show everything. */ }
  }
  function keepShown() {
    try{sessionStorage.setItem(SHOWN_KEY,JSON.stringify({off:[...mapShows.off],lines:mapShows.lines}));}catch{ /* It lasts until the page is reloaded. */ }
  }
  // Both maps can show one breaker only. It stays while going from the house to a room, until the maps are closed.
  let mapOnly=null;
  const onBreaker = (e,{panel,circuit}) => e.panel.id===panel&&(e.c?.id===circuit||e.half?.c?.id===circuit);
  const circuitOf = ({panel,circuit}) => home().panels.find(p=>p.id===panel)?.circuits.find(c=>c.id===circuit);
  const WORDS={outlet:["outlet","outlets"],switch:["switch","switches"],light:["light","lights"],other:["other device","other devices"]};
  const countKinds = points => Object.entries(WORDS).map(([kind,words])=>[points.filter(p=>kindOf(p)===kind).length,words]).filter(([n])=>n).map(([n,words])=>`${n} ${words[+(n>1)]}`).join(", ")||"Nothing on it yet";
  // What is on one breaker, and on which floor each of them is.
  function thingsOn(only) {
    const panel=home().panels.find(p=>p.id===only.panel),live=switchKeys();
    return panel?panel.points.filter(p=>p.circuitId===only.circuit||p.bottom?.circuitId===only.circuit).map(p=>onFloor(entryOf(panel,p,live))).filter(e=>onBreaker(e,only)):[];
  }
  // The floor with most of a breaker's outlets, if any are on the plan of the house.
  function bestFloor(only,stay=null) {
    const floors=thingsOn(only).map(e=>e.floor).filter(Boolean),many=f=>floors.filter(o=>o===f).length;
    return floors.includes(stay)?stay:floors.sort((a,b)=>many(b)-many(a))[0]||null;
  }
  // The half of an outlet that is on another breaker steps back.
  const halfOnly = view => e => mapOnly&&!view.wiring&&e.half&&e.half.c!==e.c?{...e,away:e.c?.id===mapOnly.circuit?"bottom":"top"}:e;
  function showOnly(view,only) {
    mapOnly=only;
    if(only){
      // All of it shows, also kinds that were turned off before.
      for(const e of thingsOn(only))mapShows.off.delete(kindOf(e.p));
      keepShown();
    }
    if(view===houseView){
      const floor=only&&bestFloor(only,currentFloor());
      view.pick=null;
      if(floor&&floor!==currentFloor())Object.assign(view,{floor:floor.id,zoomed:false,box:null});
    }
    redraw(view);
    el(view===houseView?"housePanel":"planPanel").scrollTop=0;
  }
  // A breaker that is gone can't be shown, and what is picked has to be on the one that is.
  function checkOnly(view) {
    if(mapOnly&&!circuitOf(mapOnly))mapOnly=null;
    if(!mapOnly||view.wiring||!view.pick)return;
    const key=view===houseView?view.pick.key:view.pick.kind==="spot"&&view.pick.id,e=key&&entryAt(key);
    if(e&&!onBreaker(e,mapOnly))view.pick=null;
  }
  // The breakers to choose from, on top of the map. One breaker is no choice.
  function renderOnly(root,entries,hidden) {
    const found=new Map(),label=c=>[c.assignment,c.name||"Unnamed circuit"].filter(Boolean).join(" · ");
    if(!hidden)for(const e of entries)for(const c of [e.c,e.half?.c])if(c)found.set(e.panel.id+":"+c.id,{panel:e.panel,c});
    if(mapOnly&&!hidden)found.set(mapOnly.panel+":"+mapOnly.circuit,{panel:panelById(mapOnly.panel),c:circuitOf(mapOnly)});
    root.hidden=found.size<2&&!(mapOnly&&found.size);
    root.classList.toggle("on",!!mapOnly);
    if(root.hidden)return;
    const now=mapOnly?mapOnly.panel+":"+mapOnly.circuit:"",groups=home().panels.map(panel=>[panel,[...found].filter(([,e])=>e.panel===panel).sort(([,a],[,b])=>breakerOrder(a.c.assignment||"",b.c.assignment||""))]).filter(([,all])=>all.length);
    const options=all=>all.map(([key,{c}])=>`<option value="${key}"${key===now?" selected":""}>${escapeHTML(label(c))}</option>`).join("");
    root.querySelector("span").textContent=mapOnly?label(circuitOf(mapOnly)):"All breakers";
    root.querySelector("select").innerHTML='<option value="">All breakers</option>'+(groups.length>1?groups.map(([panel,all])=>`<optgroup label="${escapeHTML(panel.name||"Untitled panel")}">${options(all)}</optgroup>`).join(""):groups.map(([,all])=>options(all)).join(""));
    root.querySelector("button").hidden=!mapOnly;
  }
  function wireOnly(root,view) {
    root.innerHTML='<label><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h16l-6.2 7.3v5.7l-3.6-1.8v-3.9z"/></svg><span></span><select aria-label="Show one breaker"></select></label><button aria-label="Show all breakers">×</button>';
    root.querySelector("select").onchange=e=>{
      const [panel,circuit]=e.target.value.split(":").map(Number);
      showOnly(view(),circuit?{panel,circuit}:null);
    };
    root.querySelector("button").onclick=()=>showOnly(view(),null);
  }
  function toggleShown(what,view) {
    if(what==="lines")mapShows.lines=!mapShows.lines;
    else if(!mapShows.off.delete(what))mapShows.off.add(what);
    keepShown();
    // What was picked goes along with its kind.
    const key=view===planView?view.pick?.kind==="spot"&&view.pick.id:view.pick?.key,e=key&&entryAt(key);
    if(e&&mapShows.off.has(kindOf(e.p)))view.pick=view.wiring=null;
    redraw(view);
  }
  const redraw = view => view===planView?renderPlan():renderHouse(false);
  const showButtons = () => Object.entries(SHOWN).map(([kind,words])=>`<button data-show="${kind}" data-for="" class="${kind}">${icon(kind)}${words}</button>`).join("")+
    '<button data-show="lines" data-for="" class="lines"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 18.5Q6 6 19 5.5"/><circle cx="5" cy="18.5" r="2.5"/><circle cx="19" cy="5.5" r="2.5"/></svg>Lines</button>';
  // Only the kinds that are here can be turned off, and lines only once a switch controls something.
  function renderShown(root,entries) {
    const here=new Set(entries.filter(e=>e.p.spot).map(e=>kindOf(e.p))),several=here.size>1||[...here].some(kind=>mapShows.off.has(kind));
    const keys=new Set(entries.map(e=>e.key)),linked=setups().some(s=>[...s.switches,...s.loads.map(l=>l.key)].some(key=>keys.has(key)));
    for(const button of root.querySelectorAll("[data-show]")){
      const what=button.dataset.show;
      button.hidden=what==="lines"?!linked:!several||!here.has(what);
      button.setAttribute("aria-pressed",what==="lines"?mapShows.lines:!mapShows.off.has(what));
    }
    return several||linked;
  }
  // What is hidden still shows while it is picked, or part of what lights up with a switch. That can be on any breaker.
  const seenWith = (pick,all) => e => (all||!mapOnly||onBreaker(e,mapOnly))&&(!mapShows.off.has(kindOf(e.p))||pick?.id===e.key||!!all&&!!pick?.mates?.includes(e.key));
  function wiresOf(view,key) {
    const show=!!view.wiring;
    if(!show&&!mapShows.lines)return [];
    const all=setups(),own=key?setupsOf(key,all):[];
    return [...(mapShows.lines?all.filter(s=>!own.includes(s)).map(s=>({...s,dim:!!key})):[]),...own.map(s=>({...s,on:true}))];
  }
  // What lights up with one device: everything on the same breaker. An outlet that is half on it lights up half.
  function matesOf(e,half,entries) {
    const c=half==="bottom"&&e.half?e.half.c:e.c,part={},mates=[];
    if(e.half&&e.half.c!==e.c)part[e.key]=half||"top";
    if(c)for(const o of entries){
      const top=o.c===c,bottom=o.half?o.half.c===c:top;
      if(o.key===e.key||o.panel!==e.panel||!top&&!bottom)continue;
      mates.push(o.key);
      if(top!==bottom)part[o.key]=top?"top":"bottom";
    }
    return {mates,part};
  }
  // What lights up with a switch or a light: all of its setup. While choosing, only what this switch controls does, and other switches step back.
  function setupPick({key,choose,ask}) {
    const own=setupsOf(key),halves=new Map(),part={};
    for(const s of own)for(const {key,half} of s.loads)halves.set(key,[...halves.get(key)||[],half]);
    for(const [key,[half,...more]] of halves)if(half&&!more.length)part[key]=half;
    const switches=choose?[]:own.flatMap(s=>s.switches),mates=[...new Set([...switches,...halves.keys(),...(ask?[ask]:[])])].filter(other=>other!==key);
    return {kind:"spot",id:key,mates,part,...(choose?{open:true,fade:new Set(allEntries().filter(e=>e.key!==key&&kindOf(e.p)==="switch").map(e=>e.key))}:{})};
  }
  // In a few words what a switch turns on.
  function loadWords(loads) {
    const words=new Set(loads.map(e=>lowered(kindWords(e.p))));
    return words.size>1?"what it controls":[...words][0]+(loads.length>1?"s":"");
  }
  const loadsOf = key => [...new Set(setupsOf(key).flatMap(s=>s.loads.map(l=>l.key)))].map(entryAt);
  const switchesOf = key => [...new Set(setupsOf(key).flatMap(s=>s.switches))].map(entryAt);
  // The one extra button for this, on a switch and on what it controls.
  function wireButton(e) {
    if(kindOf(e.p)==="switch"){
      const loads=loadsOf(e.key);
      return loads.length?`<button class="button" data-wire="show">Show ${loadWords(loads)}</button>`:home().role==="viewer"?"":'<button class="button" data-wire="choose">Choose what it controls</button>';
    }
    const count=switchesOf(e.key).length;
    return count?`<button class="button" data-wire="show">Show switch${count>1?"es":""}</button>`:"";
  }
  const halfPicture = half => `<svg viewBox="-15 -21 30 42" aria-hidden="true"><rect class="plate" x="-14" y="-20" width="28" height="40" rx="8"/>${["top","bottom"].map((name,i)=>`<rect class="${!half||half===name?"on":""}" x="-10" y="${i?1.5:-16.5}" width="20" height="15" rx="5"/>`).join("")}</svg>`;
  // The space under the map while a switch and what it controls are shown, or chosen.
  function wiringSheet(view,room="") {
    const {key,choose,ask,note,keep,wide}=view.wiring,e=entryAt(key),name=escapeHTML(pointName(e.p,true)),own=setupsOf(key),isSwitch=kindOf(e.p)==="switch";
    const noted=note?`<p class="link-note" role="status">${escapeHTML(note)}${keep?` <button class="detail-link" data-wire="keep">${escapeHTML(keep.words)}</button>`:""}</p>`:"";
    const halfOf=load=>{const halves=own.flatMap(s=>s.loads).filter(l=>l.key===load&&l.half).map(l=>l.half);return halves.length===1?HALVES[halves[0]]:"";};
    if(ask)return `<div class="plan-head"><h3>What does ${name} turn on?</h3><button class="button" data-wire="back">Cancel</button></div><p>${escapeHTML(pointName(entryAt(ask).p,true))}</p>
      <div class="half-choice">${[["","Whole outlet"],...Object.entries(HALVES)].map(([half,words])=>`<button data-wire-half="${half}">${halfPicture(half)}${words}</button>`).join("")}</div>`;
    // Whatever is in another room than the switch says so.
    const chip=(o,attributes,grouped)=>{const small=[!grouped&&normalizedName(o.p.room)!==normalizedName(e.p.room)&&(o.p.room||"No room"),halfOf(o.key)].filter(Boolean).join(" · ");return `<button ${attributes}>${plateIcon(o)}<span>${escapeHTML(pointName(o.p,true))}${small?` <small>${escapeHTML(small)}</small>`:""}</span></button>`;};
    if(choose){
      const linked=loadsOf(key),choice=(o,grouped)=>chip(o,`data-load="${o.key}" aria-pressed="${linked.some(l=>l.key===o.key)}"`,grouped);
      const others=allEntries().filter(o=>kindOf(o.p)!=="switch"&&!linked.some(l=>l.key===o.key)),here=room?others.filter(o=>normalizedName(o.p.room)===normalizedName(room)):[],list=[...linked,...here];
      // On the whole house, that is what can't be tapped on it. In a room that isn't on a floor, it is every other room, once asked for.
      const rest=room?canWiden(planView)?[]:others.filter(o=>!here.includes(o)):others.filter(o=>!onFloor(o).floor),groups=new Map();
      if(!room||wide)for(const o of rest)groups.set(o.p.room||"No room",[...groups.get(o.p.room||"No room")||[],o]);
      return `<div class="plan-head"><h3>What does ${name} control?</h3><button class="button primary" data-wire="done">Done</button></div>${noted||`<p>Tap it on the map${room?" or in this list":""}. Tap it again to take it off.</p>`}
        <div class="plan-tray wire-loads">${list.map(o=>choice(o)).join("")}</div>${!room&&groups.size?'<h3 class="wire-rest">Not on the map yet</h3>':""}${[...groups].map(([name,list])=>`<h4>${escapeHTML(name)}</h4><div class="plan-tray wire-loads">${list.map(o=>choice(o,true)).join("")}</div>`).join("")}
        ${room&&rest.length&&!wide?'<div class="plan-fields"><button class="button" data-wire="wide">Show other rooms</button></div>':""}`;
    }
    const loads=loadsOf(key).filter(o=>o.key!==key),switches=switchesOf(key).filter(o=>o.key!==key),row=(title,list)=>list.length?`<h4>${title}</h4><div class="plan-tray">${list.map(o=>chip(o,`data-wire-to="${o.key}"`)).join("")}</div>`:"";
    return `<div class="plan-chosen">${plateIcon(e)}<div><h3>${name}</h3><p>${escapeHTML(planCircuit(e))}</p></div><button class="button" data-wire="hide">Back</button></div>${noted}
      ${isSwitch?row("Controls",loads)+row("Together with",switches):row("Switched by",switches)+row("On the same switch",loads)}
      ${isSwitch&&home().role!=="viewer"?'<div class="plan-fields"><button class="button" data-wire="choose">Change what it controls</button></div>':""}`;
  }
  const WIRED = ["circuitId","switches","bottom","verification","protection"];
  const wiredState = p => copy(Object.fromEntries(WIRED.filter(field=>p[field]!==undefined).map(field=>[field,p[field]])));
  const rewire = (p,was) => {for(const field of WIRED)delete p[field];Object.assign(p,copy(was));};
  function wireTo(view,key,half="") {
    const {wiring}=view,sw=entryAt(wiring.key),load=entryAt(key),was={load:wiredState(load.p),sw:wiredState(sw.p)};
    wiring.before[key]||=was;
    const {note,keep}=connect(sw,load,half);
    Object.assign(wiring,{ask:"",note,keep:keep&&{...keep,key,half}});
    renderAll();
    showNote(view);
  }
  // A note is above the list, which can be scrolled down.
  const showNote = view => {if(view.wiring?.note)(view===planView?el("planPanel"):el("housePanel")).scrollTop=0;};
  // Tapping something while choosing what a switch controls.
  function wireTap(view,key) {
    const {wiring}=view,load=entryAt(key);
    if(!load||key===wiring.key)return;
    Object.assign(wiring,{ask:"",note:"",keep:null});
    if(kindOf(load.p)==="switch"){
      wiring.note="Several switches can control the same light. Finish this one, then do the same with that switch.";
      redraw(view);
      showNote(view);
    }else if(loadsOf(wiring.key).some(o=>o.key===key)){
      // Taken off again right away, it is as it was before.
      const before=wiring.before[key],sw=entryAt(wiring.key);
      if(before){rewire(load.p,before.load);rewire(sw.p,before.sw);delete wiring.before[key];}
      else disconnect(sw,load);
      renderAll();
    }else if(kindOf(load.p)==="outlet"){wiring.ask=key;redraw(view);}
    else wireTo(view,key);
  }
  // Whether the whole house shows more than this room: something else to choose, or the rest of what belongs together.
  function canWiden(view) {
    const {wiring,name}=view||{};
    if(!wiring||!onFloor(entryAt(wiring.key)).floor)return false;
    const away=o=>!!o.p.room&&normalizedName(o.p.room)!==normalizedName(name)&&!!onFloor(o).floor;
    return wiring.choose?allEntries().some(o=>kindOf(o.p)!=="switch"&&away(o)):[...loadsOf(wiring.key),...switchesOf(wiring.key)].some(away);
  }
  // The floor a room is on, or else the first one with something on it.
  const floorFor = name => {const plan=roomPlan(name),used=houseFloors().filter(f=>f.rooms.length);return used.find(f=>f.rooms.some(r=>r.room===plan?.id))||used[0];};
  // From one room to the whole house and into the next, without leaving editing.
  function editInHouse() {
    const {name,edit}=planView,floor=floorFor(name);
    el("planDialog").close();
    if(!houseView)openHouse();
    Object.assign(houseView,{floor:floor.id,box:null,zoomed:false,back:null});
    editHouse(edit);
  }
  // Someone who came here from choosing outlets for a breaker goes back to that.
  function stopEditing() {
    if(placing){el("planDialog").close();el("houseDialog").close();}
    else if(planView)editPlan("");
    else editHouse("");
  }
  // From a room to the whole house, where what is selected stays selected.
  // A switch can control something in another room. Choosing that goes on in the whole house, and afterwards comes back to the room.
  function wholeHouse() {
    const view=planView,{wiring,pick,name}=view,e=wiring?entryAt(wiring.key):pick?.kind==="spot"?entryAt(pick.id):null,only=!houseView,lower=!wiring&&e?.half&&pick.part?.[e.key]==="bottom";
    el("planDialog").close();
    if(only)openHouse();
    Object.assign(houseView,{floor:floorFor(name).id,back:null,box:null,zoomed:false});
    if(wiring)Object.assign(houseView,{back:{view,only},wiring:{...wiring,ask:""},edit:false,into:"",arm:""});
    if(e&&!houseView.edit)houseView.pick={panel:e.panel.id,circuit:(lower?e.half.c:e.c)?.id,key:e.key};
    renderHouse();
  }
  function backToRoom() {
    const {back,wiring}=houseView;
    houseView.back=null;
    if(back.only)el("houseDialog").close();else Object.assign(houseView,{wiring:null,pick:null});
    planView=Object.assign(back.view,{wiring:wiring&&{...wiring,ask:""},drag:null,pinch:null,box:null,zoomed:false,touches:new Map()});
    el("planDialog").showModal();
    if(!wiring)pickSpot(planView.pick?.id);
    renderPlan();
  }
  function wireAct(view,data) {
    const picked=view===planView?view.pick?.id:view.pick?.key,{wiring}=view;
    if(data.wire==="show"||data.wire==="choose"&&!wiring)view.wiring={key:picked,choose:data.wire==="choose",ask:"",note:"",keep:null,before:{}};
    else if(!wiring)return;
    else if(data.wire==="house"){wholeHouse();return;}
    else if(data.wire==="wide")wiring.wide=true;
    else if(view===houseView&&view.back&&(data.wire==="done"||data.wire==="hide")){
      if(data.wire==="done"&&loadsOf(wiring.key).length)Object.assign(wiring,{choose:false,note:"",keep:null});
      backToRoom();
      return;
    }
    else if(data.wire==="choose")Object.assign(wiring,{choose:true,note:"",keep:null,before:{}});
    else if(data.wire==="done"){if(loadsOf(wiring.key).length)Object.assign(wiring,{choose:false,ask:"",note:"",keep:null});else stopWiring(view);}
    else if(data.wire==="hide")stopWiring(view);
    else if(data.wire==="back")wiring.ask="";
    else if(data.wire==="keep"){
      const {key,half,id}=wiring.keep,shown=state,e=entryAt(key);
      state=e.panel;
      try{linkHalf(e.p,half,id);}finally{state=shown;}
      Object.assign(wiring,{note:"",keep:null});
      renderAll();
      return;
    }else if(data.wireHalf!==undefined){wireTo(view,wiring.ask,data.wireHalf);return;}
    else if(data.load){wireTap(view,data.load);return;}
    else if(data.wireTo){stopWiring(view);pickIn(view,data.wireTo);}
    redraw(view);
    if(data.wire&&data.wire!=="wide")(view===planView?el("planPanel"):el("housePanel")).scrollTop=0;
  }
  // Back to what is on the same breaker.
  function stopWiring(view) {
    const {key}=view.wiring;
    view.wiring=null;
    pickIn(view,key);
  }
  function pickIn(view,key,half="") {
    const e=entryAt(key);
    if(view===planView&&e){
      // What a switch controls can be in the next room.
      if(e.p.room&&normalizedName(e.p.room)!==normalizedName(view.name))Object.assign(view,{name:e.p.room,history:[],box:null,zoomed:false});
      pickSpot(key,half);
    }
    else if(view===houseView)view.pick=e?{panel:e.panel.id,circuit:(half==="bottom"&&e.half?e.half.c:e.c)?.id,key}:null;
  }
  const isWiring = data => data.wire||data.wireHalf!==undefined||data.load||data.wireTo;

  let planView=null;
  // Pinching, dragging and scrolling move a room and the whole house in the same way.
  const betweenTouches = ([a,b]) => ({x:(a.x+b.x)/2,y:(a.y+b.y)/2,spread:Math.max(20,Math.hypot(a.x-b.x,a.y-b.y))});
  function placeIn(canvas,{x,y,scale},at) {
    const r=canvas.getBoundingClientRect();
    return {x:x+(at.x-r.left)*scale,y:y+(at.y-r.top)*scale};
  }
  // Keep the given spot of the plan under the given place on screen while the zoom changes.
  function moveView(canvas,view,place,at,scale) {
    const r=canvas.getBoundingClientRect(),{box}=view;
    box.scale=Math.max(.05,Math.min(Math.max(8,box.scale),scale));
    box.x=place.x-(at.x-r.left)*box.scale;box.y=place.y-(at.y-r.top)*box.scale;
    view.zoomed=true;view.gliding=null;
  }
  function startPinch(canvas,view) {
    const at=betweenTouches([...view.touches.values()]);
    view.pinch={place:placeIn(canvas,view.box,at),spread:at.spread,scale:view.box.scale};
  }
  function movePinch(canvas,view) {
    if(view.touches.size<2)return;
    const at=betweenTouches([...view.touches.values()]),{place,spread,scale}=view.pinch;
    moveView(canvas,view,place,at,scale*spread/at.spread);
  }
  // After a pinch, a finger that is still down does nothing until every finger is up or two are down again.
  function endPinch(canvas,view) {
    if(view.touches.size>1)startPinch(canvas,view);
    else if(!view.touches.size)view.pinch=null;
  }
  // Slide over to another part of the plan, so it stays clear where that is.
  function glide(view,to,draw) {
    const middle=b=>({x:b.x+b.w/2,y:b.y+b.h/2}),a=middle(view.box),b=middle(to),{scale}=view.box,start=performance.now(),run={};
    view.gliding=run;
    view.zoomed=true;
    const step=now=>{
      if(view.gliding!==run||!view.zoomed)return;
      const t=calm.matches?1:Math.max(0,Math.min(1,(now-start)/280)),k=1-(1-t)**3,size=scale*(to.scale/scale)**k;
      const w=view.box.w/view.box.scale*size,h=view.box.h/view.box.scale*size;
      view.box={x:a.x+(b.x-a.x)*k-w/2,y:a.y+(b.y-a.y)*k-h/2,w,h,scale:size};
      if(t<1)requestAnimationFrame(step);else view.gliding=null;
      draw();
    };
    step(start);
  }
  const wheelZoom = (e,scale) => scale*Math.exp(e.deltaY*(e.ctrlKey?.01:.0015));
  function openRoom(name,key="",edit="") {
    if(edit)mapOnly=null;
    // Editing is either of the room itself or of the outlets in it, never both at once.
    planView={name,edit,tool:"move",pick:null,wiring:null,history:[],drag:null,box:null,zoomed:false,touches:new Map(),pinch:null};
    el("planDialog").showModal();
    if(key)pickSpot(key);
    renderPlan();
  }
  function pickSpot(key,half="") {
    const entries=roomEntries(planView.name),e=entries.find(e=>e.key===key);
    planView.pick=e?{kind:"spot",id:key,...(planView.edit?{mates:[]}:matesOf(e,half,entries))}:null;
  }
  // When zoomed in, bring an outlet chosen from the list into view.
  function showSpot() {
    const {box,zoomed}=planView,spot=planItem()?.p.spot;
    if(!zoomed||!spot||spot.x>box.x&&spot.x<box.x+box.w&&spot.y>box.y&&spot.y<box.y+box.h)return false;
    box.x=spot.x-box.w/2;box.y=spot.y-box.h/2;
    return true;
  }
  const roomState = name => ({name,room:copy(roomPlan(name)),spots:roomEntries(name).map(e=>[e.key,copy(Object.fromEntries(PLACING.filter(field=>e.p[field]).map(field=>[field,e.p[field]])))])});
  const planSnapshot = (name=planView.name) => ({...roomState(name),floors:copy(home().floors||[])});
  // A plan becomes exactly this, without what it had besides.
  function become(plan,fields) {
    for(const key of Object.keys(plan))if(!(key in fields))delete plan[key];
    Object.assign(plan,fields);
  }
  // The others are rooms that changed along with this one.
  function restorePlan({floors,others=[],...own}) {
    home().floors=copy(floors);
    for(const state of [...others,own])putBack(state);
  }
  function putBack({name,room,spots}) {
    become(roomPlan(name),copy(room));
    const places=new Map(spots);
    for(const {key,p} of roomEntries(name)){
      if(!places.has(key))continue;
      for(const field of PLACING)delete p[field];
      Object.assign(p,copy(places.get(key)));
    }
  }
  function keepPlan(before,choice="") {
    pruneFloors();
    if(JSON.stringify(before)===JSON.stringify(planSnapshot()))return;
    const {others,say,ok,trouble}=follow(before,choice);
    if(trouble){
      const after=planSnapshot();
      restorePlan(before);
      askMatch(trouble,before.name,choice=>{restorePlan(after);keepPlan(before,choice);renderPlan();});
      return;
    }
    remember({...before,others});
    save();
    if(say)notify(say,ok);
  }
  // Undo goes back through changes to the room and to its outlets in the order they were made.
  const remember = before => {
    planView.history.push({...before,edit:planView.edit});
    if(houseView)houseView.history=[];
  };
  function changePlan(change) {
    if(home().role==="viewer")return;
    const before=planSnapshot(),room=roomPlan(planView.name);
    const result=change(room,roomEntries(planView.name).map(e=>e.p));
    keepPlan(before);
    renderPlan();
    return result;
  }
  function editPlan(edit) {
    // Something new isn't on a breaker yet, so it would be gone afterward.
    if(edit)mapOnly=null;
    const keep=edit==="outlets"&&planView.pick?.kind==="spot"&&planView.pick.id;
    Object.assign(planView,{edit,added:"",pick:null,wiring:null,tool:"move"});
    // The whole house this room was opened from goes along, so going back there never ends the editing.
    if(houseView&&!houseView.edit)houseView.into=edit;
    if(keep)pickSpot(keep);
    renderPlan();
  }
  function planItem() {
    const {pick,name}=planView,room=roomPlan(name);
    if(!pick||!room)return null;
    return pick.kind==="spot"?roomEntries(name).find(e=>e.key===pick.id):room[pick.kind+"s"].find(item=>item.id===pick.id);
  }
  function deletePicked() {
    const {pick}=planView,item=planItem();
    if(!item||!planView.edit)return;
    planView.pick=null;
    if(pick.kind==="spot"&&disposable(item)){
      remember({...planSnapshot(),gone:{panel:item.panel.id,point:copy(item.p)}});
      item.panel.points=item.panel.points.filter(p=>p!==item.p);
      renderAll();
      return;
    }
    changePlan((room,points)=>{
      if(pick.kind==="spot")takeOff(item.p);
      else if(pick.kind==="wall")reshape(room,points,()=>{
        room.walls=room.walls.filter(w=>w!==item);
        room.doors=room.doors.filter(d=>d.wall!==item.id);
      });
      else room[pick.kind+"s"]=room[pick.kind+"s"].filter(other=>other!==item);
    });
  }
  // Something nobody has said anything about yet is deleted. Anything else only leaves the plan. That goes by what it
  // was when it was added, because one that was put on again starts with the name and breaker of the first.
  const wordsOf = p => [p.name,p.circuitId].join("|");
  const disposable = e => !e.p.name&&!e.c||planView.made?.get(e.key)===wordsOf(e.p);
  // Undo removes what it added, unless that has been named or connected since, and sends back what came from another room.
  function undoAdding({name,made,as="|",moved}) {
    const e=roomEntries(name).find(e=>e.key===(made||moved?.key));
    if(!e)return false;
    if(moved){
      setRoom(e.p,moved.room);
      delete e.p.number;
      if(moved.number){e.p.number=moved.number;numberPoint(e.p);}
      Object.assign(e.p,copy(moved.place));
    }else if(wordsOf(e.p)===as)e.panel.points=e.panel.points.filter(p=>p!==e.p);
    else takeOff(e.p);
    return true;
  }
  function drawPlan(refit=true) {
    const {name,edit,pick}=planView,room=roomPlan(name),canvas=el("planCanvas");
    if(!room)return;
    const entries=roomEntries(name),width=canvas.clientWidth||360,height=canvas.clientHeight||360;
    // One above the other on the outside of a wall sticks out further.
    if(!planView.box||refit&&!planView.zoomed){
      // The button to the whole house gets some room above the plan.
      const over=el("planWide").hidden?0:16,box=planView.box=planBox(room,entries.map(e=>e.p),width,height-over,gather(room,entries).some(e=>e.rows&&e.at.outside)?68:46);
      box.y-=over*box.scale;box.h+=over*box.scale;
    }
    else Object.assign(planView.box,{w:width*planView.box.scale,h:height*planView.box.scale});
    const {x,y,w,h,scale}=planView.box,square=scale>1.7?120:12;
    canvas.setAttribute("viewBox",[x,y,w,h].join(" "));
    canvas.innerHTML=`<defs><pattern id="planGrid" width="${square}" height="${square}" patternUnits="userSpaceOnUse"><path d="M${square} 0H0V${square}" fill="none" stroke-width="${scale}"/></pattern></defs>
      ${edit?`<rect class="plan-grid" x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#planGrid)"/>`:""}${planMarkup(room,edit?entries:withDots(gather(room,entries.filter(seenWith(pick,planView.wiring)).map(halfOnly(planView))),scale,{},pick),{scale,edit,pick,fresh:planView.fresh,wires:edit?[]:wiresOf(planView,pick?.kind==="spot"&&pick.id)})}${dragHint()}`;
    planView.fresh="";
    el("planFit").hidden=!planView.zoomed;
  }
  const feetFields = (label,field,value) => `<fieldset class="feet"><legend>${label}</legend><label><input inputmode="numeric" data-plan-feet="${field}" aria-label="${label}, feet" value="${Math.floor(value/12)}">ft</label><label><input inputmode="numeric" data-plan-inches="${field}" aria-label="${label}, inches" value="${value%12}">in</label></fieldset>`;
  function planEditor() {
    const {tool,pick,name,edit}=planView,item=planItem(),room=roomPlan(name),remove=(text="Delete")=>`<button class="button danger-button" data-plan-act="delete">${text}</button>`;
    if(tool==="wall")return "<p>Drag to draw a wall. Ends snap to other walls and to 6 inches.</p>";
    if(tool==="door"||tool==="window")return `<p>Tap a wall to add a ${tool}, then slide it into place.</p>`;
    if(tool==="counter")return "<p>Drag out a rectangle for a counter, island or cabinet.</p>";
    const front='<button class="button" data-plan-act="wall">See this wall</button>',higher="Its height is under See this wall.";
    if(pick?.kind==="wall"&&item)return `<h3>Wall</h3><div class="plan-fields">${feetFields("Length","length",Math.round(wallLength(item)))}${front}${wallLength(item)>=24?'<button class="button" data-plan-act="split">Split wall</button>':""}${remove()}</div><p>Drag the wall to move it, or an end to stretch it. ${isLow(room,item)?`It is ${item.top}″ high. You can change that under See this wall.`:"To make it a half wall, choose See this wall."}${sharedNote(room,item)}</p>`;
    if(pick?.kind==="door"&&item){
      const kind=doorKind(item);
      return `<h3>${{open:"Opening",window:"Window"}[kind]||"Door"}</h3><div class="plan-fields">${kind==="window"?"":`<label class="plan-select">Type<select data-plan-field="kind">${Object.entries(DOOR_KINDS).map(([value,label])=>
        `<option value="${value}"${value===kind?" selected":""}>${label}</option>`).join("")}</select></label>`}<label class="plan-select">Width, inches<input inputmode="numeric" data-plan-field="width" value="${item.width}" autocomplete="off"></label>${kind==="single"?'<button class="button" data-plan-act="hinge">Swap hinge</button>':""}${swings(item)?'<button class="button" data-plan-act="side">Swing other way</button>':""}${front}${remove()}</div><p>Drag it along the wall, or drag an end to change its width. ${higher}</p>`;
    }
    if(pick?.kind==="counter"&&item)return `<h3>Counter</h3><div class="plan-fields">${feetFields("Width","w",item.w)}${feetFields("Depth","h",item.h)}${wallBehind(room,item)?front:""}${remove()}</div>${wallBehind(room,item)?`<p>${higher}</p>`:""}`;
    if(edit==="outlets"){
      const entries=roomEntries(name),waiting=entries.filter(e=>!e.p.spot),just=item&&planView.added===pick.id;
      const at=item?.p.spot?anchorOf(room,item.p.spot):{},row=item?boxmates(item):[],near=item&&neighborOf(room,row,entries,planView.box?.scale);
      const across=(at.wall?`<button class="button" data-plan-act="across">${at.both?"Other side":at.outside?"Put inside":"Put outside"}</button><button class="button" data-plan-act="wall">See this wall</button>`:"")+
        (row.length>1?'<button class="button" data-plan-act="out">Take out of box</button>':"")+(item&&planView.again?.key===pick.id?'<button class="button" data-plan-act="again">Add another</button>':"")+(near?`<button class="button" data-plan-act="share">Share a box with ${escapeHTML(boxLabel(near.row))}</button>`:"");
      return `${item?`<div class="plan-chosen">${plateIcon(item)}<div><h3>${escapeHTML(pointName(item.p,true))}</h3><p>${just?(item.c?escapeHTML(planCircuit(item))+". ":"")+"Drag it into place."+(symbolOf(item.p)==="other"?" To choose an icon, tap Edit device.":""):(at.outside?"Outside wall · ":"")+(row.length>1?row.length+"-gang box · ":"")+escapeHTML(planCircuit(item))}</p></div></div><div class="plan-fields"><button class="button" data-plan-act="edit">${editLabel(item.p)}</button>${across}${disposable(item)?remove():remove("Take off plan")}</div>`:
        `<p>${entries.some(e=>e.p.spot)?"Add another, or tap one to select it. Then drag it into place. Drop it on another one to put them in one box, or one above the other.":"Tap a button to add one, then drag it into place."}</p>${placingNote()}`}
        ${waiting.length?`<h3>Not on the plan yet</h3><div class="plan-tray">${waiting.map(e=>
        `<button data-add="${e.key}" aria-label="Put ${escapeHTML(pointName(e.p,true))} on the plan"><b class="plus"></b>${plateIcon(e)}${escapeHTML(pointName(e.p,true))}${e.c?.assignment?breakerTag(e.c):""}</button>`).join("")}</div>`:""}`;
    }
    return `<div class="plan-fields"><label class="plan-select room-name">Room name<input data-plan-field="name" maxlength="80" value="${escapeHTML(name)}" autocomplete="off"></label></div><p>${room.walls.length?"Tap a wall, door, window or counter to select it, then drag it or type its size.":"Choose Wall, then drag to draw your first wall."}</p><button class="quiet-danger" data-plan-act="erase">Delete this plan</button>`;
  }
  // A wall that is matched is the same wall in the other room.
  function sharedNote(room,wall) {
    const names=[...new Set(sharedWalls(room.id).filter(s=>s.parts.some(p=>p.id===wall.id&&Math.min(p.b,s.to)-Math.max(p.a,s.from)>=6)).map(s=>s.plan.name))];
    return names.length?` It is shared with ${escapeHTML(listNames(names))}, so what you change here changes there too.`:"";
  }
  // The wall a counter is along, on its longer side if it can.
  function wallBehind(room,c) {
    const {x,y}=counterSides(room,c);
    return (c.w>=c.h?[...y,...x]:[...x,...y]).find(id=>id!==undefined);
  }
  function planCircuit({c,panel,half}) {
    if(half&&half.c!==c)return [c,half.c].map((c,i)=>`${i?"bottom":"Top"} ${c?.assignment?"on breaker "+c.assignment:"has no breaker yet"}`).join(", ");
    if(!c)return "No breaker yet";
    return [c.assignment?"Breaker "+c.assignment:"No breaker",c.name||"Unnamed circuit",c.amps&&c.amps+" A",home().panels.length>1&&panel.name].filter(Boolean).join(" · ");
  }
  // Until a height is entered it is only the usual one, so it says about.
  const highText = (row,height) => `${isSet(row)?"":"~"}${height}″`;
  const entryNote = (e,plan) => {
    const note=[e.c&&(e.c.name||"Unnamed circuit"),home().panels.length>1&&e.c&&e.panel.name].filter(Boolean).map(escapeHTML);
    if(plan&&!e.p.spot)note.push("<b>Not on plan</b>");
    else if(plan&&anchorOf(plan,e.p.spot).outside)note.push("Outside wall");
    const together=plan&&e.p.box&&e.p.spot?boxmates(e).length:1;
    if(together>1)note.push(together+"-gang box");
    if(e.half?.by.length||e.half&&e.by)note.push(e.half.by.length&&e.by?"Both halves switched":(e.by?"Top":"Bottom")+" half switched");
    else if(e.by&&kindOf(e.p)==="outlet")note.push("Switched");
    return note.length?`<small>${note.join(" · ")}</small>`:"";
  };
  // One with others in its box goes by its own name and how many more there are.
  const boxLabel = row => pointName(row[0].p,true)+(row.length>1?` and ${row.length-1} more`:"");
  function planList() {
    const {name,pick}=planView,plan=roomPlan(name),readonly=home().role==="viewer",wall=pick?.kind==="wall"&&planItem();
    if(wall){
      const boxes=onSide(plan,wall,pick.away,roomEntries(name)).filter(b=>!mapOnly||b.row.some(e=>onBreaker(e,mapOnly))).sort((a,b)=>b.height-a.height||a.u-b.u),{both}=wallSides(plan,wall);
      const side=both?`${sideWord(plan,wall,pick.away)} side`:pick.away?"Outside":"";
      return `<div class="plan-head"><h3>${wallName(plan,wall)}${side?` <small>${side}</small>`:""}</h3><button class="button" data-plan-act="all">All outlets</button><button class="button tinted" data-plan-act="wall">See this wall</button></div>
        ${boxes.map(b=>b.row.map(e=>`<div class="plan-row"><button data-entry="${e.key}">${plateIcon(e)}<span><strong>${escapeHTML(pointName(e.p,true))}</strong>${entryNote(e)}</span><i class="how-high">${highText(b.row,b.height)}</i>${breakerTags(e)}</button></div>`).join("")).join("")||`<p>Nothing on ${side?"this side of ":""}this wall yet.</p>`}`;
    }
    // The breaker of the half that lights up, if it is about half of an outlet.
    const lit=e=>pick?.part?.[e.key]==="bottom"?e.half.c:e.c;
    const rows=roomEntries(name).filter(e=>!mapOnly||onBreaker(e,mapOnly)).map(e=>{
      const chosen=pick?.id===e.key,onWall=chosen&&plan&&e.p.spot&&anchorOf(plan,e.p.spot).wall;
      return `<div class="plan-row${chosen?" picked":pick?.mates?.includes(e.key)?" mate":""}"><button data-entry="${e.key}" aria-expanded="${chosen}">${plateIcon(e)}<span><strong>${escapeHTML(pointName(e.p,true))}</strong>${entryNote(e,plan)}</span>${breakerTags(e)}</button>
        ${chosen?`<div class="plan-fields">${e.p.location?`<p>${escapeHTML(e.p.location)}</p>`:""}<button class="button" data-plan-act="edit">${readonly?"Details":editLabel(e.p)}</button>${wireButton(e)}${lit(e)?.assignment?'<button class="button" data-plan-act="breaker">Show breaker</button>':""}${onWall?'<button class="button" data-plan-act="wall">See this wall</button>':""}</div>`:""}</div>`;
    });
    const actions=readonly?"":`${plan&&roomEntries(name).some(e=>e.p.spot)?'<button class="button" data-plan-act="move">Move outlets</button>':""}<button class="button tinted" data-plan-act="add">+ Add outlets</button>`;
    return `<div class="plan-head"><h3>Outlets${rows.length?` <span class="count">${rows.length}</span>`:""}</h3>${actions}</div>${rows.join("")||`<p>${mapOnly?"Nothing in this room is on this breaker.":"Nothing in this room yet."}</p>`}`;
  }
  function renderPlan() {
    if(!planView)return;
    checkOnly(planView);
    if(planView.wiring){
      if(planView.edit||!roomEntries(planView.name).some(e=>e.key===planView.wiring.key))planView.wiring=null;
      else planView.pick=setupPick(planView.wiring);
    }
    const {name,edit,tool,history}=planView,plan=roomPlan(name),dialog=el("planDialog");
    const readonly=home().role==="viewer",shows=!edit&&!!plan&&renderShown(el("planTools"),roomEntries(name));
    dialog.classList.toggle("editing",!!edit);
    dialog.classList.toggle("no-plan",!plan);
    dialog.classList.toggle("tooled",!!edit||shows);
    // Editing needs less room under the plan, unless something still waits for a place. That stays so until editing ends, so the plan doesn't jump.
    planView.roomy=!!edit&&(planView.roomy||roomEntries(name).some(e=>!e.p.spot));
    dialog.classList.toggle("snug",!!edit&&!planView.roomy);
    el("planWide").hidden=!floorFor(name);
    renderOnly(el("planOnly"),roomEntries(name),!!edit||!!planView.wiring);
    el("planName").value=name;
    el("planMode").hidden=!edit;
    for(const button of el("planMode").querySelectorAll("button"))button.setAttribute("aria-pressed",button.dataset.mode===edit);
    el("planUndo").hidden=!edit;
    el("planUndo").disabled=!history.length;
    el("planEdit").hidden=readonly||!plan;
    el("planEdit").textContent=edit?"Done":"Edit room";
    el("planEdit").classList.toggle("primary",!!edit);
    el("planDraw").hidden=readonly;
    el("planTools").hidden=!edit&&!shows;
    for(const button of el("planTools").querySelectorAll("button")){
      if(edit||button.dataset.for)button.hidden=button.dataset.for!==edit;
      if(button.dataset.tool)button.setAttribute("aria-pressed",button.dataset.tool===tool);
    }
    el("planPanel").innerHTML=edit?planEditor():planView.wiring?wiringSheet(planView,name):planList();
    el("planFit").hidden=true;
    drawPlan();
  }
  function setTool(tool) {
    planView.tool=tool;planView.pick=null;planView.added="";
    renderPlan();
  }
  const doorReach = (room,d,scale) => Math.max(16*scale,swings(d)?doorLeaves(room,d)[0].size/2:0);
  function doorGap(room,d,p) {
    const [a,b]=doorEnds(room,d);
    return onWall({x1:a.x,y1:a.y,x2:b.x,y2:b.y},p).distance;
  }
  const overCounter = (c,p) => p.x>=c.x&&p.x<=c.x+c.w&&p.y>=c.y&&p.y<=c.y+c.h;
  // Only what is already selected can be dragged, so a stray finger moves the view and nothing else.
  function pickedAt(room,p) {
    const {scale}=planView.box,{pick,edit}=planView,item=planItem();
    if(!edit||!item)return null;
    if(pick.kind!=="spot"){
      const corners={wall:()=>wallEnds(item),counter:()=>boxCorners(item),door:()=>doorEnds(room,item)}[pick.kind]();
      const corner=corners.map((c,i)=>({i,d:Math.hypot(c.x-p.x,c.y-p.y)})).sort((a,b)=>a.d-b.d)[0];
      // A door keeps its middle for sliding it along, and a small one on screen has no ends to grab.
      const reach=pick.kind!=="door"?20*scale:item.width>=44*scale?Math.min(20*scale,item.width/3):-1;
      if(corner.d<=reach)return {...pick,corner:corner.i};
    }
    const on={
      spot:()=>{
        const unit=item.p.spot&&gather(room,roomEntries(planView.name)).find(e=>members(e).some(o=>o.key===item.key)),near=unit&&cellAt(unit,markOf(unit,unit.at,scale),p);
        return near&&near.missed<=10*scale&&boxmates(item).some(o=>o.key===near.e.key);
      },
      door:()=>doorGap(room,item,p)<=doorReach(room,item,scale),
      wall:()=>onWall(item,p).distance<=14*scale,
      counter:()=>overCounter(item,p)
    }[pick.kind]();
    return on?{kind:pick.kind,id:pick.id}:null;
  }
  // The nearest thing a tap could mean: outlets, or the parts of the room while that is being edited.
  function planHit(room,p) {
    const {scale}=planView.box,{edit,name}=planView;
    if(edit!=="room"){
      const spots=gather(room,edit?roomEntries(name):roomEntries(name).filter(seenWith(planView.pick,planView.wiring)));
      const spot=(edit?spots:withDots(spots,scale,{},planView.pick)).map(e=>{
        const mark=markOf(e,e.at,scale);
        return {...cellAt(e,mark,p),d:Math.hypot(mark.x-p.x,mark.y-p.y)};
      }).filter(s=>s.missed<=8*scale).sort((a,b)=>a.missed-b.missed||a.d-b.d)[0];
      if(spot)return {kind:"spot",id:spot.e.key,half:spot.half};
      // A wall shows what is on that side of it.
      const hit=!edit&&nearestWall(room,p,14*scale);
      if(!hit)return null;
      const {n,both}=wallSides(room,hit.wall),behind=(p.x-hit.x)*n.x+(p.y-hit.y)*n.y;
      return {kind:"wall",id:hit.wall.id,away:behind<(both?0:-7*scale)};
    }
    // On the wall, or where the door swings.
    const door=room.doors.map(d=>({id:d.id,distance:doorGap(room,d,p),reach:doorReach(room,d,scale)})).filter(d=>d.distance<=d.reach).sort((a,b)=>a.distance-b.distance)[0];
    if(door)return {kind:"door",id:door.id};
    const wall=nearestWall(room,p,14*scale);
    if(wall)return {kind:"wall",id:wall.wall.id};
    const counter=[...room.counters].reverse().find(c=>overCounter(c,p));
    return counter?{kind:"counter",id:counter.id}:null;
  }
  const placeOnPlan = e => placeIn(el("planCanvas"),planView.box,{x:e.clientX,y:e.clientY});
  function zoomPlan(place,at,scale) {
    moveView(el("planCanvas"),planView,place,at,scale);
    drawPlan(false);
  }
  // Each move starts again from the snapshot, so a drag never accumulates rounding.
  function dragPlan(p) {
    const {drag,name,box}=planView,reach=Math.max(6,14*box.scale);
    if(!drag.moved&&Math.hypot(p.x-drag.from.x,p.y-drag.from.y)<5*box.scale)return;
    drag.moved=true;
    restorePlan(drag.before);
    const room=roomPlan(name),points=roomEntries(name).map(e=>e.p),dx=snap(p.x-drag.from.x),dy=snap(p.y-drag.from.y);
    const {kind,id,corner}=drag,item=kind==="spot"?roomEntries(name).find(e=>e.key===id):room[kind+"s"]?.find(i=>i.id===id);
    if(kind==="new-wall"){
      const to=snapCorner(room,p,reach,drag.start);
      if(Math.hypot(to.x-drag.start.x,to.y-drag.start.y)>=6)room.walls.push({id:nextPlanId(room.walls),x1:drag.start.x,y1:drag.start.y,x2:to.x,y2:to.y});
    }else if(kind==="new-counter"||kind==="counter"&&corner!==undefined){
      const from=kind==="counter"?boxCorners(item)[(corner+2)%4]:drag.start,to=snapBox(room,{x:p.x,y:p.y,w:0,h:0},reach);
      const shape={x:Math.min(from.x,to.x),y:Math.min(from.y,to.y),w:Math.abs(to.x-from.x),h:Math.abs(to.y-from.y)};
      if(shape.w<6||shape.h<6)return;
      if(item)Object.assign(item,shape);else room.counters.push({id:nextPlanId(room.counters),...shape});
    }else if(!item)return;
    else if(kind==="wall")reshape(room,points,()=>{
      if(corner===undefined)moveWall(room,item,dx,dy);
      else moveCorner(room,item,corner,snapCorner(room,p,reach,wallEnds(item)[1-corner],room.walls.filter(w=>wallEnds(w).some(q=>samePlace(q,wallEnds(item)[corner]))).map(w=>w.id)));
    });
    else if(kind==="door"){
      const wall=room.walls.find(w=>w.id===item.wall);
      if(corner!==undefined){
        // The other end stays where it is.
        const side=corner?1:-1,fixed=item.at-side*item.width/2,limit=corner?wallLength(wall)-fixed:fixed;
        item.width=Math.max(12,Math.min(Math.floor(limit),snap(side*(onWall(wall,p).at-fixed),2)));
        item.at=fitDoor(wall,{...item,at:fixed+side*item.width/2});
      }else{
        const short=room.walls.filter(w=>w!==wall&&wallLength(w)<12).map(w=>w.id),hit=nearestWall(room,p,reach*2,short)||onWall(wall,p);
        item.wall=hit.wall.id;item.width=Math.min(item.width,Math.floor(wallLength(hit.wall)));
        item.at=snap(hit.at,3);item.at=fitDoor(hit.wall,item);
      }
    }else if(kind==="counter"){
      const carried=onCounter(room,points,item),{x,y}=item;
      Object.assign(item,snapBox(room,{x:x+p.x-drag.from.x,y:y+p.y-drag.from.y,w:item.w,h:item.h},reach));
      for(const o of carried)o.spot={x:o.spot.x+item.x-x,y:o.spot.y+item.y-y};
    }
    else if(kind==="spot"){
      const by={x:p.x-drag.from.x,y:p.y-drag.from.y},spot=dragSpot(room,drag.mark,drag.anchor,by,box.scale),row=boxmates(item);
      for(const o of row)o.p.spot={...spot};
      drag.hint=joinNear(room,row,roomEntries(name),box.scale,{x:drag.mark.x+by.x,y:drag.mark.y+by.y});
    }
    drawPlan(false);
  }
  function startDoor(room,p,reach,tool) {
    const hit=nearestWall(room,p,reach);
    if(!hit||wallLength(hit.wall)<24)return null;
    const door={id:nextPlanId(room.doors),wall:hit.wall.id,at:snap(hit.at,3),width:Math.min(tool==="window"?36:32,Math.floor(wallLength(hit.wall))),flip:0};
    door.at=fitDoor(hit.wall,door);
    if(tool==="window")door.kind="window";
    // Swing into the room to begin with.
    const ends=room.walls.flatMap(wallEnds),c={x:ends.reduce((t,e)=>t+e.x,0)/ends.length,y:ends.reduce((t,e)=>t+e.y,0)/ends.length};
    const {hinge,tip}=doorLeaves(room,door)[0];
    if((tip.x-hinge.x)*(c.x-hinge.x)+(tip.y-hinge.y)*(c.y-hinge.y)<0)door.flip=2;
    room.doors.push(door);
    return door;
  }
  function planDown(e) {
    const view=planView,canvas=el("planCanvas");
    if(!view?.box||e.button||!roomPlan(view.name))return;
    e.preventDefault();
    if(document.activeElement?.closest?.("#planDialog"))document.activeElement.blur();
    if(e.isPrimary){cancelPlanDrag();view.touches.clear();view.pinch=null;}
    view.touches.set(e.pointerId,{x:e.clientX,y:e.clientY});
    canvas.setPointerCapture(e.pointerId);
    // A second finger zooms and pans with any tool, and takes back what the first one started.
    if(view.touches.size>1){cancelPlanDrag();startPinch(canvas,view);return;}
    const room=roomPlan(view.name),p=placeOnPlan(e),{tool,edit,box,pick}=view,reach=Math.max(6,14*box.scale);
    const before=planSnapshot(),drag={from:p,before,pick},pan={kind:"pan",from:p,at:{x:e.clientX,y:e.clientY}};
    if(!edit){view.drag=pan;return;}
    if(tool==="move"){
      const hit=pickedAt(room,p);
      if(!hit){view.drag=pan;return;}
      Object.assign(drag,hit);
      if(hit.kind==="spot"){
        const e=planItem();
        const row=boxmates(e);
        drag.anchor=anchorOf(room,e.p.spot);
        drag.mark=markOf(row.length>1?{...e,rows:[row]}:e,drag.anchor,box.scale);
      }
    }else if(tool==="wall")Object.assign(drag,{kind:"new-wall",start:snapCorner(room,p,reach)});
    else if(tool==="counter")Object.assign(drag,{kind:"new-counter",start:snapBox(room,{...p,w:0,h:0},reach)});
    else if(tool==="door"||tool==="window"){
      const door=startDoor(room,p,reach*2,tool);
      if(!door){view.drag=pan;return;}
      Object.assign(drag,{kind:"door",id:door.id,before:planSnapshot(),undo:before});
    }
    view.drag=drag;
    drawPlan(false);
  }
  function planMove(e) {
    const view=planView;
    if(!view?.touches.has(e.pointerId))return;
    const at={x:e.clientX,y:e.clientY},{drag,pinch}=view;
    view.touches.set(e.pointerId,at);
    if(pinch){movePinch(el("planCanvas"),view);drawPlan(false);}
    else if(drag?.kind==="pan"){
      if(!drag.moved&&Math.hypot(at.x-drag.at.x,at.y-drag.at.y)<6)return;
      drag.moved=true;
      zoomPlan(drag.from,at,view.box.scale);
    }else if(drag)dragPlan(placeOnPlan(e));
  }
  // A tap selects. With the other tools it only gets here when it landed on nothing they can use.
  function tapPlan(p) {
    const {edit,tool,pick,name}=planView;
    if(edit&&(tool==="door"||tool==="window")){notify("Tap on a wall that is at least 2 feet long.");return;}
    const hit=planHit(roomPlan(name),p);
    if(planView.wiring?.choose){if(hit?.kind==="spot")wireTap(planView,hit.id);return;}
    const again=hit&&hit.id===pick?.id&&!hit.away===!pick.away&&(!hit.half||!pick.part?.[hit.id]||pick.part[hit.id]===hit.half)&&!planView.wiring;
    planView.wiring=null;
    if(!hit||!edit&&again)planView.pick=null;
    else if(hit.kind==="spot")pickSpot(hit.id,hit.half);
    else planView.pick=hit;
    renderPlan();
    if(planView.pick?.kind==="wall")el("planPanel").scrollTop=0;
    if(!edit)el("planPanel").querySelector(".picked")?.scrollIntoView({block:"nearest"});
  }
  function planUp(e) {
    if(!planView?.touches.delete(e.pointerId))return;
    const {drag,pinch}=planView;
    if(pinch){endPinch(el("planCanvas"),planView);return;}
    if(!drag)return;
    if(drag.kind==="pan"){planView.drag=null;if(!drag.moved)tapPlan(drag.from);return;}
    dragPlan(placeOnPlan(e));
    planView.drag=null;
    if(planView.tool==="move"&&!drag.moved){tapPlan(drag.from);return;}
    const room=roomPlan(planView.name);
    if(drag.kind==="new-counter"&&!drag.moved){
      const size={w:48,h:24};
      room.counters.push({id:nextPlanId(room.counters),...snapBox(room,{x:drag.start.x-24,y:drag.start.y-12,...size},24),...size});
    }
    planView.added="";
    keepPlan(drag.undo||drag.before);
    // Leave a new door or counter selected so its size and swing are right there.
    if(drag.kind==="door"){planView.tool="move";planView.pick={kind:"door",id:drag.id};}
    if(drag.kind==="new-counter"&&room.counters.length>drag.before.room.counters.length){planView.tool="move";planView.pick={kind:"counter",id:room.counters.at(-1).id};}
    renderPlan();
  }
  function cancelPlanDrag() {
    const drag=planView?.drag;
    if(!drag)return;
    planView.drag=null;
    if(drag.kind==="pan")return;
    restorePlan(drag.undo||drag.before);
    planView.pick=drag.pick;
    renderPlan();
  }
  // A free place as near the middle of the room as possible, within the part of it that is on screen.
  function freeSpot(room,entries,e,box,inView=true) {
    const {scale}=box,outline=floorOutline(room),bounds=boundsOf(cornersOf(room)),mark=markOf(e,{x:0,y:0},scale),gap=7*scale;
    const w=mark.w*scale,h=mark.h*scale,taken=gather(room,entries).map(o=>markOf(o,o.at,scale));
    const shows=(low,size,from,length,half)=>[Math.max(low,from+half),Math.min(low+size,from+length-half)];
    const [left,right]=shows(bounds.x,bounds.w,box.x,box.w,w/2+gap),[top,bottom]=shows(bounds.y,bounds.h,box.y,box.h,h/2+gap);
    // Zoomed in, that is the middle of what shows. With none of the floor showing, it is the whole room again.
    const seen=inView&&left<=right&&top<=bottom;
    const middle=seen?{x:(left+right)/2,y:(top+bottom)/2}:{x:bounds.x+bounds.w/2,y:bounds.y+bounds.h/2};
    let best=null;
    // Half a marker at a time, so several in a row line up next to each other.
    const step={x:(w+gap)/2,y:(h+gap)/2},reach={x:Math.min(60,Math.ceil(bounds.w/step.x)),y:Math.min(60,Math.ceil(bounds.h/step.y))};
    for(let i=-reach.x;i<=reach.x;i++)for(let j=-reach.y;j<=reach.y;j++){
      const p={x:Math.round(middle.x+i*step.x),y:Math.round(middle.y+j*step.y)};
      if(outline.length?!insideOutline(p,outline):p.x<bounds.x||p.x>bounds.x+bounds.w||p.y<bounds.y||p.y>bounds.y+bounds.h)continue;
      if(seen&&(p.x<left-1||p.x>right+1||p.y<top-1||p.y>bottom+1))continue;
      const covered=taken.reduce((t,o)=>t+Math.max(0,(o.w*scale+w)/2+gap*.8-Math.abs(o.x-p.x))*Math.max(0,(o.h*scale+h)/2+gap*.8-Math.abs(o.y-p.y)),0);
      const walled=room.walls.some(wall=>growth(p,wallEnds(wall),w/2+gap,h/2+gap)<1);
      if(seen&&walled){
        // Next to a wall it snaps to it, which can push it out of view.
        const m=markOf(e,anchorOf(room,p),scale);
        if(m.x-w/2<box.x||m.x+w/2>box.x+box.w||m.y-h/2<box.y||m.y+h/2>box.y+box.h)continue;
      }
      const score=covered*1e4+(walled?1e6:0)+Math.hypot(p.x-middle.x,p.y-middle.y);
      if(!best||score<best.score)best={p,score};
    }
    return best?.p||(seen?freeSpot(room,entries,e,box,false):{x:Math.round(middle.x),y:Math.round(middle.y)});
  }
  // The buttons put one outlet on the plan, new or waiting for its place, and leave it selected to be dragged.
  function addSpot(what) {
    if(what==="existing"){planView.aim=null;openExisting();return;}
    const {name,box}=planView,entries=roomEntries(name),waiting=entries.find(e=>e.key===what);
    if(!box||home().role==="viewer")return;
    const spot=freeSpot(roomPlan(name),entries,waiting||{p:{kind:what}},box);
    if(waiting){
      planView.added=planView.fresh=waiting.key;
      changePlan(()=>{waiting.p.spot=spot;pickSpot(waiting.key);});
    }else dropPoint(what,spot);
    if(showSpot())drawPlan(false);
  }
  // An outlet, switch or light straight onto the plan. It is a new one, or like something that is already there.
  function newPoint(like,room,spot,panel=placing?panelById(placing.panel):state) {
    if(panel.points.length>=1000){notify("A panel can have up to 1,000 outlets and switches.");return "";}
    const p={id:panel.nextPointId++,name:"",location:"",circuitId:null,...copy(like),room,verification:emptyVerification(),protection:null,spot};
    panel.points.push(p);
    numberPoint(p);
    return panel.id+":"+p.id;
  }
  // What there already is, to put on a plan: every outlet, switch, light and device in the home.
  function existingItems(room) {
    const live=switchKeys(),here=normalizedName(room),several=home().panels.length>1;
    return home().panels.flatMap(panel=>panel.points.map(p=>{
      const e=entryOf(panel,p,live),info=[p.name?.trim()&&(p.room||"No room"),e.c?e.c.name||"Unnamed circuit":"No breaker yet",several&&panel.name].filter(Boolean).join(" · ");
      return {e,c:e.c,panel,name:pointName(p),on:!offMap(p),near:normalizedName(p.room)===here,info,words:[pointWords(p),p.location,e.half?.c?.name,e.half?.c?.assignment]};
    })).sort((a,b)=>a.on-b.on || b.near-a.near || a.panel.id-b.panel.id || breakerOrder(a.c?.assignment||"",b.c?.assignment||"") || a.name.localeCompare(b.name,undefined,{numeric:true}));
  }
  const addingTo = () => (wallView||planView)?.name;
  function renderExisting() {
    const query=el("existingText").value.trim(),all=existingItems(addingTo()),items=query?all.filter(({name,info,c,words})=>hasWords([name,info,"#"+(c?.assignment||""),...words].join(" "),query)):all;
    const row=({e,c,on,name,info})=>`<button data-existing="${e.key}">${plateIcon(e)}<span><strong>${escapeHTML(name)}</strong><small>${on?"<b>On the map</b> · ":""}${escapeHTML(info)}</small></span>${e.half?breakerTags(e):breakerTag(c)}<b class="plus"></b></button>`;
    const part=(title,list)=>list.length?`<h3>${title} <span class="count">${list.length}</span></h3>${list.map(row).join("")}`:"";
    el("existingList").innerHTML=part("Not on the map yet",items.filter(i=>!i.on))+part("Already on the map",items.filter(i=>i.on))||
      `<div class="empty">${all.length?"No results found.":"There are no outlets yet. Add a new one with the buttons."}</div>`;
  }
  function openExisting() {
    if(home().role==="viewer")return;
    el("existingText").value="";
    renderExisting();
    // On a phone, the list is what someone wants to see first.
    if(!touch.matches)toType(el("existing"));
    el("existing").showModal();
    el("existingList").scrollTop=0;
    el(touch.matches?"existing":"existingText").focus({preventScroll:true});
  }
  // What isn't on a map yet comes to this room. Anything else gets one more like it, which can be changed on its own.
  function addExisting(what) {
    const wall=wallView,name=addingTo(),item=name&&existingItems(name).find(({e})=>e.key===what);
    if(home().role==="viewer")return;
    if(!item||!wall&&planView.edit!=="outlets"){renderExisting();return;}
    el("existing").close();
    const {e,panel}=item,waits=!item.on,before=wall?wallState():planSnapshot(),step={};
    const like=waits?e.p:Object.fromEntries(["name","kind","icon","circuitId","switches","bottom"].filter(field=>e.p[field]!==undefined).map(field=>[field,e.p[field]]));
    const spot=wall?freeOnWall(wallNow(),kindOf(like)):planView.aim||freeSpot(roomPlan(name),roomEntries(name),{p:like},planView.box);
    if(planView)planView.aim=null;
    let {key}=e;
    if(waits){
      const {p}=e,from=p.room||"",title=pointName(p,true);
      if(!item.near){
        step.moved={key,room:p.room,number:p.number,place:copy(Object.fromEntries(PLACING.filter(field=>p[field]).map(field=>[field,p[field]])))};
        setRoom(p,name);
        numberPoint(p);
        if(from)notify(`${title} was in ${from}. It is in ${name} now.`,true);
      }
      p.spot=spot;
    }else{
      key=newPoint(like,name,spot,panel);
      if(!key)return;
      Object.assign(step,{made:key,as:wordsOf(like)});
      if(planView)(planView.made||=new Map()).set(key,step.as);
    }
    if(wall){
      wall.history.push({...before,...step});
      if(planView)planView.history=[];
      wall.pick=key;
      renderAll();
      return;
    }
    remember({...before,...step});
    Object.assign(planView,{added:key,fresh:key,again:{key,what}});
    pickSpot(key);
    renderAll();
    if(showSpot())drawPlan(false);
  }
  function dropPoint(kind,spot) {
    const before=planSnapshot(),made=newPoint({kind},planView.name,spot);
    if(!made)return;
    planView.added=planView.fresh=made;
    remember({...before,made:planView.added});
    pickSpot(planView.added);
    renderAll();
  }
  function renameRoom(value) {
    const next=value.trim(),{name}=planView,plan=roomPlan(name);
    if(!next||next===name){renderPlan();return;}
    if(normalizedName(next)!==normalizedName(name)&&roomNames().some(n=>normalizedName(n)===normalizedName(next))){
      notify(`There is already a room called ${next}.`);renderPlan();return;
    }
    for(const {p} of roomEntries(name))p.room=next;
    if(plan)plan.name=next;
    planView.name=next;
    planView.history=[];
    renderAll();
  }
  // Adding outlets first says that it goes to editing, until someone has seen enough of that on this device.
  const PLACE_KEY="panelbook-no-edit-notice";
  let placeNotice=true;
  try{placeNotice=!localStorage.getItem(PLACE_KEY);}catch{ /* It shows again next time. */ }
  function placeOutlets() {
    if(el("placeSkip").checked){
      placeNotice=false;
      try{localStorage.setItem(PLACE_KEY,"1");}catch{ /* It shows again next time. */ }
    }
    el("placeDialog").close();
    editPlan("outlets");
  }
  function planAction(action) {
    const item=planItem()||roomEntries(planView.name).find(e=>e.key===planView.pick?.id),planHalf=planView.pick?.part?.[planView.pick.id];
    if(action==="delete")deletePicked();
    else if(action==="hinge")changePlan(()=>{item.flip^=1;});
    else if(action==="side")changePlan(()=>{item.flip^=2;});
    else if(action==="across")changePlan(room=>{const spot=crossWall(room,item.p.spot);for(const o of boxmates(item))o.p.spot={...spot};});
    else if(action==="again")addExisting(planView.again.what);
    else if(action==="out")changePlan(room=>takeOut(room,item,30*planView.box.scale));
    else if(action==="share")changePlan(room=>{const row=boxmates(item),near=neighborOf(room,row,roomEntries(planView.name),planView.box.scale);if(near)share(row,near.row,near.before?0:near.row.length);});
    else if(action==="wall"){
      const {pick}=planView,at=item.p&&anchorOf(roomPlan(planView.name),item.p.spot);
      if(planView.edit==="room"){
        const wall=pick.kind==="wall"?pick.id:pick.kind==="door"?item.wall:wallBehind(roomPlan(planView.name),item);
        openWall(planView.name,wall,false,"",{kind:pick.kind,id:pick.id});
      }else if(pick.kind==="wall")openWall(planView.name,pick.id,pick.away);
      else openWall(planView.name,at.wall.id,!flush(at,{wall:at.wall,n:inwardOf(roomPlan(planView.name),at.wall)}),pick.id);
    }else if(action==="split"){openWall(planView.name,item.id,false,"",{kind:"wall",id:item.id});startCut();}
    else if(action==="all"){planView.pick=null;renderPlan();}
    else if(action==="add"){
      if(!roomPlan(planView.name)){mapOnly=null;renderPlan();editPoint(null,planView.name);return;}
      if(!placeNotice){editPlan("outlets");return;}
      el("placeSkip").checked=false;
      el("placeDialog").showModal();
      if(!touch.matches)el("placeGo").focus();
    }else if(action==="move")editPlan("outlets");
    else if(action==="edit"){
      if(item.panel!==state)choosePanel(item.panel.id);
      editPoint(item.p);
    }else if(action==="breaker"){
      el("planDialog").close();el("houseDialog").close();
      if(item.panel!==state)choosePanel(item.panel.id);
      setMobileView("layout");jumpTo((planHalf==="bottom"?item.half.c:item.c).assignment);
    }else if(action==="erase"){
      if(!confirm(`Delete the plan of ${planView.name}? Its outlets stay in the room.`))return;
      const {name}=planView,plan=roomPlan(name);
      Object.assign(planView,{edit:"",pick:null,history:[],zoomed:false});
      el("planDialog").close();
      changeWithUndo(`Plan of ${name} deleted.`,()=>{
        for(const {p} of roomEntries(name))takeOff(p);
        home().rooms=home().rooms.filter(r=>r!==plan);
        pruneFloors();
      });
    }
  }
  function changePlanField(target) {
    if(target.dataset.planField==="name"){renameRoom(target.value);return;}
    const item=planItem();
    if(!item)return;
    if(target.dataset.planField==="kind"){
      changePlan(()=>{
        delete item.open;delete item.kind;
        if(target.value==="open")item.open=true;else item.kind=target.value;
      });
      return;
    }
    if(target.dataset.planField==="width"){
      const wall=roomPlan(planView.name).walls.find(w=>w.id===item.wall),most=Math.floor(wallLength(wall)),width=Math.round(Number(target.value));
      if(!(width>=Math.min(12,most))){notify("Enter a width in inches, at least 12.");renderPlan();return;}
      changePlan(()=>{item.width=Math.min(width,most);item.at=fitDoor(wall,item);});
      if(width>most)notify(`That wall is ${most} inches long, so the width stops there.`);
      return;
    }
    const field=target.dataset.planFeet||target.dataset.planInches;
    if(!field)return;
    const read=name=>{const text=el("planPanel").querySelector(`[data-plan-${name}="${field}"]`).value.trim();return text?Number(text):0;};
    const inches=Math.round(read("feet")*12+read("inches"));
    if(!(inches>=6&&inches<=PLAN_LIMIT)){notify("Enter a size from 6 inches to 200 feet.");renderPlan();return;}
    const done=changePlan((room,points)=>{
      if(field!=="length"){item[field]=inches;return true;}
      return reshape(room,points,()=>setWallLength(room,item,inches));
    });
    if(!done)notify("That size doesn’t fit with the walls it joins.");
  }
  // Wall view: one side of a wall from the front, from the floor to the ceiling, with everything that is on it.
  let wallView=null;
  const USUAL_HEIGHTS = [["Outlet",16],["Counter",44],["Switch",48]];
  // Where things are along a wall from the left, for someone who faces it. Away is the side that faces away from the room.
  function wallFrame(room,wall,away) {
    const inward=inwardOf(room,wall),n=away?flipped(inward):inward,right=rightOf(n),along=p=>p.x*right.x+p.y*right.y;
    const left=wallEnds(wall).sort((a,b)=>along(a)-along(b))[0],length=wallLength(wall);
    return {n,length,u:p=>along(p)-along(left),place:u=>({x:left.x+right.x*u,y:left.y+right.y*u})};
  }
  // Walls that go on in a straight line are looked at as one wall. Each part keeps its own height.
  function wallRun(room,wall) {
    const {n,both}=wallSides(room,wall),[a,b]=wallEnds(wall),length=wallLength(wall)||1,u={x:(b.x-a.x)/length,y:(b.y-a.y)/length},run=[wall];
    const along=p=>(p.x-a.x)*u.x+(p.y-a.y)*u.y,middle=w=>wallEnds(w).reduce((t,p)=>t+along(p),0);
    let ends=[a,b];
    const next=()=>{
      for(const w of room.walls){
        const [p,q]=wallEnds(w).sort((p,q)=>along(p)-along(q)),before=samePlace(q,ends[0]),after=samePlace(p,ends[1]);
        if(run.includes(w)||!before&&!after||along(q)-along(p)<1||[p,q].some(p=>Math.abs((p.x-a.x)*u.y-(p.y-a.y)*u.x)>=1))continue;
        const sides=wallSides(room,w);
        if(sides.both!==both||!both&&sides.n.x*n.x+sides.n.y*n.y<0)continue;
        ends=before?[p,ends[1]]:[ends[0],q];
        run.push(w);
        return true;
      }
    };
    while(next());
    if(run.length<2)return {wall,run};
    return {wall:{id:wall.id,x1:ends[0].x,y1:ends[0].y,x2:ends[1].x,y2:ends[1].y},run:run.sort((v,w)=>middle(v)-middle(w))};
  }
  function onSide(room,wall,away,entries,run=[wall]) {
    const frame=wallFrame(room,wall,away);
    return boxesOf(entries.filter(e=>e.p.spot)).flatMap(row=>{
      const at=anchorOf(room,row[0].p.spot);
      return run.includes(at.wall)&&flush({wall:at.wall,n:frame.n},at)?[{row,at,u:frame.u(at),height:heightOf(room,row,at)}]:[];
    });
  }
  // The side a wall is on, as the map shows it.
  function sideWord(room,wall,away) { return capital(facing(wallFrame(room,wall,away).n)); }
  const capital = text => text[0].toUpperCase()+text.slice(1);
  function wallName(room,wall,run=[wall]) {
    const {n,both}=wallSides(room,wall),slant=Math.min(Math.abs(n.x),Math.abs(n.y))>.38;
    if(both)return run.every(w=>isLow(room,w))?"Half wall":"Inside wall";
    return capital(slant?(n.y>0?"north":"south")+(n.x>0?"west":"east"):facing(flipped(n)))+" wall";
  }
  // What someone can look at from here: both sides of the wall. On a house plan, the other side is a wall of the next room.
  function wallChoices(name,id) {
    const plan=roomPlan(name),{wall,run}=wallRun(plan,plan.walls.find(w=>w.id===id)),one={name,wall:id};
    if(wallSides(plan,wall).both)return [false,true].map(away=>({...one,away,label:sideWord(plan,wall,away)+" side"}));
    const floor=houseFloors().find(f=>f.rooms.some(r=>r.room===plan.id)),next=new Map();
    if(floor){
      const {rooms}=layoutFloor(floor),room=rooms.find(r=>r.id===plan.id).room,mine=wallRun(room,room.walls.find(w=>w.id===id)).wall,{n,length,u}=wallFrame(room,mine,false);
      for(const other of rooms)if(other.id!==plan.id)for(const w of other.room.walls){
        const sides=wallSides(other.room,w),ends=wallEnds(w),us=ends.map(u);
        if(sides.both||sides.n.x*n.x+sides.n.y*n.y>-.98||ends.some(p=>Math.abs((p.x-mine.x1)*n.x+(p.y-mine.y1)*n.y)>14))continue;
        const shared=Math.min(length,Math.max(...us))-Math.max(0,Math.min(...us)),before=next.get(other.id);
        if(shared>=12&&!(before?.shared>=shared))next.set(other.id,{name:other.plan.name,wall:w.id,away:false,label:other.plan.name,shared});
      }
    }
    const others=[...next.values()].sort((a,b)=>b.shared-a.shared).slice(0,3),out={...one,away:true,label:"Outside"};
    return [{...one,away:false,label:name},...others,...(!others.length||onSide(plan,wall,true,roomEntries(name),run).length?[out]:[])];
  }
  const sameSide = (a,b) => normalizedName(a.name)===normalizedName(b.name)&&a.wall===b.wall&&!a.away===!b.away;
  // Like the map, it changes either the outlets or the room itself. Of the room, only heights can be changed here.
  function openWall(name,wall,away=false,key="",part) {
    wallView={name,wall,away,from:{name,wall},mode:part===undefined?"outlets":"room",pick:key,part:part||null,cut:null,history:[],drag:null,scroll:null};
    el("wallDialog").showModal();
    renderWall();
  }
  function wallNow() {
    const room=roomPlan(wallView.name),own=room?.walls.find(w=>w.id===wallView.wall),entries=room?roomEntries(wallView.name):[],{wall,run}=own?wallRun(room,own):{run:[]};
    return {room,wall,run,entries,boxes:wall?onSide(room,wall,wallView.away,entries,run):[]};
  }
  // The doors, windows and counters on this wall, from the left end and the floor.
  function wallParts({room,wall,run}) {
    const frame=wallFrame(room,wall,wallView.away),{length}=frame,parts=[];
    for(const d of room.doors.filter(d=>run.some(w=>w.id===d.wall))){
      const [a,b]=doorEnds(room,d).map(frame.u).sort((a,b)=>a-b);
      parts.push({kind:"door",item:d,a,b,...spanOf(d,wallTop(room,run.find(w=>w.id===d.wall)))});
    }
    for(const c of room.counters){
      const corners=boxCorners(c),off=corners.map(p=>(p.x-wall.x1)*frame.n.x+(p.y-wall.y1)*frame.n.y),us=corners.map(frame.u),a=Math.max(0,Math.min(...us)),b=Math.min(length,Math.max(...us));
      if(Math.abs(Math.min(...off))<=3&&Math.max(...off)>3&&off.filter(d=>Math.abs(d)<=3).length>1&&b-a>3)parts.push({kind:"counter",item:c,a,b,bottom:0,top:counterTop(c)});
    }
    return parts;
  }
  // The wall itself, from left to right, in as many parts as it was drawn in.
  function wallPieces({room,wall,run}) {
    const {u}=wallFrame(room,wall,wallView.away);
    return run.map(item=>{const [a,b]=wallEnds(item).map(u).sort((a,b)=>a-b);return {kind:"wall",item,a,b,bottom:0,top:wallTop(room,item)};}).sort((p,q)=>p.a-q.a);
  }
  const isGap = ({room,run},{kind,item,top}) => kind==="door"&&!!item.open&&top>=wallTop(room,run.find(w=>w.id===item.wall));
  // The handle for the height of a part is in the middle of its widest stretch of wall. There is none if all of it is open.
  function handleAt(now,{a,b,item}) {
    let from=a,wide=3,at=null;
    for(const gap of [...wallParts(now).filter(p=>isGap(now,p)&&p.item.wall===item.id).sort((p,q)=>p.a-q.a),{a:b,b}]){
      if(gap.a-from>wide){wide=gap.a-from;at=(from+gap.a)/2;}
      from=Math.max(from,gap.b);
    }
    return at;
  }
  const pieceAt = (now,u) => {const pieces=wallPieces(now);return pieces.find(p=>u<=p.b)||pieces.at(-1);};
  const wallPart = (now=wallNow()) => {const {part,mode}=wallView;return mode==="room"&&part&&[...wallParts(now),...wallPieces(now)].find(p=>p.kind===part.kind&&p.item.id===part.id)||null;};
  const partName = ({kind,item}) => kind==="wall"?"Wall":kind==="counter"?"Counter":{open:"Opening",window:"Window"}[doorKind(item)]||"Door";
  const wallItem = () => {
    if(wallView.mode==="room")return null;
    for(const box of wallNow().boxes)for(const e of box.row)if(e.key===wallView.pick)return {...box,e};
    return null;
  };
  // Walls in the order someone sees them who turns around inside the room. Walls inside the room come last.
  function wallOrder(room) {
    const outline=floorOutline(room),area=outline.reduce((t,p,i)=>{const q=outline[(i+1)%outline.length];return t+p.x*q.y-q.x*p.y;},0);
    const around=outline.slice(1).flatMap((p,i)=>room.walls.filter(w=>{const [a,b]=wallEnds(w);return samePlace(a,p)&&samePlace(b,outline[i])||samePlace(b,p)&&samePlace(a,outline[i]);}).slice(0,1));
    if(area<0)around.reverse();
    const seen=new Set();
    return [...around,...room.walls.filter(w=>!around.includes(w))].filter(w=>{
      if(seen.has(w))return false;
      const {wall,run}=wallRun(room,w);
      for(const part of run)seen.add(part);
      return wallLength(wall)>=12;
    });
  }
  function turnWall(by) {
    const {room,run}=wallNow(),order=wallOrder(room),i=order.findIndex(w=>run.includes(w)),next=order[(i+(i<0&&by<0?0:by)+order.length)%order.length];
    if(next)Object.assign(wallView,{wall:next.id,away:false,from:{name:wallView.name,wall:next.id},pick:"",part:null,cut:null,scroll:null});
    renderWall();
  }
  function lookAt({name,wall,away}) {
    Object.assign(wallView,{name,wall,away,pick:"",part:null,cut:null,scroll:null});
    renderWall();
  }
  // Splitting a wall: a line that is dragged to where the height changes. It is kept as the distance from the left end.
  function startCut() {
    const now=wallNow(),pieces=wallPieces(now),{a,b}=wallPart(now)?.kind==="wall"?wallPart(now):pieces.sort((p,q)=>q.b-q.a-p.b+p.a)[0];
    Object.assign(wallView,{mode:"room",cut:0,part:null});
    moveCut((a+b)/2);
    renderWall();
  }
  // Whole inches, at least a foot from the ends of that part, and never through a door or a window.
  function moveCut(to) {
    const now=wallNow(),{a,b}=pieceAt(now,to),least=Math.min(12,Math.floor((b-a)/2)),fits=u=>u>=a+least&&u<=b-least;
    const inside=Math.max(a+least,Math.min(b-least,Math.round(to))),door=wallParts(now).find(p=>p.kind==="door"&&inside>p.a&&inside<p.b);
    const beside=door?[Math.floor(door.a),Math.ceil(door.b)].filter(fits).sort((p,q)=>Math.abs(p-to)-Math.abs(q-to))[0]:inside;
    if(beside!==undefined)wallView.cut=beside;
  }
  function splitWall() {
    const now=wallNow(),{room,wall}=now,{item}=pieceAt(now,wallView.cut),spot=wallFrame(room,wall,wallView.away).place(wallView.cut),before=wallState();
    for(const s of sharedWalls(room.id).filter(s=>s.run.includes(item.id))){
      const v=s.v(s.into(spot)),door=otherSide(s).doors.find(o=>Math.min(v-o.a,o.b-v)>6);
      if(door){notify(`The ${partName({kind:"door",item:door.item}).toLowerCase()} in ${s.plan.name} is there. Move the line beside it.`);return;}
    }
    cutWall(room,item,onWall(item,spot).at);
    wallView.cut=null;
    keepWall(before);
    renderWall();
  }
  // One part again, with the height of the part that is selected.
  function unsplitWall(by) {
    const now=wallNow(),{room}=now,pieces=wallPieces(now),part=wallPart(now),i=pieces.findIndex(p=>p.item===part?.item),other=pieces[i+by];
    if(i<0||!other)return;
    const before=wallState();
    if(other.item.id===wallView.wall)Object.assign(wallView,{wall:part.item.id,from:{name:room.name,wall:part.item.id}});
    mergeWalls(room,part.item,other.item);
    const why=setWallTop({room},part.item,part.item.top??Infinity);
    keepWall(before);
    renderWall();
    if(why)notify(why);
  }
  const wallState = () => ({...planSnapshot(wallView.name),view:{name:wallView.name,wall:wallView.wall,away:wallView.away,from:wallView.from,pick:wallView.pick,mode:wallView.mode,part:wallView.part}});
  function changeWall(change) {
    if(home().role==="viewer")return;
    const before=wallState();
    change(wallNow());
    keepWall(before);
    renderWall();
  }
  function keepWall(before) {
    const {view,...was}=before;
    if(JSON.stringify(was)===JSON.stringify(planSnapshot(was.name)))return;
    const {others,say,ok}=follow(was,"stretch");
    logWall({...before,others});
    if(say)notify(say,ok);
  }
  function logWall(before) {
    wallView.history.push(before);
    // The map's own undo would take this back without showing it.
    if(planView)planView.history=[];
    if(houseView)houseView.history=[];
    save();
  }
  // Makes the side of the other room the same as this one, for rooms that were different before they were matched. Returns how that room was, if it changed.
  function copySide(room,wall,other) {
    const before=roomState(other.name),failed=carryOver(room,null,[],s=>s.plan===other&&s.run.includes(wall));
    notify(failed.size?`Not everything on the ${other.name} side could be made the same. A door, a window or a measured outlet is in the way.`:`${other.name} changed to match.`,!failed.size);
    return JSON.stringify(before.room)!==JSON.stringify(other)?before:null;
  }
  function matchSide(id) {
    const {room,run}=wallNow(),other=planById(id);
    if(!other||!run.length||home().role==="viewer")return;
    const before=wallState(),was=copySide(room,run[0].id,other);
    if(was)logWall({...before,others:[was]});
    renderWall();
  }
  function undoWall() {
    const last=wallView.history.pop();
    if(!last)return;
    restorePlan(last);
    const made=undoAdding(last);
    Object.assign(wallView,copy(last.view),{cut:null});
    if(made)renderAll();else{save();renderWall();}
  }
  // Sizes on screen: the whole wall if it fits, otherwise it scrolls sideways.
  function wallScreen({room,wall,run,boxes}) {
    const stage=el("wallScroll"),width=stage.clientWidth||360,height=stage.clientHeight||360,{length}=wallFrame(room,wall,wallView.away);
    const ceiling=Math.max(ceilingOf(room),...wallParts({room,wall,run}).map(p=>p.top),...boxes.map(b=>b.height+(room.ceiling?4:14))),k=Math.max(1.3,Math.min((width-52)/length,(height-96)/ceiling,5));
    const w=Math.max(width,length*k+52),floor=Math.round(Math.min(height-30,(height+ceiling*k)/2+18));
    return {k,w,h:height,x:(w-length*k)/2,floor,ceiling,length};
  }
  function wallMarkup(now) {
    const {room,wall,run,boxes}=now,{away,pick,drag,mode}=wallView,s=wallScreen(now),{k,x,w,h,floor,length}=s,ceilingAt=floor-s.ceiling*k,frame=wallFrame(room,wall,away),out=[],readonly=home().role==="viewer";
    const v=n=>+n.toFixed(1),rect=(name,a,b,low,high)=>`<rect class="${name}" x="${v(x+a*k)}" y="${v(floor-high*k)}" width="${v((b-a)*k)}" height="${v((high-low)*k)}"/>`,line=d=>`<path class="line" d="${d}"/>`;
    const outside=away&&!wallSides(room,wall).both,pieces=wallPieces(now),spans=[];
    // Parts of the same height are one surface.
    for(const {a,b,item,top} of pieces){
      const high=isLow(room,item)?top:s.ceiling,last=spans.at(-1);
      if(last?.high===high)last.b=b;else spans.push({a:last?last.b:0,b,high});
    }
    spans.at(-1).b=length;
    // An opening that goes all the way up is a place without a wall.
    const parts=wallParts(now),gaps=parts.filter(p=>isGap(now,p));
    for(const {a,b} of gaps){
      const i=spans.findIndex(s=>(a+b)/2>s.a&&(a+b)/2<s.b),{a:from,b:to,high}=spans[i];
      spans.splice(i,1,...[{a:from,b:a,high},{a,b,high:0},{a:b,b:to,high}].filter(s=>s.b-s.a>.5));
    }
    for(let i=spans.length-1;i>0;i--)if(!spans[i].high&&!spans[i-1].high)spans[i-1].b=spans.splice(i,1)[0].b;
    out.push(`<rect class="around" width="${v(w)}" height="${h}"/>`,...spans.flatMap(({a,b,high})=>[high<s.ceiling?rect("beyond",a,b,high,s.ceiling):"",high?rect("front"+(outside?" outside":""),a,b,0,high):""]),`<rect class="ground${outside?" outside":""}" y="${floor}" width="${v(w)}" height="${h-floor}"/>`);
    // Another wall that meets this one partway along.
    for(const end of room.walls.filter(w=>!run.includes(w)).flatMap(wallEnds).filter(end=>onWall(wall,end).distance<1)){
      const u=frame.u(end),other=room.walls.find(o=>!run.includes(o)&&wallEnds(o).some(p=>samePlace(p,end)));
      const toward=other&&wallEnds(other).some(p=>(p.x-end.x)*frame.n.x+(p.y-end.y)*frame.n.y>3);
      if(toward&&u>4&&u<length-4)out.push(rect("post",u-2.5,u+2.5,0,isLow(room,other)?other.top:s.ceiling));
    }
    const chosen=wallPart(now);
    for(const {item:d,a,b,top,bottom} of parts.filter(p=>p.kind==="door"&&!gaps.includes(p))){
      const kind=doorKind(d),mid=x+(a+b)/2*k;
      if(kind==="window")out.push(rect("glass",a,b,bottom,top),b-a>20?`<path class="pane" d="M${v(mid)} ${v(floor-top*k)}V${v(floor-bottom*k)}"/>`:"");
      else{
        out.push(rect(kind==="open"?"opening":"leaf",a,b,0,top));
        if(kind==="double"||kind==="sliding")out.push(line(`M${v(mid)} ${v(floor-top*k)}V${floor}`));
        const hinge=kind==="single"&&frame.u(doorLeaves(room,d)[0].hinge),knobs=kind==="single"?[hinge<(a+b)/2?b-4:a+4]:kind==="double"?[(a+b)/2-3,(a+b)/2+3]:[];
        out.push(...knobs.map(u=>`<circle class="knob" cx="${v(x+u*k)}" cy="${v(floor-Math.min(38,top*.48)*k)}" r="2.2"/>`));
      }
    }
    for(const {a,b,top} of parts.filter(p=>p.kind==="counter"))out.push(rect("cabinet",a,b,0,top),rect("worktop",a,b,top-1.6,top));
    for(const {a,b,high} of spans)if(high<s.ceiling)out.push(high?rect("cap",a,b,high-2,high):"",`<path class="line air" d="M${v(x+a*k)} ${v(ceilingAt)}H${v(x+b*k)}"/>`);
    out.push(line(`M${v(x)} ${floor}${spans.map(({b,high})=>`V${v(floor-high*k)}H${v(x+b*k)}`).join("")}V${floor}`));
    if(mode==="room")for(const {a} of pieces.slice(1))out.push(`<path class="seam" d="M${v(x+a*k)} ${floor}V${v(ceilingAt)}"/>`);
    // A light on the wall is on its own, and looks like a light here too.
    const marks=boxes.map(b=>{const unit=kindOf(b.row[0].p)==="light"?b.row[0]:{rows:[b.row],front:true};return {...b,unit,mark:markOf(unit,{x:x+b.u*k,y:floor-b.height*k},1)};}),own=mode==="room"?undefined:marks.find(b=>b.row.some(e=>e.key===pick));
    if(own){
      const {mark}=own,side=mark.x+mark.w/2+58>x+length*k&&mark.x-mark.w/2-58>x?-1:1,lx=mark.x+side*(mark.w/2+13),text=highText(own.row,own.height);
      if(drag?.moved)out.push(`<path class="guide" d="M${v(x)} ${v(mark.y)}H${v(x+length*k)}M${v(mark.x)} ${v(ceilingAt)}V${floor}"/>`);
      out.push(`<path class="measure" d="M${v(lx)} ${v(mark.y)}V${floor}M${v(lx-4)} ${v(mark.y)}h8M${v(lx-4)} ${floor}h8"/><g class="tall" transform="translate(${v(lx+side*24)} ${v(Math.min(floor-12,(mark.y+floor)/2))})"><rect x="-21" y="-11" width="42" height="22" rx="7"/><text>${text}</text></g>`);
    }
    const state=e=>e.key===pick?" picked":"",order=[...marks].sort((a,b)=>(a===own)-(b===own));
    for(const b of order){
      const held=b===own?b.row.map(e=>e.key):null;
      if(held)held.picked=pick;
      const look=mode==="room"?()=>" faded":b===own?state:()=>"";
      out.push(b.unit.rows?gangMarkup(b.mark,b.unit,look,[],held):(mode==="room"?"":glowOf(b.unit,b.mark,b===own))+markMarkup(b.mark,b.unit,look(b.unit)));
    }
    if(wallView.cut!==null){
      const cut=wallView.cut,{a,b}=pieceAt(now,cut),at=v(x+cut*k),low=v(floor+17),mid=v((ceilingAt+floor)/2);
      out.push(`<path class="cut" d="M${at} ${v(ceilingAt-10)}V${floor+7}"/><circle class="hold cut-hold" cx="${at}" cy="${mid}" r="15"/><path class="hold-arrow" d="M${at-3.5} ${mid-4.5}l-4.5 4.5 4.5 4.5M${at+3.5} ${mid-4.5}l4.5 4.5-4.5 4.5"/>`);
      for(const [from,to] of [[a,cut],[cut,b]]){
        const text=feet(Math.round(to-from)),wide=text.length*3.6+9,c=v(x+(from+to)/2*k);
        out.push(`<path class="measure" d="M${v(x+from*k+3)} ${low}H${v(x+to*k-3)}"/><g class="tall" transform="translate(${c} ${low})"><rect x="${-wide}" y="-11" width="${wide*2}" height="22" rx="7"/><text>${text}</text></g>`);
      }
    }
    const y=high=>v(floor-high*k),hold=(mid,high)=>readonly?"":`<circle class="hold" cx="${mid}" cy="${y(high)}" r="9"/><path class="hold-arrow" d="M${mid-3} ${y(high)-1.6}l3-3 3 3M${mid-3} ${y(high)+1.6}l3 3 3-3"/>`;
    if(mode==="room"&&!chosen&&wallView.cut===null)for(const piece of pieces){
      const {top,item}=piece,at=handleAt(now,piece),mid=v(x+at*k),moving=drag?.moved&&drag.piece===item.id;
      if(at===null)continue;
      if(moving)out.push(`<path class="guide" d="M${v(x)} ${y(top)}H${v(x+length*k)}"/>`,`<g class="tall" transform="translate(${mid+38} ${y(top)})"><rect x="-22" y="-11" width="44" height="22" rx="7"/><text>${top}″</text></g>`);
      out.push(hold(mid,top));
    }
    if(chosen){
      const {a,b,top,bottom,item}=chosen,mid=v(x+((chosen.kind==="wall"?handleAt(now,chosen):null)??(a+b)/2)*k),windowed=chosen.kind==="door"&&doorKind(item)==="window";
      out.push(`<rect class="chosen" x="${v(x+a*k)}" y="${y(top)}" width="${v((b-a)*k)}" height="${v((top-bottom)*k)}"/>`);
      const side=x+b*k+52>x+length*k&&x+a*k-52>x?-1:1,edge=x+(side>0?b:a)*k;
      for(const [name,high,set] of [["top",top,item.top],...(windowed?[["bottom",bottom,item.bottom]]:[])]){
        const moving=drag?.moved&&(drag.edge===name||drag.edge==="both");
        if(moving)out.push(`<path class="guide" d="M${v(x)} ${y(high)}H${v(x+length*k)}"/>`);
        out.push(`<path class="measure" d="M${v(edge)} ${y(high)}h${side*12}"/><g class="tall" transform="translate(${v(edge+side*34)} ${y(high)})"><rect x="-22" y="-11" width="44" height="22" rx="7"/><text>${set===undefined?"~":""}${high}″</text></g>`,
          hold(mid,high));
      }
    }
    if(drag?.hint&&own){const wide=drag.hint.length*3.2+15;out.push(hintMarkup(Math.max(wide,Math.min(w-wide,own.mark.x)),Math.max(18,own.mark.y-own.mark.h/2-24),drag.hint));}
    Object.assign(wallView,{marks,at:s});
    return {...s,body:out.join("")};
  }
  // A small plan with this wall lit up and an arrow for where someone stands to see it.
  function drawWhere({room,wall}) {
    const b=boundsOf(cornersOf(room)),k=Math.max(b.w/58,b.h/40,1),{n}=wallFrame(room,wall,wallView.away),c=alongWall(wall,wallLength(wall)/2),v=n=>+n.toFixed(1),pad=13*k;
    const at={x:c.x+n.x*8.5*k,y:c.y+n.y*8.5*k},turn=v(Math.atan2(-n.y,-n.x)*180/Math.PI+90);
    const svg=el("wallWhere");
    Object.assign(svg.style,{width:(b.w+pad*2)/k+"px",height:(b.h+pad*2)/k+"px"});
    svg.setAttribute("viewBox",[b.x-pad,b.y-pad,b.w+pad*2,b.h+pad*2].map(v).join(" "));
    svg.innerHTML=`${wallLines(room).map(line=>`<path class="walls" stroke-width="${v(1.6*k)}" d="M${line.map(p=>v(p.x)+" "+v(p.y)).join("L")}"/>`).join("")}
      <path class="here" stroke-width="${v(3.6*k)}" d="M${wallEnds(wall).map(p=>v(p.x)+" "+v(p.y)).join("L")}"/><path class="you" transform="translate(${v(at.x)} ${v(at.y)}) scale(${v(k)}) rotate(${turn})" d="M0-5.4 5 4.4 0 2-5 4.4z"/>`;
  }
  function drawWall() {
    const now=wallNow(),canvas=el("wallCanvas"),stage=el("wallScroll"),{w,h,k,x,body}=wallMarkup(now);
    Object.assign(canvas.style,{width:w+"px",height:h+"px"});canvas.setAttribute("viewBox",`0 0 ${w} ${h}`);
    canvas.innerHTML=body;
    if(wallView.scroll===null){
      // A long wall opens at what was picked, or at its middle.
      const picked=wallItem();
      stage.scrollLeft=picked?x+picked.u*k-stage.clientWidth/2:(w-stage.clientWidth)/2;
      wallView.scroll=true;
    }
  }
  // A height with buttons for an inch less and an inch more.
  function heightRow(label,field,value,set,attributes,words,usual="Usual height") {
    const step=(by,name,d)=>`<button class="icon-btn" data-wall-by="${by}"${field?` data-of="${field}"`:""} aria-label="${field?label+": ":""}${name}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg></button>`;
    return `<div class="wall-row"><span>${label}</span>${step(-1,field?"lower":"Lower","M5 12h14")}<label><input ${attributes} inputmode="numeric" autocomplete="off" aria-label="${words}" value="${value}">in</label>${step(1,field?"higher":"Higher","M5 12h14M12 5v14")}${set?"":`<small>${usual}</small>`}</div>`;
  }
  const WALL_HEIGHTS = [["Banister 36″",36],["Half wall 42″",42],["To the ceiling",0]];
  function wallRows({item,top},more="") {
    const low=isLow(wallNow().room,item);
    return heightRow("Wall","wall",top,low,'data-part-field="wall"',"Height of the wall in inches from the floor","Up to the ceiling")+
      `<div class="wall-row">${WALL_HEIGHTS.map(([name,high])=>`<button class="button" data-wall-set="${high}" aria-pressed="${high?low&&top===high:!low}">${name}</button>`).join("")}</div>`+(more?`<div class="wall-row">${more}</div>`:"");
  }
  // Where the room on the other side has this wall differently.
  function unlikeRows({room,run}) {
    return home().role==="viewer"||!run.length?"":unlike(room,run).map(o=>`<div class="wall-unlike"><p><b>${escapeHTML(o.name)}</b> has the other side of this wall, and it isn’t the same there.</p><button class="button" data-wall-match="${o.id}">Make ${escapeHTML(o.name)} match this side</button></div>`).join("");
  }
  // Heights of the room itself: of a window, door or counter, of the wall, or of the ceiling.
  function partSheet() {
    const now=wallNow(),part=wallPart(now),{room}=now,pieces=wallPieces(now),i=pieces.findIndex(p=>p.item===part?.item);
    if(wallView.cut!==null)return `<div class="plan-chosen"><div><h3>Split this wall</h3><p>Drag the line to where the height changes.</p></div></div>
      ${heightRow("From the left","cut",wallView.cut,true,'data-part-field="cut"',"Inches from the left end of the wall")}
      <div class="wall-row"><button class="button primary" data-wall-act="split">Split here</button><button class="button" data-wall-act="uncut">Cancel</button></div>`;
    const cut=(part?part.b-part.a:Math.max(...pieces.map(p=>p.b-p.a)))>=24?'<button class="button" data-wall-act="cut">Split wall</button>':"";
    const field=(label,name,value,set,usual)=>heightRow(label,name,value,set!==undefined,`data-part-field="${name}"`,`${label} in inches from the floor`,usual);
    if(!part)return `${unlikeRows(now)}<p>${wallParts(now).length?"Tap a window, door or counter to change its height. ":""}${pieces.length>1?"Tap a part of the wall to change that part, for a half wall or a banister.":"Drag the top of the wall down for a half wall or a banister. If only a part of it is lower, split it first."}</p>${pieces.length>1?"":wallRows(pieces[0],cut)}${field("Ceiling","ceiling",ceilingOf(room),room.ceiling)}`;
    if(part.kind==="wall")return `${unlikeRows(now)}<div class="plan-chosen"><div><h3>This part of the wall</h3><p>${feet(Math.round(wallLength(part.item)))} long. Drag its top edge, or enter the height.</p></div><button class="button" data-wall-act="unpick">Done</button></div>${wallRows(part,cut+(pieces[i-1]?'<button class="button" data-wall-act="merge-left">Join with the left part</button>':"")+(pieces[i+1]?'<button class="button" data-wall-act="merge-right">Join with the right part</button>':""))}`;
    const {item,top,bottom,a,b}=part,name=partName(part),windowed=name==="Window",set=item.top!==undefined||item.bottom!==undefined,whole=item.open?isLow(room,room.walls.find(w=>w.id===item.wall))?"Up to the top of the wall":"Up to the ceiling":undefined;
    return `${unlikeRows(now)}<div class="plan-chosen"><div><h3>${name}</h3><p>${Math.round(b-a)}″ wide. Drag ${windowed?"its top or bottom edge":"its top edge"}, or enter the height.</p></div><button class="button" data-wall-act="unpick">Done</button></div>
      ${field(windowed?"Top":"Height","top",top,item.top,whole)}${windowed?field("Bottom","bottom",bottom,item.bottom):""}
      ${set?'<div class="wall-row"><button class="button" data-wall-act="usual">${whole||"Use the usual height"}</button></div>':""}`;
  }
  // Keep it on the wall, with its top above its bottom.
  const partLimit = ({room,run},{kind,item}) => kind==="door"?wallTop(room,run.find(w=>w.id===item.wall)):ceilingOf(room);
  function setPart(part,edge,value,ceiling=partLimit(wallNow(),part)) {
    const {item}=part,windowed=partName(part)==="Window",whole=(v,low,high)=>Math.round(Math.max(low,Math.min(Math.max(low,high),v)));
    if(edge==="bottom")item.bottom=whole(value,0,part.top-6);
    else item.top=whole(value,windowed?part.bottom+6:6,ceiling);
    if(item.open&&item.top>=ceiling)delete item.top;
  }
  // What a wall can't be lower than: its doors and windows, and what was measured on it.
  function needsOf(plan,wall,on=()=>true) {
    const doors=plan.doors.filter(d=>d.wall===wall.id&&!(d.open&&!(d.top<ceilingOf(plan)))&&on(alongWall(wall,d.at))).map(d=>{const {top}=spanOf(d);return {high:top,why:`The ${partName({kind:"door",item:d}).toLowerCase()} in this wall reaches ${top}″, so the wall can’t be lower.`};});
    const measured=[false,true].flatMap(away=>onSide(plan,wall,away,roomEntries(plan.name))).filter(({row,at})=>isSet(row)&&on(at));
    return [...doors,...measured.map(({row,height})=>({high:height+2,why:`${pointName(row[0].p,true)} is ${height}″ high on this wall. Lower it first.`}))];
  }
  // The same goes for the other side, in the room it shares this wall with. Says what is in the way.
  function setWallTop({room},wall,value,strict=false) {
    const needs=[{high:12},...needsOf(room,wall)];
    for(const s of sharedWalls(room.id)){
      const part=s.parts.find(p=>p.id===wall.id);
      if(part)for(const other of otherSide(s).parts)needs.push(...needsOf(s.plan,other.wall,p=>s.v(p)>part.a&&s.v(p)<part.b));
    }
    const least=needs.sort((a,b)=>b.high-a.high)[0],top=Math.round(Math.max(least.high,value));
    // A finger stops there. A height that was entered or chosen is refused.
    if(strict&&value<least.high&&least.why)return least.why;
    if(top<ceilingOf(room))wall.top=top;else delete wall.top;
    return value<least.high?least.why||"":"";
  }
  function changePart(field,read) {
    let why="";
    changeWall(now=>{
      const {room}=now,part=wallPart(now),pieces=wallPieces(now),piece=part?.kind==="wall"?part:pieces.length===1&&pieces[0];
      if(field==="wall"){
        if(piece)why=setWallTop(now,piece.item,read(piece.top)??Infinity,true);
      }else if(field==="ceiling"){
        const least=Math.max(48,...wallParts(now).filter(p=>p.item.top||!p.item.open).map(p=>p.top)),next=read(ceilingOf(room));
        if(next===undefined)delete room.ceiling;else room.ceiling=Math.round(Math.max(least,Math.min(HIGHEST,next)));
      }else if(part){
        const next=read(part[field]);
        if(next===undefined)delete part.item[field];else setPart(part,field,next);
      }
    });
    if(why)notify(why);
  }
  function wallSheet() {
    const readonly=home().role==="viewer",item=wallItem(),{room,run,entries,boxes}=wallNow();
    if(wallView.mode==="room")return partSheet();
    if(!item){
      const waiting=entries.filter(e=>!e.p.spot);
      return `${unlikeRows({room,run})}<p>${readonly?boxes.length?"Tap one to see what it is.":"Nothing on this side yet.":boxes.length?"Tap one to set its height. Drag to move it, and drop it on a neighbor to share a box.":"Nothing on this side yet. Add something, then drag it into place."}</p>${readonly?"":`<div class="plan-tools wall-add" role="group" aria-label="Add to this wall">${el("planTools").querySelectorAll?[...el("planTools").querySelectorAll("[data-add]")].map(b=>b.outerHTML.replace(" hidden=\"\"","")).join(""):""}</div>
        ${waiting.length?`<h3>Not on the plan yet</h3><div class="plan-tray">${waiting.map(e=>`<button data-add="${e.key}" aria-label="Put ${escapeHTML(pointName(e.p,true))} on this wall"><b class="plus"></b>${plateIcon(e)}${escapeHTML(pointName(e.p,true))}${e.c?.assignment?breakerTag(e.c):""}</button>`).join("")}</div>`:""}`}`;
    }
    const {e,row,height}=item,many=row.length>1,set=isSet(row),most=boxLimit(item),i=row.indexOf(e),near=neighborOf(room,row,entries,1/wallScreen(wallNow()).k),light=kindOf(e.p)==="light";
    const chosen=`<div class="plan-chosen">${plateIcon(e)}<div><h3>${escapeHTML(pointName(e.p,true))}</h3><p>${escapeHTML(planCircuit(e))}${many?` · ${row.length}-gang box`:""}</p></div><button class="button" data-wall-act="edit">${readonly?"Details":editLabel(e.p)}</button></div>`;
    if(readonly)return chosen+`<p>${set?`${height}″ from the floor to its middle.`:"Its height hasn’t been measured."}</p>`;
    const arrow=(way,d,off)=>`<button class="icon-btn" data-wall-act="${way}" aria-label="Move ${way}"${off?" disabled":""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg></button>`;
    return `${chosen}${heightRow(many?"Box height":"Height","",height,set,'id="wallHeight"',"Height in inches, from the floor to its middle")}
      ${light?"":`<div class="wall-row">${USUAL_HEIGHTS.filter(([,high])=>high<=most).map(([name,high])=>`<button class="button" data-wall-to="${high}" aria-pressed="${set&&height===high}">${name} ${high}″</button>`).join("")}</div>`}
      ${many?`<div class="wall-row"><span>Place in box</span>${arrow("left","m15 5-7 7 7 7",!i)}${arrow("right","m9 5 7 7-7 7",i===row.length-1)}<button class="button" data-wall-act="out">Take out</button></div>`:""}
      ${near?`<div class="wall-row"><button class="button" data-wall-act="share">Share a box with ${escapeHTML(boxLabel(near.row))}</button></div>`:""}`;
  }
  function renderWall() {
    if(!wallView)return;
    const now=wallNow(),{room,wall}=now,readonly=home().role==="viewer",{from,name,away,history}=wallView;
    // Its room or wall may have been deleted somewhere else.
    if(!wall){el("wallDialog").close();return;}
    if(wallView.pick&&!wallItem())wallView.pick="";
    if(wallView.part&&(!wallPart(now)||wallView.part.kind==="wall"&&now.run.length<2))wallView.part=null;
    el("wallMode").hidden=readonly;
    for(const button of el("wallMode").querySelectorAll("button"))button.setAttribute("aria-pressed",button.dataset.mode===wallView.mode);
    const start=roomPlan(from.name)?.walls.some(w=>w.id===from.wall)?from:{name,wall:wall.id},sides=wallChoices(start.name,start.wall),here={name,wall:wall.id,away};
    if(!sides.some(s=>sameSide(s,here)))sides.push({...here,label:away?"Outside":name});
    wallView.sides=sides;
    el("wallTitle").innerHTML=`${wallName(room,wall,now.run)}<small>${escapeHTML(name)} · ${feet(Math.round(wallLength(wall)))}</small>`;
    el("wallSides").innerHTML=sides.map((s,i)=>`<button data-side="${i}" aria-pressed="${sameSide(s,here)}">${escapeHTML(s.label)}</button>`).join("");
    el("wallUndo").hidden=readonly;
    el("wallUndo").disabled=!history.length;
    drawWhere(now);
    el("wallPanel").innerHTML=wallSheet();
    drawWall();
  }
  const wallPoint = e => {const r=el("wallCanvas").getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};};
  // The plate under a finger, with a little extra around it.
  function wallHit(p) {
    const near=(wallView?.mode==="room"?[]:wallView?.marks||[]).map(b=>({b,...cellAt(b.unit,b.mark,p)})).filter(s=>s.missed<=9).sort((a,b)=>a.missed-b.missed||a.d-b.d)[0];
    return near?{key:near.e.key,box:near.b}:null;
  }
  // What a finger is on while heights of the room are changed: an edge of what is selected, all of it, or something else.
  function partHit(p) {
    if(wallView?.mode!=="room"||!wallView.at)return null;
    if(wallView.cut!==null)return Math.abs(p.x-wallView.at.x-wallView.cut*wallView.at.k)<=26?{edge:"cut"}:null;
    const {k,x,floor}=wallView.at,now=wallNow(),own=wallPart(now),on=(part,slack)=>p.x>=x+part.a*k-slack&&p.x<=x+part.b*k+slack&&p.y>=floor-part.top*k-slack&&p.y<=floor-part.bottom*k+slack;
    if(own&&on(own,22)&&home().role!=="viewer"){
      const windowed=partName(own)==="Window",edges=[["top",own.top],...(windowed?[["bottom",own.bottom]]:[])].map(([edge,high])=>({edge,d:Math.abs(p.y-floor+high*k)})).sort((a,b)=>a.d-b.d);
      const reach=windowed?Math.min(24,Math.max(12,(own.top-own.bottom)*k/3)):24;
      if(edges[0].d<=reach)return {part:own,edge:edges[0].edge};
      if(windowed&&on(own,0))return {part:own,edge:"both"};
    }
    // The top of the wall itself, by its handle.
    const pieces=wallPieces(now),top=(!own||own.kind==="wall")&&home().role!=="viewer"&&pieces.find(piece=>{const at=handleAt(now,piece);return at!==null&&Math.hypot(p.x-x-at*k,p.y-floor+piece.top*k)<=20;});
    if(top)return {part:top,edge:"top"};
    const part=partUnder(p);
    return part?{part}:null;
  }
  function partUnder(p) {
    const {k,x,floor}=wallView.at,now=wallNow(),on=(part,slack)=>p.x>=x+part.a*k-slack&&p.x<=x+part.b*k+slack&&p.y>=floor-part.top*k-slack&&p.y<=floor-part.bottom*k+slack;
    return wallParts(now).reverse().find(part=>on(part,6))||(now.run.length>1?wallPieces(now).find(piece=>on(piece,0)):undefined);
  }
  function wallDown(e) {
    if(!wallView||e.button||!e.isPrimary)return;
    const p=wallPoint(e),hit=wallHit(p),held=partHit(p);
    if(held?.edge){
      if(document.activeElement?.closest?.("#wallPanel"))document.activeElement.blur();
      e.preventDefault();
      el("wallCanvas").setPointerCapture(e.pointerId);
      if(held.edge==="cut"){wallView.drag={id:e.pointerId,at:p,edge:"cut",from:wallView.cut};return;}
      wallView.drag={id:e.pointerId,at:p,edge:held.edge,top:held.part.top,bottom:held.part.bottom,piece:held.part.kind==="wall"?held.part.item.id:0,moved:false,before:wallState()};
      return;
    }
    if(document.activeElement?.closest?.("#wallPanel"))document.activeElement.blur();
    if(!hit){wallView.tap=p;return;}
    e.preventDefault();
    // Leaving a field can draw everything again.
    const now=wallHit(p)||hit;
    if(wallView.pick!==now.key){wallView.pick=now.key;renderWall();}
    if(home().role==="viewer")return;
    el("wallCanvas").setPointerCapture(e.pointerId);
    wallView.drag={id:e.pointerId,at:p,u:now.box.u,height:now.box.height,moved:false,before:wallState(),hint:""};
  }
  // Half as wide as a box is drawn here.
  const halfBox = row => row.length>1?row.length*11.4:13.5;
  // Only up and down. It catches the edges of what else is on this wall, and where it started.
  function dragCut(p) {
    const {drag,at}=wallView,now=wallNow(),{length}=wallFrame(now.room,now.wall,wallView.away),to=Math.max(0,Math.min(length,drag.from+(p.x-drag.at.x)/at.k));
    // It catches the edges of what is on this wall.
    moveCut(wallParts(now).flatMap(o=>[o.a,o.b]).find(u=>Math.abs(u-to)*at.k<6)??to);
    drawWall();
    for(const input of el("wallPanel").querySelectorAll('[data-part-field="cut"]'))input.value=wallView.cut;
  }
  function dragPart(p) {
    const {drag}=wallView,{k}=wallView.at,by=(drag.at.y-p.y)/k;
    if(!drag.moved&&Math.abs(p.y-drag.at.y)<4)return;
    drag.moved=true;
    restorePlan(drag.before);
    const now=wallNow(),close=(value,levels)=>levels.find(v=>Math.abs(v-value)*k<5)??Math.round(value);
    if(drag.piece){
      const {room}=now,own=room.walls.find(w=>w.id===drag.piece),value=close(drag.top+by,[drag.top,ceilingOf(room),...room.walls.filter(w=>w!==own&&isLow(room,w)).map(w=>w.top),...wallParts(now).map(o=>o.top),...WALL_HEIGHTS.map(([,high])=>high)]);
      drag.why=value===drag.top?"":setWallTop(now,own,value);
      drawWall();
      for(const input of el("wallPanel").querySelectorAll('[data-part-field="wall"]'))input.value=wallTop(room,own);
      return;
    }
    const part=wallPart(now),ceiling=partLimit(now,part),others=wallParts(now).filter(o=>o.item!==part.item);
    const levels={top:[drag.top,...others.map(o=>o.top)],bottom:[drag.bottom,...others.filter(o=>o.kind==="counter").map(o=>o.top),...others.filter(o=>partName(o)==="Window").map(o=>o.bottom)]};
    if(drag.edge==="both"){
      const size=drag.top-drag.bottom,top=Math.max(size,Math.min(ceiling,close(drag.top+by,levels.top)));
      if(top!==drag.top)Object.assign(part.item,{top,bottom:top-size});
    }else{
      const value=close(drag[drag.edge]+by,levels[drag.edge]);
      if(value!==drag[drag.edge])setPart(part,drag.edge,value,ceiling);
    }
    drawWall();
    const moved=wallPart();
    for(const input of el("wallPanel").querySelectorAll("[data-part-field]"))input.value=moved[input.dataset.partField];
  }
  function wallMove(e) {
    const drag=wallView?.drag;
    if(!drag||drag.id!==e.pointerId)return;
    if(drag.edge){(drag.edge==="cut"?dragCut:dragPart)(wallPoint(e));return;}
    const p=wallPoint(e),stage=el("wallScroll"),seen=e.clientX-stage.getBoundingClientRect().left;
    if(!drag.moved&&Math.hypot(p.x-drag.at.x,p.y-drag.at.y)<5)return;
    drag.moved=true;
    // At the edge of the screen, a long wall moves along.
    if(seen<34)stage.scrollLeft-=9;else if(seen>stage.clientWidth-34)stage.scrollLeft+=9;
    restorePlan(drag.before);
    const now=wallNow(),{room,wall,entries}=now,{k,length,ceiling}=wallScreen(now),{row}=wallItem(),frame=wallFrame(room,wall,wallView.away),rest=now.boxes.filter(b=>!b.row.includes(b.row.find(e=>row.some(o=>o.key===e.key))));
    let u=drag.u+(p.x-drag.at.x)/k,height=drag.height-(p.y-drag.at.y)/k;
    const wide=halfBox(row),onto=rest.filter(b=>canShare(row,b.row)&&Math.abs(b.u-u)*k<halfBox(b.row)+4&&Math.abs(b.height-height)*k<24).sort((a,b)=>Math.abs(a.u-u)-Math.abs(b.u-u))[0];
    drag.hint="";
    if(onto){
      const mine=row.map(e=>e.key);
      share(entries.filter(e=>mine.includes(e.key)).sort((a,b)=>mine.indexOf(a.key)-mine.indexOf(b.key)),onto.row,Math.max(0,Math.min(onto.row.length,Math.round((u-onto.u)*k/27+onto.row.length/2))));
      drag.hint="Let go to share a box";
    }else{
      const close=(list,value,reach)=>list.find(v=>Math.abs(v-value)*k<reach)??value;
      u=close([drag.u,...rest.map(b=>b.u)],u,6);
      height=close([drag.height,...rest.map(b=>b.height),...USUAL_HEIGHTS.map(([,high])=>high)],height,5);
      const edge=Math.min(length/2,Math.max(2,Math.min(wide/k,6))),spot=frame.place(Math.max(edge,Math.min(length-edge,Math.round(u))));
      for(const {p} of row)p.spot={...p.spot,x:Math.round(spot.x),y:Math.round(spot.y)};
      const {item}=pieceAt(now,u);
      height=Math.round(Math.max(2,Math.min(isLow(room,item)?item.top-2:ceiling-3,height)));
      // Moved only sideways, a height nobody measured stays that way.
      if(height!==drag.height)setHeight(row,height);
    }
    drawWall();
  }
  function wallUp(e) {
    const {drag,tap}=wallView||{};
    if(tap){
      const p=wallPoint(e);
      wallView.tap=null;
      if(Math.hypot(p.x-tap.x,p.y-tap.y)>=8)return;
      if(wallView.cut!==null){moveCut((p.x-wallView.at.x)/wallView.at.k);renderWall();return;}
      const part=partHit(p)?.part;
      if(part||wallView.pick||wallView.part){Object.assign(wallView,{pick:"",part:part?{kind:part.kind,id:part.item.id}:null});renderWall();}
      return;
    }
    if(!drag||drag.id!==e.pointerId)return;
    wallView.drag=null;
    if(drag.moved)keepWall(drag.before);
    else if(drag.piece){
      // Only tapped, so it is about what is there.
      const part=partUnder(wallPoint(e));
      wallView.part=part?{kind:part.kind,id:part.item.id}:null;
    }
    renderWall();
    if(drag.why)notify(drag.why);
  }
  function cancelWallDrag() {
    const {drag}=wallView||{};
    if(!wallView)return;
    wallView.tap=null;
    if(!drag)return;
    wallView.drag=null;
    if(drag.edge==="cut")wallView.cut=drag.from;
    if(drag.moved)restorePlan(drag.before);
    renderWall();
  }
  // Somewhere free on this wall, as near its middle as possible, and not in a doorway.
  function freeOnWall(now,kind) {
    const {room,wall,boxes}=now,frame=wallFrame(room,wall,wallView.away),{k,length}=wallScreen(now),middle=length/2,doors=room.doors.filter(d=>now.run.some(w=>w.id===d.wall)&&doorKind(d)!=="window").map(d=>doorEnds(room,d).map(frame.u).sort((a,b)=>a-b));
    const height=u=>{const p=frame.place(u);return heightOf(room,[{p:{kind,spot:p}}],{...p,wall:pieceAt(now,u).item,n:frame.n});};
    const clear=u=>boxes.every(b=>Math.abs(b.u-u)*k>halfBox(b.row)+20||Math.abs(b.height-height(u))*k>46)&&!doors.some(([a,b])=>u>a-3&&u<b+3);
    const tries=Array.from({length:Math.floor(length/6)+1},(_,i)=>middle+(i%2?1:-1)*Math.ceil(i/2)*3).filter(u=>u>=4&&u<=length-4);
    const p=frame.place(tries.find(clear)??middle),inward=inwardOf(room,wall),{both}=wallSides(room,wall);
    return {x:Math.round(p.x),y:Math.round(p.y),...(both||wallView.away?{face:facing(wallView.away?flipped(inward):inward)}:{})};
  }
  function addToWall(what) {
    if(what==="existing"){openExisting();return;}
    const now=wallNow(),waiting=now.entries.find(e=>e.key===what);
    if(home().role==="viewer")return;
    if(waiting){changeWall(()=>{waiting.p.spot=freeOnWall(now,kindOf(waiting.p));wallView.pick=waiting.key;});return;}
    const before=wallState(),made=newPoint({kind:what},wallView.name,freeOnWall(now,what));
    if(!made)return;
    wallView.history.push({...before,made});
    if(planView)planView.history=[];
    wallView.pick=made;
    renderAll();
  }
  function wallAction(action) {
    if(action==="unpick"){wallView.part=null;renderWall();return;}
    if(action==="cut"){startCut();return;}
    if(action==="uncut"){wallView.cut=null;renderWall();return;}
    if(action==="split"){splitWall();return;}
    if(action==="merge-left"||action==="merge-right"){unsplitWall(action==="merge-left"?-1:1);return;}
    if(action==="usual"){changeWall(now=>{const {item}=wallPart(now);delete item.top;delete item.bottom;});return;}
    const item=wallItem();
    if(!item)return;
    const {e,row}=item,i=row.indexOf(e);
    if(action==="edit"){
      if(e.panel!==state)choosePanel(e.panel.id);
      editPoint(e.p);
    }else if(action==="out")changeWall(({room})=>takeOut(room,e,30/wallScreen(wallNow()).k));
    else if(action==="share")changeWall(({room,entries})=>{const near=neighborOf(room,row,entries,1/wallScreen(wallNow()).k);if(near)share(row,near.row,near.before?0:near.row.length);});
    else if(action==="left"||action==="right")changeWall(()=>{
      const j=i+(action==="left"?-1:1);
      if(row[j])[e.p.box,row[j].p.box]=[row[j].p.box,e.p.box];
    });
  }
  // On a half wall, a box has to end below its top.
  const boxLimit = ({at}) => {const {room}=wallNow();return isLow(room,at.wall)?at.wall.top-2:HIGHEST;};
  // Nothing in the field means it hasn't been measured, so the usual height is back.
  function typeHeight(text) {
    const height=Math.round(Number(text));
    if(text&&!(height>=1&&height<=HIGHEST)){notify("Enter a height from 1 to 240 inches, measured from the floor.");renderWall();return;}
    const on=wallItem();
    if(on&&text&&height>boxLimit(on)){notify(`This wall is only ${on.at.wall.top}″ high here.`);renderWall();return;}
    changeWall(()=>{const item=wallItem();if(item&&!(height===item.height&&!isSet(item.row)&&text))setHeight(item.row,text?height:0);});
  }
  function wireWall() {
    const dialog=el("wallDialog"),canvas=el("wallCanvas");
    el("wallUndo").onclick=undoWall;
    el("wallLeft").onclick=()=>turnWall(-1);
    el("wallRight").onclick=()=>turnWall(1);
    el("wallSides").onclick=e=>{const side=e.target.closest("[data-side]")?.dataset.side;if(side)lookAt(wallView.sides[side]);};
    el("wallPanel").onclick=e=>{
      const {add,wallAct,wallBy,wallTo,wallSet,wallMatch,of}=e.target.closest("button")?.dataset||{};
      if(add)addToWall(add);
      else if(wallMatch)matchSide(Number(wallMatch));
      else if(of==="cut"){moveCut(wallView.cut+Number(wallBy));renderWall();}
      else if(of)changePart(of,value=>value+Number(wallBy));
      else if(wallSet)changePart("wall",()=>Number(wallSet)||undefined);
      else if(wallAct)wallAction(wallAct);
      else if(wallBy||wallTo)changeWall(()=>{const item=wallItem();if(item)setHeight(item.row,wallTo?Number(wallTo):Math.max(1,Math.min(boxLimit(item),item.height+Number(wallBy))));});
    };
    el("wallMode").onclick=e=>{
      const mode=e.target.closest("button")?.dataset.mode;
      if(mode&&mode!==wallView.mode){Object.assign(wallView,{mode,pick:"",part:null,cut:null});renderWall();}
    };
    el("wallPanel").onchange=e=>{
      const {partField}=e.target.dataset,text=e.target.value.trim(),height=Math.round(Number(text));
      if(e.target.id==="wallHeight")typeHeight(text);
      else if(partField==="cut"){if(Number.isFinite(height)&&text)moveCut(height);renderWall();}
      else if(partField){
        // Empty means it hasn't been measured, so the usual height is back.
        if(text&&!(height>=0&&height<=HIGHEST)){notify("Enter a height from 0 to 240 inches, measured from the floor.");renderWall();return;}
        changePart(partField,value=>!text?undefined:height);
      }
    };
    el("wallPanel").onkeydown=e=>{if(e.key==="Enter"&&e.target.matches("input"))e.target.blur();};
    canvas.onpointerdown=wallDown;
    canvas.onpointermove=wallMove;
    canvas.onpointerup=wallUp;
    canvas.onpointercancel=cancelWallDrag;
    // A finger on a plate moves the plate. Anywhere else it scrolls a long wall.
    canvas.addEventListener("touchstart",e=>{if(e.cancelable&&e.touches.length===1&&home().role!=="viewer"&&(wallHit(wallPoint(e.touches[0]))||partHit(wallPoint(e.touches[0]))?.edge))e.preventDefault();},{passive:false});
    dialog.onkeydown=e=>{
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z"&&!e.target.matches("input")){e.preventDefault();undoWall();}
    };
    dialog.oncancel=e=>{
      if(e.target!==dialog||!wallView?.drag&&!wallView?.pick&&!wallView?.part&&(wallView?.cut??null)===null)return;
      e.preventDefault();
      if(wallView.drag)cancelWallDrag();else{Object.assign(wallView,{pick:"",part:null,cut:null});renderWall();}
    };
    // Back on the map, the wall someone looked at is the one that is lit.
    dialog.onclose=e=>{
      if(e.target!==dialog||!wallView)return;
      const {name,away,mode,part}=wallView,wall=part?.kind==="wall"?part.id:wallView.wall;
      wallView=null;
      if(!planView)return;
      // Someone who switched to the other kind of change goes on with that on the map.
      if(planView.edit&&planView.edit!==mode)Object.assign(planView,{edit:mode,tool:"move",pick:null,added:""});
      if(roomPlan(name)?.walls.some(w=>w.id===wall)){
        if(normalizedName(planView.name)!==normalizedName(name))Object.assign(planView,{name,edit:"",tool:"move",history:[],box:null,zoomed:false});
        if(!planView.edit)planView.pick={kind:"wall",id:wall,away};
      }
      renderPlan();
    };
    new ResizeObserver(()=>{if(wallView&&!wallView.drag){wallView.scroll=null;drawWall();}}).observe(el("wallScroll"));
  }
  function openRoomForm(name="") {
    if(home().role==="viewer")return;
    roomOptions();
    el("roomFormTitle").textContent=name?`Draw ${name}`:"Add a room";
    el("roomName").value=name;
    el("roomNameField").hidden=!!name;
    el("roomError").textContent="";
    if(!name)toType(el("roomDialog"));
    el("roomDialog").showModal();
    el(name?"roomDialog":"roomName").focus({preventScroll:true});
  }
  function saveRoomForm(event) {
    event.preventDefault();
    if(home().role==="viewer")return;
    const error=message=>el("roomError").textContent=message;
    const name=el("roomName").value.trim(),shape=el("roomForm").querySelector('[name="roomShape"]:checked').value;
    const size=id=>Math.round(Number(el(id).value||0)*12);
    if(!name)return error("Name the room first.");
    if(roomPlan(name))return error("That room already has a plan. Open it to make changes.");
    if((home().rooms||[]).length>=200)return error("A home can have up to 200 room plans.");
    const w=size("roomWidth"),h=size("roomDepth");
    if(shape!=="blank"&&!(w>=36&&h>=36&&w<=PLAN_LIMIT&&h<=PLAN_LIMIT))return error("Enter a width and depth from 3 to 200 feet.");
    home().rooms=[...(home().rooms||[]),{id:nextPlanId(home().rooms||[]),name,walls:shapeWalls(shape,w,h),doors:[],counters:[]}];
    el("roomDialog").close();
    if(!el("planDialog").open)openRoom(name);
    planView.edit="room";planView.tool=shape==="blank"?"wall":"move";
    renderAll();
  }
  // Whole house. Each floor keeps where its rooms sit and which walls or corners they share.
  // Sizes are worked out from those matches every time, so room plans keep their own measurements.
  const FLOOR_LIMIT = 20000;
  const planById = id => (home().rooms||[]).find(r=>r.id===id);
  const turned = (p,turn) => [p,{x:-p.y,y:p.x},{x:-p.x,y:-p.y},{x:p.y,y:-p.x}][turn&3];
  const ordinal = n => n+(n%100>10&&n%100<14?"th":["th","st","nd","rd"][n%10]||"th");
  const cornersOf = room => room.walls.length?room.walls.flatMap(wallEnds):room.counters.flatMap(boxCorners);
  function boundsOf(points) {
    if(!points.length)return {x:0,y:0,w:120,h:120};
    const xs=points.map(p=>p.x),ys=points.map(p=>p.y),x=Math.min(...xs),y=Math.min(...ys);
    return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y};
  }
  function insideOutline(p,outline) {
    let inside=false;
    outline.forEach((a,i)=>{
      const b=outline.at(i-1);
      if((a.y>p.y)!==(b.y>p.y)&&p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)inside=!inside;
    });
    return inside;
  }
  // The direction from a wall into its room.
  const inwardOf = (room,wall) => wallSides(room,wall).n;
  function wallSides(room,wall) {
    const length=wallLength(wall)||1,n={x:-(wall.y2-wall.y1)/length,y:(wall.x2-wall.x1)/length};
    const c=alongWall(wall,length/2),outline=floorOutline(room),box=boundsOf(cornersOf(room));
    const [front,back]=[3,-3].map(side=>insideOutline({x:c.x+n.x*side,y:c.y+n.y*side},outline));
    const keep=front!==back?front:(box.x+box.w/2-c.x)*n.x+(box.y+box.h/2-c.y)*n.y>=0;
    return {n:keep?n:flipped(n),both:front===back};
  }
  // The coordinates two rooms have in common, on each axis of the floor.
  function joinEnds(floor,join) {
    const ends=(id,wall)=>wallEnds(planById(id).walls.find(w=>w.id===wall)).map(p=>turned(p,floor.rooms.find(r=>r.room===id).turn));
    return [ends(join.a,join.aw),ends(join.b,join.bw)];
  }
  // Whether two walls were drawn in opposite directions.
  const opposed = ([p,q],[r,s]) => (q.x-p.x)*(s.x-r.x)+(q.y-p.y)*(s.y-r.y)<0;
  function joinPins(floor,join) {
    const [a,b]=joinEnds(floor,join);
    if(join.kind==="corner")return {x:[[a[join.ae].x,b[join.be].x]],y:[[a[join.ae].y,b[join.be].y]]};
    if(opposed(a,b))b.reverse();
    const pins={x:[0,1].map(i=>[a[i].x,b[i].x]),y:[0,1].map(i=>[a[i].y,b[i].y])};
    if(join.kind==="line")pins[a[0].y===a[1].y?"x":"y"]=[];
    return pins;
  }
  // Every room tied to this one, on one axis or on either.
  function linkedRooms(floor,id,axis="") {
    const found=new Set([id]);
    for(const room of found)for(const j of floor.joins){
      if(j.a!==room&&j.b!==room||axis&&!joinPins(floor,j)[axis].length)continue;
      found.add(j.a);found.add(j.b);
    }
    return found;
  }
  // Least squares along one axis: shared points meet, and rooms otherwise keep their drawn size and place.
  function fitAxis(rooms,pins) {
    const n=rooms.length*2,m=Array.from({length:n},()=>new Array(n+1).fill(0));
    const add=(terms,value,weight)=>{for(const [i,u] of terms){for(const [j,v] of terms)m[i][j]+=u*v*weight;m[i][n]+=u*value*weight;}};
    rooms.forEach((r,i)=>{
      const size=Math.max(24,r.size);
      add([[2*i,1]],r.at,.0004);
      add([[2*i+1,size]],size,1);
    });
    for(const {a,p,b,q} of pins){
      const i=rooms.findIndex(r=>r.id===a),j=rooms.findIndex(r=>r.id===b);
      add([[2*i,1],[2*i+1,p-rooms[i].mid],[2*j,-1],[2*j+1,rooms[j].mid-q]],0,2500);
    }
    for(let c=0;c<n;c++){
      let best=c;
      for(let r=c+1;r<n;r++)if(Math.abs(m[r][c])>Math.abs(m[best][c]))best=r;
      [m[c],m[best]]=[m[best],m[c]];
      for(let r=0;r<n;r++){
        const k=r===c?0:m[r][c]/m[c][c];
        if(k)for(let j=c;j<=n;j++)m[r][j]-=k*m[c][j];
      }
    }
    return rooms.map((r,i)=>({id:r.id,mid:r.mid,at:m[2*i][n]/m[2*i][2*i],scale:m[2*i+1][n]/m[2*i+1][2*i+1]}));
  }
  function fitFloor(floor) {
    const fits=new Map(floor.rooms.map(r=>[r.room,{turn:r.turn,box:boundsOf(cornersOf(planById(r.room)).map(p=>turned(p,r.turn)))}]));
    const pins=floor.joins.map(join=>({join,...joinPins(floor,join)}));
    for(const [axis,size] of [["x","w"],["y","h"]]){
      const left=new Set(fits.keys());
      for(const id of left){
        const group=linkedRooms(floor,id,axis);
        for(const other of group)left.delete(other);
        const rooms=[...group].map(id=>{const {box}=fits.get(id);return {id,at:floor.rooms.find(r=>r.room===id)[axis],mid:box[axis]+box[size]/2,size:box[size]};});
        const shared=pins.filter(p=>group.has(p.join.a)).flatMap(p=>p[axis].map(([a,b])=>({a:p.join.a,p:a,b:p.join.b,q:b})));
        for(const fit of fitAxis(rooms,shared))fits.get(fit.id)[axis]=fit;
      }
    }
    return fits;
  }
  function toFloor(fit,p) {
    const q=turned(p,fit.turn);
    return {x:fit.x.at+fit.x.scale*(q.x-fit.x.mid),y:fit.y.at+fit.y.scale*(q.y-fit.y.mid)};
  }
  function joinGap(floor,fits,join) {
    const pins=joinPins(floor,join),place=(id,axis,v)=>{const f=fits.get(id)[axis];return f.at+f.scale*(v-f.mid);};
    return Math.max(0,...["x","y"].flatMap(axis=>pins[axis].map(([a,b])=>Math.abs(place(join.a,axis,a)-place(join.b,axis,b)))));
  }
  function placeRoom(plan,fit) {
    const walls=plan.walls.map(w=>{const [a,b]=wallEnds(w).map(p=>toFloor(fit,p));return {id:w.id,x1:a.x,y1:a.y,x2:b.x,y2:b.y,...(w.top?{top:w.top}:{})};});
    return {...plan,walls,
      doors:plan.doors.map(d=>{const i=plan.walls.findIndex(w=>w.id===d.wall),k=wallLength(walls[i])/(wallLength(plan.walls[i])||1);return {...d,at:d.at*k,width:d.width*k,...(d.open?{}:{kind:doorKind(d)})};}),
      counters:plan.counters.map(c=>({id:c.id,...boundsOf([{x:c.x,y:c.y},{x:c.x+c.w,y:c.y+c.h}].map(p=>toFloor(fit,p)))}))};
  }
  function layoutFloor(floor) {
    const fits=fitFloor(floor);
    return {fits,rooms:floor.rooms.map(r=>{const plan=planById(r.room);return {id:r.room,plan,fit:fits.get(r.room),room:placeRoom(plan,fits.get(r.room))};})};
  }
  // Remember where everything ended up, so later changes start from what is on screen.
  function settleFloor(floor) {
    const fits=fitFloor(floor),whole=v=>Math.round(Math.max(-FLOOR_LIMIT,Math.min(FLOOR_LIMIT,v)));
    for(const r of floor.rooms){r.x=whole(fits.get(r.room).x.at);r.y=whole(fits.get(r.room).y.at);}
    return fits;
  }
  function turnRooms(floor,id,turn) {
    const ids=linkedRooms(floor,id),rooms=floor.rooms.filter(r=>ids.has(r.room));
    const cx=rooms.reduce((t,r)=>t+r.x,0)/rooms.length,cy=rooms.reduce((t,r)=>t+r.y,0)/rooms.length;
    for(const r of rooms){
      const p=turned({x:r.x-cx,y:r.y-cy},turn);
      r.x=cx+p.x;r.y=cy+p.y;r.turn=(r.turn+turn)%4;
    }
  }
  // Each side is {room,wall} for a wall, plus end 0 or 1 for a corner. Returns a message if they can't match.
  function addMatch(floor,a,b) {
    const plan=side=>planById(side.room),wall=side=>plan(side).walls.find(w=>w.id===side.wall);
    const together=linkedRooms(floor,a.room).has(b.room);
    const mover=linkedRooms(floor,a.room).size<=linkedRooms(floor,b.room).size?a:b;
    // Walls that lie on each other already are matched right there. Only a gap in between closes.
    const {rooms}=layoutFloor(floor),there=a.end===undefined&&pairOf(wallPairs(floor,rooms),a,b),placed=side=>{const {room}=rooms.find(r=>r.id===side.room);return room.walls.find(w=>w.id===side.wall);};
    let kind="corner";
    if(a.end===undefined){
      const [na,nb]=[a,b].map(side=>turned(inwardOf(plan(side),wall(side)),floor.rooms.find(r=>r.room===side.room).turn));
      // Rooms sit on opposite sides of a wall they share. Rooms already joined may also line up along one side.
      const spin=[0,1,2,3].find(k=>{const n=turned(na,k);return n.x*nb.x+n.y*nb.y<-.98;});
      const straight=wall(a).x1===wall(a).x2||wall(a).y1===wall(a).y2;
      if(spin===undefined||together&&(spin%2||spin&&!straight))return "Those walls run in different directions. Match a corner instead.";
      if(spin&&!together)turnRooms(floor,mover.room,mover===a?spin:4-spin);
      const lengths=[a,b].map(side=>wallLength(wall(side)));
      kind=!straight||!(together&&spin)&&Math.min(...lengths)/Math.max(...lengths)>=.8?"wall":"line";
      if(straight&&there){
        const [p,q]=wallEnds(placed(a)),ends=wallEnds(placed(b));
        if(![[p,q],[q,p]].some(way=>way.every((c,i)=>Math.hypot(c.x-ends[i].x,c.y-ends[i].y)<=6)))kind="line";
      }
    }
    if(!together){
      // A line is as long as the whole wall, also when that has parts of different heights.
      const fits=fitFloor(floor),along=side=>kind==="line"?wallRun(plan(side),wall(side)).wall:wall(side),middle=w=>alongWall(w,wallLength(w)/2);
      const at=side=>toFloor(fits.get(side.room),side.end===undefined?middle(along(side)):wallEnds(wall(side))[side.end]),ids=linkedRooms(floor,mover.room),from=at(mover);
      let to=at(mover===a?b:a);
      if(there&&kind==="line"){const {n}=there.a,by=(to.x-from.x)*n.x+(to.y-from.y)*n.y;to={x:from.x+n.x*by,y:from.y+n.y*by};}
      for(const r of floor.rooms)if(ids.has(r.room)){r.x+=to.x-from.x;r.y+=to.y-from.y;}
    }
    const same=j=>(kind==="corner")===(j.kind==="corner")&&[[a,b],[b,a]].some(([p,q])=>j.a===p.room&&j.aw===p.wall&&j.b===q.room&&j.bw===q.wall&&(kind!=="corner"||j.ae===p.end&&j.be===q.end));
    floor.joins=floor.joins.filter(j=>!same(j));
    floor.joins.push({id:nextPlanId(floor.joins),kind,a:a.room,aw:a.wall,ae:a.end||0,b:b.room,bw:b.wall,be:b.end||0});
    return "";
  }
  // Drop placements and matches whose room or wall no longer exists.
  function assertFloors(floors=[],rooms=[]) {
    const walls=new Map(rooms.map(r=>[r.id,new Set(r.walls.map(w=>w.id))])),ids=new Set(),used=new Set();
    const id=v=>Number.isSafeInteger(v)&&v>0,bad=()=>{throw Error("Invalid floor plan.");};
    if(!Array.isArray(floors)||floors.length>20)bad();
    return floors.map(f=>{
      const name=typeof f?.name==="string"?f.name.trim():"",here=new Set(),joinIds=new Set();
      if(!name||name.length>40||!id(f.id)||ids.has(f.id)||!Array.isArray(f.rooms)||f.rooms.length>200||!Array.isArray(f.joins)||f.joins.length>1000)bad();
      ids.add(f.id);
      const placed=f.rooms.filter(r=>{
        if(!r||!id(r.room)||[r.x,r.y].some(v=>!Number.isInteger(v)||Math.abs(v)>FLOOR_LIMIT)||![0,1,2,3].includes(r.turn))bad();
        if(!walls.has(r.room)||used.has(r.room))return false;
        used.add(r.room);here.add(r.room);
        return true;
      }).map(({room,x,y,turn})=>({room,x,y,turn}));
      const joins=f.joins.filter(j=>{
        if(!j||!id(j.id)||joinIds.has(j.id)||!["wall","line","corner"].includes(j.kind)||![j.a,j.b,j.aw,j.bw].every(id)||![j.ae,j.be].every(v=>v===0||v===1))bad();
        joinIds.add(j.id);
        return j.a!==j.b&&here.has(j.a)&&here.has(j.b)&&walls.get(j.a).has(j.aw)&&walls.get(j.b).has(j.bw);
      }).map(({id,kind,a,aw,ae,b,bw,be})=>({id,kind,a,aw,ae,b,bw,be}));
      return {id:f.id,name,rooms:placed,joins};
    });
  }
  // Matched rooms have walls in common. What changes on one side of such a wall changes on the other side too. The rooms around it
  // make up for a new size, and if they can't, whoever made the change decides.
  const floorOf = id => houseFloors().find(f=>f.rooms.some(r=>r.room===id));
  const inOrder = (a,b) => a-b;
  function fromFloor(fit,p) {
    const back=axis=>fit[axis].mid+(p[axis]-fit[axis].at)/fit[axis].scale;
    return turned({x:back("x"),y:back("y")},-fit.turn);
  }
  // The walls of a room, where parts in a row are one wall. One with the room on both of its sides is never shared.
  function wallRuns(room) {
    const seen=new Set();
    return room.walls.flatMap(w=>{
      if(seen.has(w.id))return [];
      const {wall,run}=wallRun(room,w),{n,both}=wallSides(room,wall);
      for(const part of run)seen.add(part.id);
      return both?[]:[{wall,n,ids:run.map(part=>part.id)}];
    });
  }
  // Every place on a floor where walls of two rooms lie on each other. Rooms that are matched share that wall. Others only touch there,
  // and so do matched rooms with a gap in between that nobody asked to close.
  function wallPairs(floor,rooms) {
    const all=rooms.flatMap(({id,room})=>wallRuns(room).map(run=>({room:id,...run}))),groups=new Map(rooms.map(({id})=>[id,linkedRooms(floor,id)])),found=[];
    all.forEach((a,i)=>{
      const [p,q]=wallEnds(a.wall),long=Math.hypot(q.x-p.x,q.y-p.y)||1,d={x:(q.x-p.x)/long,y:(q.y-p.y)/long};
      for(const b of all.slice(i+1)){
        if(a.room===b.room||a.n.x*b.n.x+a.n.y*b.n.y>-.98)continue;
        const ends=wallEnds(b.wall),off=ends.map(c=>(c.x-p.x)*a.n.x+(c.y-p.y)*a.n.y),gap=Math.max(...off.map(Math.abs)),tied=groups.get(a.room).has(b.room);
        const [low,high]=ends.map(c=>(c.x-p.x)*d.x+(c.y-p.y)*d.y).sort(inOrder),from=Math.max(0,low),to=Math.min(long,high),middle=(off[0]+off[1])/4;
        if(gap>(tied?14:8)||to-from<(tied?6:12))continue;
        const joins=floor.joins.filter(j=>j.kind!=="corner"&&[[a,b],[b,a]].some(([s,t])=>j.a===s.room&&s.ids.includes(j.aw)&&j.b===t.room&&t.ids.includes(j.bw)));
        found.push({a,b,gap,joins,matched:tied&&(gap<=2||joins.length>0),long:to-from,ends:[from,to].map(v=>({x:p.x+d.x*v+a.n.x*middle,y:p.y+d.y*v+a.n.y*middle}))});
      }
    });
    return found;
  }
  const lies = (side,{room,wall}) => side.room===room&&side.ids.includes(wall);
  const pairOf = (pairs,a,b) => pairs.find(p=>lies(p.a,a)&&lies(p.b,b)||lies(p.a,b)&&lies(p.b,a));
  // Which part of each wall to match: the two that are closest to being the same.
  function pairSides(rooms,{a,b}) {
    const parts=side=>{const {room}=rooms.find(r=>r.id===side.room);return side.ids.map(id=>({side:{room:side.room,wall:id},ends:wallEnds(room.walls.find(w=>w.id===id))}));},off=([p,q],[r,s])=>Math.hypot(p.x-r.x,p.y-r.y)+Math.hypot(q.x-s.x,q.y-s.y);
    const [best]=parts(a).flatMap(s=>parts(b).map(t=>({sides:[s.side,t.side],off:Math.min(off(s.ends,t.ends),off(s.ends,[...t.ends].reverse()))}))).sort((s,t)=>s.off-t.off);
    return best.sides;
  }
  // Matches every wall that touches another. One that would stretch the rooms out of shape is left for someone to look at.
  function matchTouching(floor) {
    const tried=new Set(),most=()=>Math.max(.08,...[...fitFloor(floor).values()].flatMap(f=>[f.x.scale,f.y.scale]).map(k=>Math.abs(k-1)));
    for(let count=0;;){
      const {rooms}=layoutFloor(floor),nameOf=p=>[p.a,p.b].map(s=>s.room+":"+s.ids[0]).join("+"),next=wallPairs(floor,rooms).filter(p=>!p.matched&&!tried.has(nameOf(p))).sort((p,q)=>q.long-p.long)[0];
      if(!next)return count;
      const before=copy({rooms:floor.rooms,joins:floor.joins}),limit=most();
      tried.add(nameOf(next));
      if(addMatch(floor,...pairSides(rooms,next))||most()>limit)Object.assign(floor,before);else count++;
    }
  }
  // The stretches of wall this room shares with others. Everything along them is in inches of the other room's own wall.
  function sharedWalls(id) {
    const floor=floorOf(id),group=floor&&linkedRooms(floor,id);
    if(!(group?.size>1))return [];
    const {rooms}=layoutFloor(floor),me=rooms.find(r=>r.id===id),found=[],mine=wallRuns(me.room);
    for(const it of rooms)if(it!==me&&group.has(it.id))for(const {wall,n} of wallRuns(it.room)){
      const [p,q]=wallEnds(wall).map(end=>fromFloor(it.fit,end)),long=Math.hypot(q.x-p.x,q.y-p.y)||1,way=q.x-p.x>.01||Math.abs(q.x-p.x)<=.01&&q.y>p.y?1:-1,d={x:way*(q.x-p.x)/long,y:way*(q.y-p.y)/long};
      const v=p=>p.x*d.x+p.y*d.y,line=p.y*d.x-p.x*d.y,into=p=>fromFloor(it.fit,toFloor(me.fit,p)),[low,high]=[p,q].map(v).sort(inOrder);
      for(const own of mine){
        const {x1,y1}=own.wall;
        if(own.n.x*n.x+own.n.y*n.y>-.98||wallEnds(wall).some(p=>Math.abs((p.x-x1)*own.n.x+(p.y-y1)*own.n.y)>14))continue;
        const ends=wallEnds(own.wall).map(p=>v(fromFloor(it.fit,p))).sort(inOrder),from=Math.max(low,ends[0]),to=Math.min(high,ends[1]);
        if(to-from<6)continue;
        const across=points=>{const [a,b]=points.map(p=>v(into(p))).sort(inOrder);return {a,b,v:(a+b)/2};};
        found.push({plan:it.plan,d,line,from,to,run:own.ids,v,into,point:v=>({x:d.x*v-d.y*line,y:d.y*v+d.x*line}),
          parts:me.plan.walls.filter(w=>own.ids.includes(w.id)).map(w=>({id:w.id,...across(wallEnds(w)),top:isLow(me.plan,w)?w.top:0})).sort((p,q)=>p.a-q.a),
          doors:me.plan.doors.filter(d=>own.ids.includes(d.wall)).map(d=>({...d,...across(doorEnds(me.plan,d))}))});
      }
    }
    return found;
  }
  // The other room's side of a shared stretch, as it is right now.
  function otherSide({plan,d,line,from,to,v}) {
    const across=points=>{const [a,b]=points.map(v).sort(inOrder);return {a,b,v:(a+b)/2};};
    const parts=plan.walls.filter(w=>wallEnds(w).every(p=>Math.abs(p.y*d.x-p.x*d.y-line)<1.5)).map(wall=>({wall,...across(wallEnds(wall)),top:isLow(plan,wall)?wall.top:0})).filter(p=>p.b>from+1&&p.a<to-1).sort((p,q)=>p.a-q.a);
    return {parts,doors:plan.doors.filter(o=>parts.some(p=>p.wall.id===o.wall)).map(item=>({item,...across(doorEnds(plan,item))}))};
  }
  const sameWall = (a,b) => a.plan===b.plan&&Math.abs(a.line-b.line)<1.5&&a.d.x*b.d.x+a.d.y*b.d.y>.99&&a.to>b.from&&a.from<b.to;
  const glassy = d => doorKind(d)==="window";
  const within = ({from,to},{v}) => v>from-1&&v<to+1;
  // Which door of one side is which on the other.
  function pairDoors(s,{doors}=otherSide(s)) {
    const pairs=new Map(),used=new Set(),close=s.doors.flatMap(own=>doors.map(o=>({own:own.id,other:o.item.id,gap:glassy(own)===glassy(o.item)?Math.abs(own.v-o.v):Infinity}))).filter(p=>p.gap<=18).sort((a,b)=>a.gap-b.gap);
    for(const {own,other} of close)if(!pairs.has(own)&&!used.has(other)){pairs.set(own,other);used.add(other);}
    return pairs;
  }
  // The same door seen from the other room swings the same way.
  function flipLike(s,plan,d,door) {
    if(glassy(d)||d.open)return door.flip||0;
    const own=doorLeaves(plan,d).map(l=>[l.hinge,l.tip].map(s.into)),apart=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
    const off=flip=>doorLeaves(s.plan,{...door,flip}).reduce((t,l)=>t+Math.min(...own.map(([hinge,tip])=>apart(l.hinge,hinge)+apart(l.tip,tip))),0);
    return [0,1,2,3].sort((a,b)=>off(a)-off(b))[0];
  }
  const DOOR_FIELDS = ["wall","at","width","flip","open","kind","top","bottom"], seamsOf = parts => parts.slice(1).map(p=>p.a), isNear = (list,v,reach) => list.some(o=>Math.abs(o-v)<reach);
  // Splits the other side at this place, unless a door is in the way. Close to a corner or to where it is split already, there is nothing to do.
  function cutThere(s,v) {
    const {parts,doors}=otherSide(s),part=parts.find(p=>v>=p.a+6&&v<=p.b-6),door=part&&doors.find(o=>v>o.a+.5&&v<o.b-.5),at=door?[door.a,door.b].find(e=>Math.abs(e-v)<=6):v;
    if(part&&at!==undefined)cutWall(s.plan,part.wall,onWall(part.wall,s.point(at)).at);
    return !part||at!==undefined;
  }
  // Gives a stretch of the other side this height. Where that wall goes on past it, it keeps its own.
  function levelThere(s,a,b,top) {
    const open=[a,b].every(v=>{const part=otherSide(s).parts.find(p=>v>p.a+1&&v<p.b-1);return !part||part.top===top||cutThere(s,v);}),walls=open?otherSide(s).parts.filter(p=>p.v>a&&p.v<b).map(p=>p.wall):[];
    if(!open||top&&walls.some(wall=>needsOf(s.plan,wall).some(n=>n.high>top)))return false;
    for(const wall of walls)if(top&&top<ceilingOf(s.plan))wall.top=top;else delete wall.top;
    return true;
  }
  // Brings what changed to the other sides: was has the shared walls from before, and old the doors. Without them, the other side becomes the same as this one in every way.
  // Returns the names of the rooms where something was in the way.
  function carryOver(plan,was,old=[],only=()=>true) {
    const failed=new Set(),joined=new Set(),keyOf=s=>s.plan.id+":"+Math.round(s.line),read=()=>sharedWalls(plan.id).filter(only);
    for(const s of read()){
      const before=was?.find(w=>sameWall(w,s)),own=seamsOf(s.parts);
      if(was&&!before)continue;
      for(const v of was?seamsOf(before.parts).filter(v=>!isNear(own,v,1)):seamsOf(otherSide(s).parts).filter(v=>!isNear(own,v,6))){
        const seam=()=>{const {parts}=otherSide(s),i=parts.findIndex((p,i)=>i&&Math.abs(p.a-v)<6);return i>0?[parts[i-1],parts[i]]:null;},beside=v>s.from+1&&v<s.to-1&&seam();
        if(!beside)continue;
        if(!levelThere(s,Math.max(s.from,beside[0].a),Math.min(s.to,beside[1].b),s.parts.find(p=>v>=p.a&&v<=p.b).top)){failed.add(s.plan.name);continue;}
        mergeWalls(s.plan,...seam().map(p=>p.wall));
        joined.add(keyOf(s));
      }
    }
    const now=read(),before=was||now.map(s=>({...s,pairs:pairDoors(s)}));
    // What the other side has too many goes first, so it isn't in the way of what comes there.
    if(!was)for(const s of before){
      const kept=new Set(s.pairs.values()),extra=otherSide(s).doors.filter(o=>within(s,o)&&!kept.has(o.item.id)).map(o=>o.item);
      s.plan.doors=s.plan.doors.filter(o=>!extra.includes(o));
    }
    for(const id of new Set([...old,...now.flatMap(s=>s.doors)].map(d=>d.id))){
      const d=plan.doors.find(o=>o.id===id),o=old.find(o=>o.id===id),on=all=>all.flatMap(s=>s.doors.filter(p=>p.id===id&&within(s,p)).map(p=>({s,p})));
      // A door that went along with its wall says nothing about the wall on the other side.
      if(!d&&!plan.walls.some(w=>w.id===o.wall))continue;
      const here=on(now),there=on(before),mates=before.filter(s=>s.pairs.has(id)).map(s=>({plan:s.plan,door:s.pairs.get(id)}));
      if(was&&d&&o&&DOOR_FIELDS.every(f=>f==="wall"||f==="at"||d[f]===o[f])&&here.length===there.length&&here.every(h=>there.some(t=>t.s.plan===h.s.plan&&Math.abs(t.p.v-h.p.v)<1)))continue;
      for(const m of mates)if(!here.some(h=>h.s.plan===m.plan))m.plan.doors=m.plan.doors.filter(x=>x.id!==m.door);
      for(const {s,p} of here){
        const {parts,doors}=otherSide(s),mate=mates.find(m=>m.plan===s.plan),item=mate&&s.plan.doors.find(x=>x.id===mate.door),part=parts.find(w=>p.v>=w.a&&p.v<=w.b);
        const a=Math.max(p.a,part?.a),b=Math.min(p.b,part?.b),fits=part&&p.a>=part.a-2&&p.b<=part.b+2,width=Math.min(d.width,Math.floor(part?fits?wallLength(part.wall):b-a:0));
        if(!(width>=d.width-6)||doors.some(x=>x.item!==item&&Math.min(x.b,b)-Math.max(x.a,a)>3)){failed.add(s.plan.name);continue;}
        const door=item||{id:nextPlanId(s.plan.doors),flip:0};
        Object.assign(door,{wall:part.wall.id,width});
        door.at=fitDoor(part.wall,{...door,at:onWall(part.wall,s.point(fits?p.v:(a+b)/2)).at});
        for(const field of ["open","kind","top","bottom"])if(d[field]===undefined)delete door[field];else door[field]=d[field];
        door.flip=flipLike(s,plan,d,door);
        if(!item)s.plan.doors.push(door);
      }
    }
    for(const s of read()){
      const before=was?.find(w=>sameWall(w,s)),all=!was||joined.has(keyOf(s)),topAt=v=>before?.parts.find(p=>v>=p.a&&v<=p.b)?.top;
      if(was&&!before)continue;
      const own=s.parts.map(p=>({...p,a:Math.max(p.a,s.from),b:Math.min(p.b,s.to)})).filter(p=>p.b-p.a>=6),old=before?seamsOf(before.parts):[];
      for(const v of seamsOf(own))if((all||!isNear(old,v,1))&&!cutThere(s,v))failed.add(s.plan.name);
      for(const {a,b,top} of own){
        const steps=[a,...(before?.parts||[]).flatMap(p=>[p.a,p.b]).filter(v=>v>a+1&&v<b-1).sort(inOrder),b];
        if(!all&&!steps.slice(1).some((v,i)=>{const was=topAt((v+steps[i])/2);return was!==undefined&&was!==top;}))continue;
        if(!levelThere(s,a,b,top))failed.add(s.plan.name);
      }
    }
    return failed;
  }
  // What is different between the two sides of a shared stretch: the doors of each side, and the parts where the wall has another height. Nothing if they are the same.
  function oddities(plan,s) {
    const high=(d,own)=>d.open&&!(d.top<ceilingOf(own))?"":JSON.stringify(spanOf(d)),other=otherSide(s),pairs=pairDoors(s,other),used=new Set(pairs.values()),deep=o=>o.v>s.from&&o.v<s.to;
    const mine=[],theirs=other.doors.filter(o=>deep(o)&&!used.has(o.item.id));
    for(const o of s.doors.filter(deep)){
      const mate=other.doors.find(x=>x.item.id===pairs.get(o.id));
      if(mate&&Math.abs(mate.item.width-o.width)<=6&&high(mate.item,s.plan)===high(o,plan))continue;
      mine.push(o);
      if(mate)theirs.push(mate);
    }
    const steps=[s.from,...[...s.parts,...other.parts].flatMap(p=>[p.a,p.b]).filter(v=>v>s.from&&v<s.to).sort(inOrder),s.to],topAt=(parts,v)=>parts.find(p=>v>=p.a&&v<=p.b)?.top;
    const spans=steps.slice(1).map((v,i)=>[steps[i],v]).filter(([a,b])=>b-a>6&&topAt(s.parts,(a+b)/2)!==topAt(other.parts,(a+b)/2));
    return mine.length||theirs.length||spans.length?{other,mine,theirs,spans}:null;
  }
  // The other rooms whose side of this wall is not the same as this one.
  const unlike = (plan,run) => [...new Set(sharedWalls(plan.id).filter(s=>s.run.includes(run[0].id)&&oddities(plan,s)).map(s=>s.plan))];
  // What is on one side of a shared stretch, in a few words.
  function sideWords(parts,doors) {
    const low=[...new Set(parts.map(p=>p.top).filter(Boolean))].map(top=>`${top}″ half wall`),count=new Map();
    for(const d of doors){const name=`${d.width}″ ${partName({kind:"door",item:d}).toLowerCase()}`;count.set(name,(count.get(name)||0)+1);}
    return [...low,...[...count].map(([name,n])=>n>1?`${n} ${name}s`:name)].join(", ")||"full wall";
  }
  // A room is kept on its floor by its middle. When its size changes, everything that didn't move stays where it was.
  function anchorRoom(id,walls) {
    const spot=floorOf(id)?.rooms.find(r=>r.room===id),now=planById(id).walls;
    if(!spot||!walls.length||!now.length)return;
    const [a,b]=[walls,now].map(walls=>boundsOf(walls.flatMap(wallEnds).map(p=>turned(p,spot.turn)))),mid=(at,size)=>Math.floor(at+size/2);
    spot.x+=mid(b.x,b.w)-mid(a.x,a.w);spot.y+=mid(b.y,b.h)-mid(a.y,a.h);
  }
  // How far, in inches, each room of a floor has to stretch, and how far apart what is matched ends up.
  function strainOf(floor) {
    const fits=fitFloor(floor),out=new Map(),add=(key,by)=>out.set(key,Math.max(by,out.get(key)||0));
    for(const [id,{x,y,box}] of fits){add("x"+id,Math.abs(x.scale-1)*box.w);add("y"+id,Math.abs(y.scale-1)*box.h);}
    for(const j of floor.joins){
      const [[a,b],[c,d]]=joinEnds(floor,j),tilt=Math.abs((b.x-a.x)*(d.y-c.y)-(b.y-a.y)*(d.x-c.x))/(Math.hypot(b.x-a.x,b.y-a.y)*Math.hypot(d.x-c.x,d.y-c.y)||1);
      add([j.a,j.b].sort(inOrder).join("+"),j.kind!=="corner"&&tilt>.03?999:joinGap(floor,fits,j));
    }
    return out;
  }
  const strainMore = (was,now) => Math.max(0,...[...now].map(([key,by])=>by-(was.get(key)||0)));
  // Every room around the one that changed follows what it shares with it, and so on. With all off, a room may also move as a whole, so only a new size counts.
  function pullAlong(id,walls,all) {
    const floor=floorOf(id),old=new Map([[id,walls]]),turnOf=id=>floor.rooms.find(r=>r.room===id).turn,wallOf=(id,wall)=>planById(id).walls.find(w=>w.id===wall);
    for(const [from] of old)for(const to of linkedRooms(floor,from)){
      if(old.has(to))continue;
      const plan=planById(to),pulls=[];
      for(const j of floor.joins){
        const [me,it]=j.a===from&&j.b===to?["a","b"]:j.b===from&&j.a===to?["b","a"]:[],was=me&&old.get(from).find(w=>w.id===j[me+"w"]);
        if(!was)continue;
        const now=wallOf(from,was.id),wall=wallOf(to,j[it+"w"]),back=opposed(...joinEnds(floor,j)),flat=wall.y1===wall.y2,line=j.kind==="line";
        for(const e of j.kind==="corner"?[j[me+"e"]]:[0,1]){
          const [p,q]=[now,was].map(w=>wallEnds(w)[e]),by=turned({x:p.x-q.x,y:p.y-q.y},turnOf(from)-turnOf(to)),end=j.kind==="corner"?j[it+"e"]:back?1-e:e;
          pulls.push({wall,end,at:wallEnds(wall)[end],x:line&&flat?null:by.x,y:line&&!flat?null:by.y});
        }
      }
      if(!all)for(const axis of ["x","y"]){
        const by=pulls.filter(p=>p[axis]!==null),least=by.map(p=>p[axis]).sort((a,b)=>Math.abs(a)-Math.abs(b))[0];
        for(const p of by)p[axis]-=least;
      }
      if(pulls.every(p=>!p.x&&!p.y))continue;
      const before=copy(plan.walls),done=reshape(plan,roomEntries(plan.name).map(e=>e.p),()=>{
        for(const {wall,end,at,x,y} of pulls){
          const left=()=>{const now=wallEnds(wall)[end];return {now,dx:x===null?0:at.x+x-now.x,dy:y===null?0:at.y+y-now.y};},{dx,dy}=left();
          if(wall.y1===wall.y2&&dy)moveWall(plan,wall,0,dy);
          else if(wall.x1===wall.x2&&dx)moveWall(plan,wall,dx,0);
          const {now,dx:rx,dy:ry}=left();
          if(rx||ry)moveCorner(plan,wall,end,{x:now.x+rx,y:now.y+ry});
        }
      });
      if(!done)return false;
      old.set(to,before);
      anchorRoom(to,before);
    }
    return true;
  }
  // Looks at something the way it was before a change to a room.
  function asBefore({room,floors},read) {
    const plan=planById(room.id),now={...plan},kept=home().floors;
    become(plan,copy(room));home().floors=copy(floors);
    try{return read();}finally{become(plan,now);home().floors=kept;}
  }
  const listNames = names => names.length>1?names.slice(0,-1).join(", ")+" and "+names.at(-1):names[0]||"";
  // After a change to a room, with how it was before. Either the rooms around it follow, or it says what is in trouble. Choice is what someone answered to that.
  function follow(before,choice="") {
    const {room}=before,plan=planById(room.id),same=field=>JSON.stringify(room[field])===JSON.stringify(plan[field]),nothing={others:[],say:"",trouble:null};
    if(same("walls")&&same("doors"))return nothing;
    anchorRoom(plan.id,room.walls);
    const [was,strain,around]=asBefore(before,()=>{
      const floor=floorOf(room.id);
      return [sharedWalls(room.id).map(s=>({...s,pairs:pairDoors(s)})),floor&&strainOf(floor),floor?[...linkedRooms(floor,room.id)].filter(id=>id!==room.id):[]];
    });
    if(!around.length)return nothing;
    if(!choice){
      const gone=room.walls.filter(w=>!plan.walls.some(o=>o.id===w.id)&&!nearestWall(plan,alongWall(w,wallLength(w)/2),1.5)).map(w=>w.id);
      const names=[...new Set(was.filter(s=>s.parts.some(p=>gone.includes(p.id)&&Math.min(p.b,s.to)-Math.max(p.a,s.from)>=6)).map(s=>s.plan.name))];
      if(names.length)return {...nothing,trouble:{names,gone:true}};
    }
    const others=around.map(id=>roomState(planById(id).name)),start=copy(home().floors),reset=()=>{home().floors=copy(start);others.forEach(putBack);},over=()=>strainMore(strain,strainOf(floorOf(plan.id)));
    if(choice==="unmatch"){
      const rooms=unfit(plan.id,strain),floor=floorOf(plan.id);
      floor.joins=floor.joins.filter(j=>![[j.a,j.b],[j.b,j.a]].some(([a,b])=>a===plan.id&&rooms.includes(b)));
    }else{
      // The house makes room for it by itself, or else the rooms around it change size with it.
      const ways=choice?[]:[()=>true,()=>pullAlong(plan.id,room.walls,false),()=>pullAlong(plan.id,room.walls,true)];
      if(ways.length&&!ways.some((way,i)=>{if(i)reset();return way()&&over()<=.3;})){
        reset();
        const by=over(),bends=[...fitFloor(floorOf(plan.id)).values()].every(f=>[f.x.scale,f.y.scale].every(k=>k>.5&&k<2));
        if(by>2)return {...nothing,trouble:{names:unfit(plan.id,strain).map(id=>planById(id).name),gone:false,stretch:bends&&by<900}};
      }
    }
    const failed=carryOver(plan,was,room.doors),changed=others.filter(s=>JSON.stringify(s.room)!==JSON.stringify(planById(s.room.id)));
    const say=[changed.length&&`${listNames(changed.map(s=>s.name))} changed to match.`,failed.size&&`The other side in ${listNames([...failed])} couldn’t be made the same. See this wall to compare them.`].filter(Boolean).join(" ");
    return {others:changed,say,ok:!failed.size,trouble:null};
  }
  // The fewest matches of a room to take away so the rest fits again.
  function unfit(id,strain) {
    const floor=floorOf(id),others=[...new Set(floor.joins.flatMap(j=>j.a===id?[j.b]:j.b===id?[j.a]:[]))],ties=other=>floor.joins.filter(j=>j.a===other&&j.b===id||j.a===id&&j.b===other);
    const one=others.sort((a,b)=>ties(a).length-ties(b).length).find(other=>strainMore(strain,strainOf({...floor,joins:floor.joins.filter(j=>!ties(other).includes(j))}))<=2);
    return one?[one]:others;
  }
  // Nothing has changed yet while this is open.
  function askMatch({names,gone,stretch},name,answer) {
    const all=escapeHTML(listNames(names)),dialog=el("matchDialog");
    el("matchTitle").textContent=gone?"Delete a wall two rooms share?":"This breaks a match";
    el("matchText").innerHTML=gone?`<b>${all}</b> ${names.length>1?"have":"has"} the other side of this wall. It stays there, but the two sides are no longer matched.`:
      `<b>${escapeHTML(name)}</b> can’t change like this and still line up with <b>${all}</b>, even if the rooms around it change along.`;
    el("matchStretch").hidden=!stretch;
    el("matchBreak").textContent=gone?"Delete wall":`Unmatch ${names.length>1?"these rooms":names[0]}`;
    for(const [id,choice] of [["matchStretch","stretch"],["matchBreak",gone?"stretch":"unmatch"]])el(id).onclick=()=>{dialog.close();answer(choice);};
    dialog.showModal();
  }
  function pruneFloors() { if(home().floors)home().floors=assertFloors(home().floors,home().rooms||[]); }

  // Rooms within six feet of each other are one building. The one with the most rooms is the house, and comes first.
  function buildingsOf(rooms) {
    const near=(a,b)=>Math.max(a.x-b.x-b.w,b.x-a.x-a.w,a.y-b.y-b.h,b.y-a.y-a.h)<=72;
    let groups=[];
    for(const r of rooms){
      if(!cornersOf(r.room).length)continue;
      const one={...r,box:boundsOf(cornersOf(r.room))},joined=groups.filter(g=>g.some(o=>near(o.box,one.box)));
      groups=[...groups.filter(g=>!joined.includes(g)),[...joined.flat(),one]];
    }
    const size=({box})=>box.w*box.h,area=g=>g.reduce((t,r)=>t+size(r),0);
    return groups.sort((a,b)=>b.length-a.length||area(b)-area(a)).map((g,i)=>{
      const corners=g.flatMap(r=>cornersOf(r.room)),largest=[...g].sort((a,b)=>size(b)-size(a))[0];
      return {corners,box:boundsOf(corners),ids:g.map(r=>r.id),name:i?largest.plan.name+(g.length>1?" +"+(g.length-1):""):"House"};
    });
  }
  // Start close to the house. Another building is included only if that hardly makes the house smaller.
  function frameHouse(rooms,width,height,margin,all=false) {
    const [house,...others]=buildingsOf(rooms);
    let shown=[...house?.corners||[]],box=boxAround([...shown],width,height,margin);
    const most=all?Infinity:box.scale*1.15;
    for(const {corners} of others){
      const wider=boxAround([...shown,...corners],width,height,margin);
      if(wider.scale<=most){shown=[...shown,...corners];box=wider;}
    }
    return box;
  }
  // A building that is out of view has an arrow at the edge, on the side where it stands.
  function pointAway(root,{box,zoomed},width,height,rooms,lit=new Set()) {
    const {x,y,scale}=box,buildings=buildingsOf(rooms),taken=zoomed?[{x:width-65,y:height-33,w:130,h:42}]:[];
    const hidden=buildings.length<2?[]:buildings.filter(({box:b})=>{
      const edge=12*scale;
      return b.x+b.w<x+edge||b.x>x+box.w-edge||b.y+b.h<y+edge||b.y>y+box.h-edge;
    });
    // Up close they would cover what someone is looking at.
    const close=hidden.length&&hidden.length<buildings.length&&scale<frameHouse(rooms,width,height,34).scale*.6;
    const away=close?[]:hidden;
    root.innerHTML=away.map(b=>`<button data-away="${b.ids[0]}" aria-label="Show ${escapeHTML(b.name)}"><svg viewBox="-10 -10 20 20" aria-hidden="true"><path transform="rotate(${Math.round(Math.atan2(b.box.y+b.box.h/2-y-box.h/2,b.box.x+b.box.w/2-x-box.w/2)*180/Math.PI)})" d="M-7 0H7M1-6 7 0 1 6"/></svg><span>${escapeHTML(b.name)}</span>${b.ids.some(id=>lit.has(id))?"<i></i>":""}</button>`).join("");
    away.forEach((b,i)=>{
      const button=root.children[i],w=button.offsetWidth||110,h=button.offsetHeight||34;
      const dx=(b.box.x+b.box.w/2-x)/scale-width/2,dy=(b.box.y+b.box.h/2-y)/scale-height/2;
      const reach=Math.min(Math.max(10,width/2-w/2-9)/Math.abs(dx||.01),Math.max(10,height/2-h/2-9)/Math.abs(dy||.01),1);
      const at={x:width/2+dx*reach,y:height/2+dy*reach,w,h};
      // Two in the same direction, or the reset button, move it along towards the middle.
      for(let n=0;n<20&&taken.some(o=>Math.abs(o.x-at.x)<(o.w+w)/2+6&&Math.abs(o.y-at.y)<(o.h+h)/2+6);n++)at.y+=at.y>height/2?-10:10;
      taken.push(at);
      button.style.left=Math.round(at.x-w/2)+"px";button.style.top=Math.round(at.y-h/2)+"px";
    });
  }
  // Frame one building, but no closer than makes sense for a small one.
  function frameBuilding(rooms,id,width,height) {
    const {box,corners}=buildingsOf(rooms).find(b=>b.ids.includes(id)),c={x:box.x+box.w/2,y:box.y+box.h/2},half=60;
    return boxAround([...corners,{x:c.x-half,y:c.y-half},{x:c.x+half,y:c.y+half}],width,height,70);
  }
  // A building that isn't joined to the rest is measured between one of its corners and one of another room.
  // Those stay the same while someone types distances. Dragging looks for the nearest ones again, unless they were chosen.
  const houseTies = new Map();
  function tieFor(floor,rooms,id) {
    const ids=linkedRooms(floor,id),key=home().id+":"+Math.min(...ids);
    if(ids.size===rooms.length||ids.size*2>rooms.length)return null;
    const corner=side=>{const w=rooms.find(r=>r.id===side.room)?.room.walls.find(w=>w.id===side.wall);return w&&wallEnds(w)[side.end];};
    let tie=houseTies.get(key);
    if(!tie||!ids.has(tie.own.room)||ids.has(tie.other.room)||!corner(tie.own)||!corner(tie.other)){
      const all=rooms.flatMap(r=>r.room.walls.flatMap(w=>wallEnds(w).map((p,end)=>({p,side:{room:r.id,wall:w.id,end}}))));
      const [mine,others]=[true,false].map(own=>all.filter(c=>ids.has(c.side.room)===own));
      let least=Infinity;
      tie=null;
      for(const {p,side:own} of mine)for(const {p:q,side:other} of others){
        const d=Math.hypot(p.x-q.x,p.y-q.y);
        if(d<least-.01){least=d;tie={own,other,chosen:false,sign:{x:1,y:1}};}
      }
      if(!tie)return null;
    }
    const from=corner(tie.other),to=corner(tie.own),by={x:Math.round(to.x-from.x),y:Math.round(to.y-from.y)};
    return {...tie,key,ids,from,to,by,sign:{x:Math.sign(by.x)||tie.sign.x,y:Math.sign(by.y)||tie.sign.y}};
  }
  const keepTie = ({key,own,other,chosen,sign},changes) => houseTies.set(key,{own,other,chosen,sign,...changes});
  const currentTie = () => houseView?.edit&&houseView.pick?.kind==="room"&&currentFloor()?tieFor(currentFloor(),layoutFloor(currentFloor()).rooms,houseView.pick.id):null;
  function tieMarkup({from,to,by},scale) {
    const n=v=>+v.toFixed(1),turn={x:to.x,y:from.y},across=Math.abs(by.x),down=Math.abs(by.y);
    const label=(x,y,size)=>planLabel(x,y,feet(size),"plan-size picked",scale);
    const dot=p=>`<circle class="plan-tie" cx="${n(p.x)}" cy="${n(p.y)}" r="${n(4.5*scale)}" stroke-width="${n(2*scale)}"/>`;
    // A leg too short for its label has it alongside.
    return `<path class="plan-gap" stroke-width="${n(1.6*scale)}" stroke-dasharray="${n(5*scale)} ${n(4*scale)}" d="M${n(from.x)} ${n(from.y)}L${n(turn.x)} ${n(turn.y)}L${n(to.x)} ${n(to.y)}"/>${dot(from)}${dot(to)}`+
      (across?label((from.x+to.x)/2,from.y-(across<54*scale?12*scale*(Math.sign(by.y)||1):0),across):"")+(down?label(to.x+(down<26*scale?30*scale*(Math.sign(by.x)||1):0),(from.y+to.y)/2,down):"");
  }
  const TIE_WORDS = {x:["Horizontal","→ right","← left"],y:["Vertical","↓ down","↑ up"]};
  const tieWay = (tie,axis) => TIE_WORDS[axis][tie.sign[axis]>0?1:2];
  function tieFields(tie,axis) {
    const [label]=TIE_WORDS[axis],size=Math.abs(tie.by[axis]);
    return `<fieldset class="feet"><legend>${label} <button data-tie-flip="${axis}" aria-label="${label}: other direction">${tieWay(tie,axis)}</button></legend><label><input inputmode="numeric" data-tie-feet="${axis}" aria-label="${label}, feet" value="${Math.floor(size/12)}">ft</label><label><input inputmode="numeric" data-tie-inches="${axis}" aria-label="${label}, inches" value="${size%12}">in</label></fieldset>`;
  }
  const tieField = (name,axis) => el("housePanel").querySelector(`[data-tie-${name}="${axis}"]`);
  // Updates the fields where they are, so the one someone taps next keeps its focus.
  function showTie() {
    const tie=currentTie();
    if(!tie||!tieField("feet","x"))return;
    for(const axis of ["x","y"]){
      const size=Math.abs(tie.by[axis]);
      for(const [name,value] of [["feet",Math.floor(size/12)],["inches",size%12]]){const input=tieField(name,axis);if(input.value!==String(value))input.value=value;}
      tieField("flip",axis).textContent=tieWay(tie,axis);
    }
  }
  function setTie(axis,sign=0) {
    const tie=currentTie(),read=name=>Number(tieField(name,axis).value.trim()||0),inches=Math.round(read("feet")*12+read("inches"));
    if(!tie)return;
    if(!(Math.abs(inches)<=12000)){notify("Enter a distance up to 1,000 feet.");showTie();return;}
    const way=sign||tie.sign[axis],by=way*inches-tie.by[axis];
    keepTie(tie,{sign:{...tie.sign,[axis]:way}});
    changeHouse(floor=>{for(const r of floor.rooms)if(tie.ids.has(r.room))r[axis]+=by;},true);
  }

  let houseView=null;
  const houseFloors = () => home().floors||[];
  const currentFloor = () => houseFloors().find(f=>f.id===houseView?.floor);
  // The walls that lie on each other on this floor, and those of them that are different on their two sides. Only a change makes it look again.
  let pairsSeen={key:""};
  function pairsNow() {
    const floor=currentFloor(),key=JSON.stringify([floor,floor.rooms.map(r=>planById(r.room))]);
    if(pairsSeen.key!==key)pairsSeen={key,all:wallPairs(floor,layoutFloor(floor).rooms),shared:new Map(),faces:new Map(),slides:new Map()};
    return pairsSeen.all;
  }
  const sharedBy = ({a,b},all) => all.find(s=>s.plan.id===b.room&&s.run.includes(a.ids[0]));
  // Both sides of a matched wall, if they are different.
  function facesOf(pair) {
    const {shared,faces}=pairsSeen,id=pair.a.room,plan=planById(id);
    if(!pair.matched)return null;
    if(!faces.has(pair)){
      if(!shared.has(id))shared.set(id,sharedWalls(id));
      const s=sharedBy(pair,shared.get(id)),odd=s&&oddities(plan,s),on=all=>all.filter(o=>o.b>s.from+6&&o.a<s.to-6),flat=({item,...at})=>({...item,...at});
      if(odd){
        // A door that goes past the corner of the other room is different too, once anything is.
        const {other,mine,theirs,spans}=odd,mates=pairDoors(s,other),used=[...mates.values()],doors=on(s.doors),others=on(other.doors);
        faces.set(pair,{s,spans,a:{plan,parts:on(s.parts),doors,all:s.doors,odd:doors.filter(d=>mine.includes(d)||!mates.has(d.id))},
          b:{plan:s.plan,parts:on(other.parts),doors:others.map(flat),all:other.doors.map(flat),odd:others.filter(d=>theirs.includes(d)||!used.includes(d.item.id)).map(flat)}});
      }else faces.set(pair,null);
    }
    return faces.get(pair);
  }
  // How far a room has to slide along the wall for both sides to be the same again. It only can if nothing else holds it there.
  function slideFor(floor,pair) {
    const {slides}=pairsSeen,faces=facesOf(pair),[p,q]=pair.ends,axis=Math.abs(p.y-q.y)<1?"x":Math.abs(p.x-q.x)<1?"y":"";
    if(!slides.has(pair)){
      const [ids,others]=[pair.a,pair.b].map(side=>axis?linkedRooms(floor,side.room,axis):new Set([pair.b.room]));
      let found=null;
      if(!ids.has(pair.b.room)){
        const {rooms}=layoutFloor(floor),first=ids.size<=others.size,moving=first?ids:others;
        const at=(side,d)=>{const {room}=rooms.find(r=>r.id===pair[side].room),door=room.doors.find(o=>o.id===d.id);return alongWall(room.walls.find(w=>w.id===door.wall),door.at)[axis];};
        const slide=by=>{for(const r of floor.rooms)if(moving.has(r.room))r[axis]+=by;};
        const tries=faces.a.all.flatMap(d=>faces.b.all.filter(o=>glassy(o)===glassy(d)&&Math.abs(o.width-d.width)<=6).map(o=>Math.round((at("b",o)-at("a",d))*(first?1:-1))));
        const by=tries.filter(by=>by&&Math.abs(by)<=72).sort((s,t)=>Math.abs(s)-Math.abs(t)).slice(0,4).find(by=>{
          slide(by);
          try{const s=sharedBy(pair,sharedWalls(pair.a.room));return s&&!oddities(faces.a.plan,s);}finally{slide(-by);}
        });
        if(by)found={room:(first?pair.a:pair.b).room,ids:moving,axis,by};
      }
      slides.set(pair,found);
    }
    return slides.get(pair);
  }
  // The walls the panel is about, which are also the ones that show both of their sides on the map.
  function pairsShown() {
    const {tool,first,last}=houseView;
    return !houseView.edit||tool!=="match"?[]:pairsNow().filter(p=>first?first.end===undefined&&(lies(p.a,first)||lies(p.b,first)):last&&p.joins.some(j=>j.id===last));
  }
  // The room someone tapped comes first.
  const sidesOf = pair => houseView.first?.room===pair.b.room?["b","a"]:["a","b"];
  // Both versions of such a wall, each in the color of its room and on its own side of the wall.
  function sidesMarkup(rooms,pair,{s,spans,...faces},scale) {
    const n=v=>+v.toFixed(1),at=p=>n(p.x)+" "+n(p.y),there=rooms.find(r=>r.id===pair.b.room);
    return sidesOf(pair).map((side,i)=>{
      const it=rooms.find(r=>r.id===pair[side].room),room=placeRoom(it.plan,it.fit),{n:into}=pair[side],off=wallWidth(scale)/2+2.5*scale,beside=p=>at({x:p.x+into.x*off,y:p.y+into.y*off});
      const line=(wide,d)=>`<path stroke-width="${n(wide*scale)}" d="${d}"/>`,bar=([p,q])=>line(5,`M${beside(p)}L${beside(q)}`);
      const doors=faces[side].odd.map(({id})=>room.doors.find(d=>d.id===id)).map(d=>bar(doorEnds(room,d))+(swings(d)?doorLeaves(room,d).map(l=>line(1.8,`M${at(l.tip)}A${n(l.size)} ${n(l.size)} 0 0 ${l.sweep} ${at(l.latch)}`)+line(3.4,`M${at(l.hinge)}L${at(l.tip)}`)).join(""):""));
      return `<g class="side-mark side-${i+1}">${spans.map(span=>bar(span.map(v=>toFloor(there.fit,s.point(v))))).join("")}${doors.join("")}</g>`;
    }).join("");
  }
  // One side of a shared wall from the front. Both are the same way around: left to right like on the map, or from the top down.
  function sidePicture({s:{from,to},a,b},{plan,parts,doors},back) {
    const high=Math.max(ceilingOf(a.plan),ceilingOf(b.plan)),x=v=>{const k=Math.max(0,Math.min(1,(v-from)/(to-from)));return (back?1-k:k)*160;},y=h=>38-h/high*36;
    const rect=(name,a,b,low,top)=>{const [p,q]=[x(a),x(b)].sort(inOrder);return `<rect class="${name}" x="${p.toFixed(1)}" y="${y(top).toFixed(1)}" width="${(q-p).toFixed(1)}" height="${(y(low)-y(top)).toFixed(1)}"/>`;};
    return `<svg viewBox="0 0 160 39" aria-hidden="true">${parts.map(p=>rect("wall",p.a,p.b,0,p.top||ceilingOf(plan))).join("")}${doors.map(d=>{const {top,bottom}=spanOf(d,ceilingOf(plan));return rect(d.open?"gap":doorKind(d)==="window"?"pane":"leaf",d.a,d.b,bottom,top);}).join("")}<path d="M0 38.4H160"/></svg>`;
  }
  const waitingRooms = () => (home().rooms||[]).filter(r=>r.walls.length&&!houseFloors().some(f=>f.rooms.some(p=>p.room===r.id)));
  function houseMarkup(floor,{scale,edit=false,pick=null,thumb=false,tool="",first=null,tying=false,marks=houseMarks(scale),entry=e=>e,shows=()=>true,names,wires,pairs,sides=[]}) {
    const {fits,rooms}=layoutFloor(floor),layers=[[],[],[],[],[],[]],doors=[],extra=[],n=v=>+v.toFixed(1);
    const placed=new Map(rooms.map(({id})=>[id,[]])),spots=edit?[]:rooms.flatMap(room=>houseSpots(room,entry,shows));
    for(const e of thumb?spots:withDots(spots,scale,marks,pick))placed.get(e.id).push(e);
    // An outlet on the outside of one room can be in the way of the name of the next.
    const units=thumb?[]:[...placed.values()].flat().map(e=>({e,mark:markOf(e,e.at,scale,marks.small,marks.tag)}));
    const covered=units.map(({mark:{x,y,w,h,size}})=>({x:x-w*size/2,y:y-h*size/2,w:w*size,h:h*size}));
    for(const {id,plan,room} of rooms){
      // The same doorway or window drawn in both rooms is shown once.
      room.doors=room.doors.filter(d=>{
        const c=alongWall(room.walls.find(w=>w.id===d.wall),d.at),glass=d.kind==="window";
        if(doors.some(o=>o.id!==id&&o.glass===glass&&Math.hypot(o.x-c.x,o.y-c.y)<18))return false;
        doors.push({id,glass,...c});
        return true;
      });
      planLayers(room,placed.get(id),{scale,thumb,pick,names,...marks}).forEach((layer,i)=>layers[i].push(...layer));
      if(edit&&pick?.kind==="room"&&pick.id===id)layers[0].push(`<path class="plan-floor picked" d="M${floorOutline(room).map(p=>n(p.x)+" "+n(p.y)).join("L")||"0 0"}Z"/>`);
      const own=boundsOf(cornersOf(room)),label=!thumb&&labelSpot(room,plan.name.length*6.8+12,scale,covered.filter(m=>m.x<own.x+own.w&&m.x+m.w>own.x&&m.y<own.y+own.h&&m.y+m.h>own.y));
      if(label)layers[1].push(planLabel(label.x,label.y,plan.name,"plan-room",scale*label.size,label.turn));
      if(edit&&(tool==="match"||tying))for(const p of cornersOf(room))extra.push(`<circle class="plan-corner" cx="${n(p.x)}" cy="${n(p.y)}" r="${n(5*scale)}" stroke-width="${n(1.5*scale)}"/>`);
    }
    if(edit){
      const stretch=([a,b],name)=>`<path class="${name}" d="M${n(a.x)} ${n(a.y)}L${n(b.x)} ${n(b.y)}" stroke-width="${n(3.6*scale)}"${name.endsWith("loose")?` stroke-dasharray="${n(5*scale)} ${n(6.5*scale)}"`:""}/>`;
      const line=(side,name)=>{
        const {room}=rooms.find(r=>r.id===side.room),w=room.walls.find(w=>w.id===side.wall),c=side.end===undefined?null:wallEnds(w)[side.end];
        return c?`<circle class="${name}" cx="${n(c.x)}" cy="${n(c.y)}" r="${n(8*scale)}" stroke-width="${n(2.5*scale)}"/>`:stretch(wallEnds(wallRun(room,w).wall),name);
      };
      // A wall two rooms share is green over all of its length, whichever part of it the match was made on.
      const all=pairs||wallPairs(floor,rooms);
      for(const p of all)layers[2].push(stretch(p.ends,"plan-join"+(!p.matched?" loose":p.gap>2?" off":"")));
      for(const j of floor.joins)if(!all.some(p=>p.joins.includes(j)))layers[2].push(line({room:j.a,wall:j.aw,end:j.kind==="corner"?j.ae:undefined},"plan-join"+(joinGap(floor,fits,j)>2?" off":"")));
      if(first)extra.push(line(first,"plan-first"));
      for(const p of sides)extra.push(sidesMarkup(rooms,p,facesOf(p),scale));
      const tie=pick?.kind==="room"&&tieFor(floor,rooms,pick.id);
      if(tie)extra.push(tieMarkup(tie,scale));
    }
    layers[4].push(wiresMarkup(units,scale,wires));
    return layers.flat().join("")+extra.join("");
  }
  // Outlets on a wall sit just inside their own room, so a shared wall shows which side each is on.
  const inHouse = (fit,{x,y,n}) => ({...toFloor(fit,{x,y}),...(n?{n:turned(n,fit.turn)}:{})});
  const houseAnchor = (plan,fit,spot) => inHouse(fit,anchorOf(plan,spot));
  // A single room drawn on its own has no fit.
  const houseSpots = ({id,plan,fit},entry,shows=()=>true) => gather(plan,roomEntries(plan.name).map(entry).filter(shows),at=>fit?inHouse(fit,at):at).map(e=>({...e,id}));
  // Up close, outlets look the way they do in their room. From further away there is only space for the breaker.
  const houseMarks = scale => ({small:scale>.6,tag:Math.max(.72,Math.min(1,.9/scale))});
  // The roomiest place for a room's name. In a narrow room it can run along the walls instead of across.
  function labelSpot(room,width,scale,marks=[]) {
    const w=width/2*scale,h=10*scale;
    // It may cover outlets or a counter when there is no other place for it, but never a wall or a door.
    for(const counters of marks.length||room.counters.length?[[...room.counters,...marks],marks,[]]:[[]]){
      const across=roomiest(room,counters,w,h),along=across.size<.65?roomiest(room,counters,h,w):across;
      const best=along.size>across.size?{...along,turn:-90}:across;
      if(best.size>.55)return best;
    }
    return null;
  }
  // How far a box of w by h around p (both halves) can grow before it touches the line.
  function growth(p,[a,b],w,h) {
    const x=(a.x-p.x)/w,y=(a.y-p.y)/h,dx=(b.x-a.x)/w,dy=(b.y-a.y)/h;
    let least=Infinity;
    for(const t of [0,1,-x/dx,-y/dy,(y-x)/(dx-dy),(-x-y)/(dx+dy)])if(t>=0&&t<=1)least=Math.min(least,Math.max(Math.abs(x+t*dx),Math.abs(y+t*dy)));
    return least;
  }
  function roomiest(room,counters,w,h) {
    const outline=floorOutline(room),box=boundsOf(cornersOf(room)),steps=20;
    const lines=[...room.walls.map(wallEnds),...room.doors.filter(swings).flatMap(d=>doorLeaves(room,d)).flatMap(l=>[[l.hinge,l.tip],[l.tip,l.latch]]),
      ...counters.map(boxCorners).flatMap(all=>all.map((p,i)=>[p,all[(i+1)%4]]))];
    let best={size:0,score:-Infinity};
    for(let i=1;i<steps;i++)for(let j=1;j<steps;j++){
      const p={x:box.x+box.w*i/steps,y:box.y+box.h*j/steps},off=Math.hypot(i/steps-.5,j/steps-.5);
      if(2-off<=best.score||outline.length&&!insideOutline(p,outline)||counters.some(c=>overCounter(c,p)))continue;
      // Past a comfortable gap, nearer the middle is better than roomier.
      let free=2;
      for(const line of lines){free=Math.min(free,growth(p,line,w,h));if(free-off<=best.score)break;}
      if(free-off>best.score)best={...p,size:Math.min(1.1,free),score:free-off};
    }
    return best;
  }
  // Closing the last map ends showing one breaker.
  const closeOnly = () => {if(!el("planDialog").open&&!el("houseDialog").open)mapOnly=null;};
  function openHouse(only=null) {
    houseView={floor:(only&&bestFloor(only)||houseFloors()[0])?.id||0,edit:false,into:"",arm:"",tool:"move",pick:null,wiring:null,first:null,last:0,history:[],box:null,zoomed:false,touches:new Map(),drag:null,pinch:null};
    el("houseDialog").showModal();
    if(only)showOnly(houseView,only);else renderHouse();
  }
  // A change that returns a message is refused and undone.
  function changeHouse(change,typing=false) {
    if(home().role==="viewer")return false;
    const before=copy(houseFloors()),floor=currentFloor();
    let problem=change(floor);
    if(!problem&&currentFloor()){
      const fits=settleFloor(currentFloor());
      if([...fits.values()].some(f=>[f.x.scale,f.y.scale].some(k=>!(k>.5&&k<2))))problem="Those are too different in size to be the same. Check the room measurements first.";
    }
    if(problem){home().floors=before;notify(problem);renderHouse(false);return false;}
    if(JSON.stringify(before)!==JSON.stringify(houseFloors())){houseView.history.push({floors:before});save();}
    renderHouse(true,typing);
    return true;
  }
  function addFloor() {
    const floors=houseFloors();
    if(floors.length>=20){notify("A home can have up to 20 floors.");return;}
    const id=nextPlanId(floors);
    let n=floors.length+1;
    while(floors.some(f=>f.name===ordinal(n)+" floor"))n++;
    home().floors=[...floors,{id,name:ordinal(n)+" floor",rooms:[],joins:[]}];
    return id;
  }
  function showFloor(id) { Object.assign(houseView,{floor:id,first:null,last:0,zoomed:false,tying:false});if(houseView.edit)houseView.pick=null;renderHouse(); }
  // The house can be edited in three ways. Arranging moves the rooms. For the other two, a tap goes into a room that then
  // is in edit mode already: for its outlets, or for the room itself.
  let houseHabit="outlets";
  const houseMode = () => houseView.edit?"arrange":houseView.into;
  function editHouse(mode) {
    const edit=mode==="arrange";
    if(mode){mapOnly=null;houseHabit=mode;}
    Object.assign(houseView,{edit,into:edit?"":mode,arm:"",tool:"move",pick:null,wiring:null,first:null,last:0,tying:false});
    if(edit&&!currentFloor()){houseView.floor=addFloor();save();}
    renderHouse();
  }
  function placeOnFloor(id) {
    const several=currentFloor().rooms.length>0;
    const done=changeHouse(floor=>{
      const box=boundsOf(layoutFloor(floor).rooms.flatMap(r=>cornersOf(r.room))),own=boundsOf(cornersOf(planById(id)));
      floor.rooms.push({room:id,x:several?box.x+box.w+36+own.w/2:0,y:several?box.y+own.h/2:0,turn:0});
    });
    if(!done)return;
    Object.assign(houseView,several?{tool:"match",pick:null,first:null,last:0,zoomed:false,placed:id}:{pick:{kind:"room",id}});
    renderHouse();
  }
  // The breaker of what is picked, or else the only one that shows.
  const housePicked = () => houseView.pick||(mapOnly&&!houseMode()?{...mapOnly,key:""}:null);
  function houseMates() {
    const pick=housePicked(),panel=home().panels.find(p=>p.id===pick?.panel);
    if(!panel)return [];
    const c=panel.circuits.find(c=>c.id===pick.circuit),live=switchKeys(),points=c?panel.points.filter(p=>p.circuitId===c.id||p.bottom?.circuitId===c.id):panel.points.filter(p=>panel.id+":"+p.id===pick.key);
    return points.map(p=>entryOf(panel,p,live)).filter(e=>!c||e.c===c||e.half?.c===c).map(e=>onFloor({...e,on:c,only:e.half&&e.half.c!==e.c?e.c===c?"top":"bottom":""}));
  }
  const onFloor = e => {const plan=e.p.room&&e.p.spot&&roomPlan(e.p.room);return {...e,floor:plan&&houseFloors().find(f=>f.rooms.some(r=>r.room===plan.id))};};
  // Everything that is on some floor.
  function placedEntries() {
    const names=new Set(houseFloors().flatMap(f=>f.rooms.map(r=>normalizedName(planById(r.room).name))));
    return allEntries().filter(e=>e.p.spot&&e.p.room&&names.has(normalizedName(e.p.room)));
  }
  // What is lit up: a breaker, or a switch with what it controls.
  const houseLit = () => houseView.wiring?[houseView.wiring.key,...setupPick(houseView.wiring).mates].map(entryAt).filter(Boolean).map(onFloor):houseMates();
  function housePick() {
    if(houseView.wiring)return setupPick(houseView.wiring);
    if(!houseView.pick)return null;
    const mates=houseMates();
    return {kind:"spot",id:houseView.pick.key,mates:mates.map(e=>e.key),part:Object.fromEntries(mates.filter(e=>e.only).map(e=>[e.key,e.only]))};
  }
  function drawHouse(refit=true) {
    const {edit,into,tool,pick,first,zoomed,tying}=houseView,floor=currentFloor(),canvas=el("houseCanvas");
    if(!floor?.rooms.length)return;
    const width=canvas.clientWidth||360,height=canvas.clientHeight||360,{rooms}=layoutFloor(floor);
    if(!houseView.box||refit&&!zoomed){
      houseView.box=frameHouse(rooms,width,height,width>700?52:34,edit&&tool==="move");
      // The choice of what to change needs a little room at the top, and on a phone the menu of breakers does too.
      if(!el("houseMode").hidden||width<=700&&!el("houseOnly").hidden)houseView.box.y-=12*houseView.box.scale;
    }
    else Object.assign(houseView.box,{w:width*houseView.box.scale,h:height*houseView.box.scale});
    const {x,y,w,h,scale}=houseView.box;
    canvas.setAttribute("viewBox",[x,y,w,h].join(" "));
    const lit=edit?pick:housePick();
    canvas.innerHTML=houseMarkup(floor,{scale,edit,tool,first,tying,pick:lit,...(edit?{pairs:pairsNow(),sides:pairsShown().filter(facesOf)}:{entry:halfOnly(houseView),shows:into==="room"?()=>false:seenWith(lit,houseView.wiring),wires:wiresOf(houseView,lit?.id)})});
    el("houseFit").hidden=!zoomed;
    pointAway(el("houseAway"),houseView,width,height,rooms,new Set(edit?[]:houseLit().filter(e=>e.floor).map(e=>roomPlan(e.p.room).id)));
  }
  function renderHouse(refit=true,typing=false) {
    if(!houseView)return;
    if(home().role==="viewer")Object.assign(houseView,{edit:false,into:"",arm:""});
    const readonly=home().role==="viewer",{edit,into,arm,tool,history}=houseView,mode=houseMode(),dialog=el("houseDialog");
    if(!currentFloor())houseView.floor=houseFloors()[0]?.id||0;
    if(houseView.wiring&&(mode||!entryAt(houseView.wiring.key)))houseView.wiring=null;
    checkOnly(houseView);
    if(houseView.first&&!(currentFloor()?.rooms.some(r=>r.room===houseView.first.room)&&planById(houseView.first.room).walls.some(w=>w.id===houseView.first.wall)))houseView.first=null;
    const floor=currentFloor(),empty=!floor?.rooms.length;
    dialog.classList.toggle("editing",edit);
    dialog.classList.toggle("no-plan",empty);
    dialog.classList.toggle("arming",!!arm);
    const lit=new Set(edit?[]:houseLit().map(e=>e.floor?.id)),shows=!mode&&!empty&&renderShown(el("houseTools"),floor.rooms.flatMap(r=>roomEntries(planById(r.room).name)));
    dialog.classList.toggle("tooled",edit||shows||into==="outlets");
    dialog.classList.toggle("changing",!!mode);
    el("houseFloors").innerHTML=(houseFloors().map(f=>`<button data-floor="${f.id}" aria-pressed="${f===floor}">${escapeHTML(f.name)}${f!==floor&&lit.has(f.id)?'<i aria-label="also here"></i>':""}</button>`).join("")||'<span>Whole house</span>')+(edit?`<button data-floor="new" aria-label="Add a floor">+${houseFloors().length>1?"":" Floor"}</button>`:"");
    el("houseUndo").hidden=!edit;
    el("houseUndo").disabled=!history.length;
    el("houseEdit").hidden=readonly||!!houseView.back||!!houseView.wiring?.choose||!!mapOnly;
    el("houseTable").hidden=!mapOnly||edit||!!houseView.back||!!houseView.wiring;
    renderOnly(el("houseOnly"),mode||houseView.wiring||empty?[]:placedEntries(),!!mode||!!houseView.wiring||empty&&!mapOnly);
    el("houseMode").hidden=!mode;
    for(const button of el("houseMode").children)button.setAttribute("aria-pressed",button.dataset.mode===mode);
    el("houseEdit").textContent=mode?"Done":"Edit";
    el("houseEdit").classList.toggle("primary",!!mode);
    el("houseTools").hidden=!edit&&!shows&&into!=="outlets";
    for(const button of el("houseTools").querySelectorAll("button")){
      const {tool:own,add}=button.dataset;
      if(own)button.setAttribute("aria-pressed",own===tool);
      else if(add)button.setAttribute("aria-pressed",add===arm);
      if(own)button.hidden=!edit;else if(add)button.hidden=into!=="outlets";else if(mode)button.hidden=true;
    }
    el("houseEmptyText").textContent=edit?(waitingRooms().length?"Choose a room to put on this floor.":"Every room you have drawn is already on a floor."):
      into?"No rooms on this floor yet. Choose Arrange to put some here.":"No rooms on this floor yet.";
    el("houseStart").hidden=!!mode||readonly;
    if(typing)showTie();else el("housePanel").innerHTML=edit?houseEditor(floor):into?houseDoors(floor):houseView.wiring?wiringSheet(houseView):houseList(floor);
    el("houseFit").hidden=true;
    el("houseAway").innerHTML="";
    drawHouse(refit);
  }
  function joinRow(floor,fits,join,from=0) {
    const other=from===join.a?join.b:join.a,gap=joinGap(floor,fits,join);
    const names=from?escapeHTML(planById(other).name):`${escapeHTML(planById(join.a).name)} + ${escapeHTML(planById(join.b).name)}`;
    const [w]=[planById(join.a).walls.find(w=>w.id===join.aw)],straight=w.x1===w.x2||w.y1===w.y2;
    return `<div class="join-row"><span><strong>${names}</strong>${gap>2?`<small><b>Off by ${feet(Math.round(gap))}</b></small>`:""}</span>
      ${join.kind==="corner"?"<small>Same corner</small>":straight?`<select data-join-kind="${join.id}" aria-label="How these walls match"><option value="wall"${join.kind==="wall"?" selected":""}>Whole wall</option><option value="line"${join.kind==="line"?" selected":""}>Same line only</option></select>`:"<small>Whole wall</small>"}
      <button class="icon-btn" data-unjoin="${join.id}" aria-label="Remove this match">×</button></div>`;
  }
  const pairNames = ({a,b}) => `${escapeHTML(planById(a.room).name)} + ${escapeHTML(planById(b.room).name)}`;
  // What two rooms have where their walls lie on each other: a match, one to make, or sides that are different.
  function pairRows(floor,fits,pair,from=0) {
    const at=pairsNow().indexOf(pair),faces=pair.matched&&facesOf(pair),name=from?escapeHTML(planById(from===pair.a.room?pair.b.room:pair.a.room).name):pairNames(pair);
    const rows=!pair.matched?`<div class="join-row"><span><strong>${name}</strong><small>Touching, not matched</small></span><button class="button primary" data-match-pair="${at}">Match</button></div>`:
      pair.joins.map(j=>joinRow(floor,fits,j,from)).join("")||`<div class="join-row"><span><strong>${name}</strong><small>Lined up by the other matches</small></span></div>`;
    if(!faces)return rows;
    const {fit}=layoutFloor(floor).rooms.find(r=>r.id===pair.b.room),[p,q]=[faces.s.from,faces.s.to].map(v=>toFloor(fit,faces.s.point(v))),back=p.x-q.x>1||Math.abs(p.x-q.x)<=1&&p.y>q.y;
    const words=["a","b"].map(s=>sideWords(faces[s].parts,faces[s].doors)),slide=slideFor(floor,pair);
    const card=(s,i)=>{const name=escapeHTML(planById(pair[s].room).name),what=words[s==="a"?0:1];return `<button class="side-${i+1}" data-take-side="${at}:${s}" aria-label="Use the side of ${name}: ${what}"><span><b>${name}</b>${words[0]===words[1]?"":`<small>${what}</small>`}${sidePicture(faces,faces[s],back)}</span></button>`;};
    const way=slide&&(slide.axis==="x"?slide.by<0?"left":"right":slide.by<0?"up":"down"),more=slide?slide.ids.size-1:0;
    return `<div class="wall-unlike two-sides"><p><b>The two sides are different.</b> Which one is right?</p><div class="plan-tray">${sidesOf(pair).map(card).join("")}</div>${slide?`<button class="button" data-slide="${at}">Neither: slide ${escapeHTML(planById(slide.room).name)}${more?` and ${more} more`:""} ${feet(Math.abs(slide.by))} ${way}</button>`:""}</div>${rows}`;
  }
  const looseLine = pairs => {const n=pairs.filter(p=>!p.matched).length;return n?`<div class="join-row touching"><span><strong>${n===1?"1 wall touches":`${n} walls touch`}, but ${n===1?"isn’t":"aren’t"} matched</strong></span><button class="button" data-house-act="matchall">${n===1?"Match it":"Match them all"}</button></div>`:"";};
  // The way into every room, for those who would rather use a list than the map. Rooms on no floor are only here.
  const ARMED={outlet:"Add an outlet",switch:"Add a switch",light:"Add a light",other:"Add a device",existing:"Put one you already have on the map"};
  function houseDoors(floor) {
    const {into,arm}=houseView,outlets=into==="outlets";
    const tray=plans=>`<div class="plan-tray">${plans.map(plan=>`<button data-house-into="${plan.id}">${escapeHTML(plan.name)}</button>`).join("")}</div>`;
    const here=(floor?.rooms||[]).map(r=>planById(r.room)),loose=waitingRooms();
    return `${arm?`<div class="tie-head"><h3>${ARMED[arm]}</h3><button class="detail-link" data-house-act="disarm">Cancel</button></div><p>Tap the place where it goes. That opens the room up close, and you can drag it from there.</p>`:
      `<p>${outlets?"Tap an outlet to change it, or a room to add to it. To add one from here, choose it above and then tap its place.":"Tap a room to change its walls, doors, windows and counters."}</p>`}
      ${arm?"":placingNote()}${here.length?tray(here):""}${loose.length?`<h3>Not on a floor</h3>${tray(loose)}`:""}`;
  }
  // Into a room that is in edit mode from the start. Something new goes right where the finger was.
  function enterRoom(id,key="",at=null) {
    const {into,arm}=houseView,plan=planById(id);
    if(!plan)return;
    houseView.arm="";
    openRoom(plan.name,key,into);
    if(!arm||into!=="outlets")return;
    const fit=at&&layoutFloor(currentFloor()).rooms.find(r=>r.id===id)?.fit,spot=fit?snapSpot(plan,fromFloor(fit,at),spotReach(houseView.box.scale)):null;
    if(arm==="existing"){planView.aim=spot;openExisting();}
    else if(spot)dropPoint(arm,spot);
    else addSpot(arm);
  }
  function tapInto(p) {
    const {arm,box:{scale}}=houseView,{rooms}=layoutFloor(currentFloor()),hit=arm?{}:houseAt(p);
    if(hit.spot){enterRoom(roomPlan(hit.spot.p.room).id,hit.spot.key);return;}
    // The wall of a room counts as that room.
    const id=hit.room||roomUnder(rooms,p)||rooms.map(r=>({id:r.id,hit:nearestWall(r.room,p,(arm?22:10)*scale)})).filter(r=>r.hit).sort((a,b)=>a.hit.distance-b.hit.distance)[0]?.id;
    if(id)enterRoom(id,"",p);
    else if(arm)notify("Tap inside a room, or on one of its walls.");
  }
  function houseEditor(floor) {
    const {tool,pick,first,last}=houseView,fits=fitFloor(floor),waiting=waitingRooms();
    const tray=waiting.length?`<div class="plan-tray">${waiting.map(r=>`<button data-place="${r.id}">+ ${escapeHTML(r.name)}</button>`).join("")}</div>`:"";
    if(tool==="match"){
      const join=floor.joins.find(j=>j.id===last),pairs=pairsNow(),made=join&&pairs.find(p=>p.joins.includes(join)),key=pairs.length?`<p class="join-key"><span><i></i>Matched</span>${pairs.some(p=>!p.matched)?'<span><i class="loose"></i>Touching, not matched</span>':""}</p>`:"";
      if(floor.rooms.length<2)return `<p>Add a second room to this floor, then match a wall or corner the two rooms share.</p>${tray}`;
      const here=first?pairsShown():[];
      if(here.length){
        const done=here.some(p=>p.matched),far=floor.rooms.some(r=>!linkedRooms(floor,first.room).has(r.room));
        return `${here.map(p=>pairRows(floor,fits,p)).join("")}<p>${!done?"Match makes this one wall. For a different room, tap its wall instead.":`One wall for both rooms: what you change on one side changes on the other.${far?" To match it with another room too, tap the wall there.":""}`}</p>`;
      }
      if(first)return `<h3>${escapeHTML(planById(first.room).name)}</h3><p>Now tap the same ${first.end===undefined?"wall":"corner"} in the other room.</p><button class="button" data-house-act="cancel">Start over</button>`;
      const alone=floor.rooms.some(r=>r.room===houseView.placed)&&!floor.joins.some(j=>j.a===houseView.placed||j.b===houseView.placed);
      const odd=pairs.filter(p=>p!==made&&facesOf(p));
      return `${join?`<h3>Matched</h3>${made?pairRows(floor,fits,made):joinRow(floor,fits,join)}`:""}${looseLine(pairs)}${odd.length?`<h3>Different on their two sides</h3><div class="plan-tray">${odd.map(p=>`<button data-pair="${pairs.indexOf(p)}">${pairNames(p)}</button>`).join("")}</div>`:""}${key}<p>Tap a wall or corner, then tap the same one in another room. The rooms move and scale to line up.</p>${alone?`<div class="plan-fields"><button class="button" data-house-act="apart">${escapeHTML(planById(houseView.placed).name)} is a separate building</button></div>`:""}${tray}`;
    }
    const placed=pick?.kind==="room"&&floor.rooms.find(r=>r.room===pick.id);
    if(placed){
      const plan=planById(pick.id),fit=fits.get(pick.id),box=boundsOf(cornersOf(plan)),swap=fit.turn%2;
      const kx=swap?fit.y.scale:fit.x.scale,ky=swap?fit.x.scale:fit.y.scale,size=(w,h)=>`${feet(Math.round(w))} × ${feet(Math.round(h))}`;
      const drawn=size(box.w,box.h),shown=size(box.w*kx,box.h*ky),most=Math.max(...[kx,ky].map(k=>Math.abs(k-1)));
      const joins=floor.joins.filter(j=>j.a===pick.id||j.b===pick.id),tie=currentTie();
      if(tie&&houseView.tying)return `<h3>Measure from other corners</h3><p>Tap a corner of ${escapeHTML(plan.name)} and a corner of another room. Pinch to zoom in if they are small.</p><div class="plan-fields"><button class="button primary" data-house-act="tied">Done</button></div>`;
      return `${tie?`<div class="tie-head"><h3>${escapeHTML(plan.name)}</h3><button class="detail-link" data-house-act="tie">Change corners</button></div><div class="plan-fields tie-fields">${tieFields(tie,"x")}${tieFields(tie,"y")}</div>`:`<h3>${escapeHTML(plan.name)}</h3>`}${tie&&drawn===shown?"":"<p>"}${tie&&drawn===shown?"":drawn===shown?drawn:`Drawn ${drawn}, shown ${shown} to line up.`}${most>.08?` <b>That is ${Math.round(most*100)}% off, so check its measurements.</b>`:""}${tie&&drawn===shown?"":"</p>"}
        <div class="plan-fields"><button class="button" data-house-act="turn">Turn${joins.length?" together":""}</button><button class="button" data-house-act="open">Open plan</button><button class="button danger-button" data-house-act="take">Take off floor</button></div>
        ${joins.map(j=>joinRow(floor,fits,j,pick.id)).join("")}${pairsNow().filter(p=>!p.matched&&[p.a.room,p.b.room].includes(pick.id)).map(p=>pairRows(floor,fits,p,pick.id)).join("")}`;
    }
    const off=floor.joins.filter(j=>joinGap(floor,fits,j)>2);
    const stretched=floor.rooms.map(r=>({id:r.room,by:Math.max(...["x","y"].map(axis=>Math.abs(fits.get(r.room)[axis].scale-1)))})).filter(r=>r.by>.08);
    const undrawn=roomNames().filter(name=>!roomPlan(name)?.walls.length).length;
    return `${tray?`<h3>Rooms to add</h3>${tray}`:""}${floor.rooms.length?`<p>${off.length?`<b>${off.length} match${off.length===1?" doesn’t":"es don’t"} quite meet.</b> Tap a room to see which.`:floor.rooms.length>1?"Tap a room to select it, then drag it to move it. Match walls lines rooms up.":"Tap the room to turn it, or add another room."}</p>`:""}${floor.rooms.length>1?looseLine(pairsNow()):""}
      ${stretched.length?`<p><b>Stretched to fit:</b></p><div class="plan-tray">${stretched.map(r=>`<button data-house-room="${r.id}">${escapeHTML(planById(r.id).name)} · ${Math.round(r.by*100)}%</button>`).join("")}</div>`:""}
      ${undrawn?`<p>${undrawn} room${undrawn===1?" has":"s have"} no plan yet. Draw ${undrawn===1?"it":"them"} under Outlets first.</p>`:""}
      <div class="plan-fields"><label class="plan-select">Floor name<input id="floorName" maxlength="40" value="${escapeHTML(floor.name)}" autocomplete="off"></label></div><button class="quiet-danger" data-house-act="erase">Delete floor</button>`;
  }
  function houseList(floor) {
    const pick=housePicked();
    if(pick){
      const mates=houseMates(),panel=panelById(pick.panel),c=circuitOf(pick);
      const rows=mates.map(e=>{
        const extra=e.key===pick.key?wireButton(e):"";
        return `<div class="plan-row${e.key===pick.key?" picked":""}"><button data-house-outlet="${e.key}">${plateIcon(e)}<span><strong>${escapeHTML(pointName(e.p,true))}</strong><small>${escapeHTML([e.p.room||"No room",e.only&&HALVES[e.only],e.floor&&e.floor!==floor&&e.floor.name].filter(Boolean).join(" · "))}${e.floor?"":" · <b>Not on the house plan</b>"}</small></span></button>${extra?`<div class="plan-fields">${extra}</div>`:""}</div>`;
      });
      return `<div class="house-breaker">${breakerTag(c)}<div><h3>${escapeHTML(c?c.name||"Unnamed circuit":"No breaker yet")}</h3><p>${countKinds(mates.map(e=>e.p))}${home().panels.length>1&&panel?" · "+escapeHTML(panel.name):""}</p></div>${c?.assignment?'<button class="button" data-house-act="breaker">Show breaker</button>':""}</div>${rows.join("")}`;
    }
    if(!floor?.rooms.length)return "";
    const names=floor.rooms.map(r=>planById(r.room).name),found=new Map();
    for(const e of names.flatMap(roomEntries))if(e.p.spot)for(const c of [e.c,e.half?.c])if(c)found.set(e.panel.id+":"+c.id,{panel:e.panel,c});
    const breakers=[...found.values()].sort((a,b)=>a.panel.id-b.panel.id||breakerOrder(a.c.assignment,b.c.assignment));
    return `<p>${breakers.length?"Tap an outlet to light up its circuit, a breaker to see only what is on it, or a room to open it.":"Tap a room to open it. Outlets light up their circuit once they have a breaker."}</p><div class="plan-tray">${breakers.map(e=>
      `<button data-house-breaker="${e.panel.id}:${e.c.id}">${breakerTag(e.c)}${escapeHTML(e.c.name||"Unnamed")}</button>`).join("")}</div>`;
  }
  // The outlets a tap could mean, nearest first.
  function spotsNear(rooms,p,scale,marks,pick,reach,entry=e=>e,shows=()=>true) {
    return withDots(rooms.flatMap(room=>houseSpots(room,entry,shows)),scale,marks,pick).map(e=>{
      const mark=markOf(e,e.at,scale,marks.small,marks.tag),{e:one,missed,half}=cellAt(e,mark,p);
      return {e:one,half,room:e.id,dot:e.dot,several:!!e.rows,missed,d:missed*100+Math.hypot(mark.x-p.x,mark.y-p.y)};
    }).filter(s=>s.missed<=reach*scale).sort((a,b)=>a.d-b.d);
  }
  function roomUnder(rooms,p) {
    return rooms.filter(({room})=>{
      const outline=floorOutline(room),b=boundsOf(cornersOf(room));
      return outline.length?insideOutline(p,outline):p.x>=b.x&&p.x<=b.x+b.w&&p.y>=b.y&&p.y<=b.y+b.h;
    }).sort((a,b)=>{const [s,t]=[a,b].map(r=>boundsOf(cornersOf(r.room)));return s.w*s.h-t.w*t.h;})[0]?.id;
  }
  function houseAt(p) {
    const {scale}=houseView.box,{rooms}=layoutFloor(currentFloor());
    const pick=houseView.edit?null:housePick(),[spot]=houseView.edit||houseView.into==="room"?[]:spotsNear(rooms,p,scale,houseMarks(scale),pick,7,undefined,seenWith(pick,houseView.wiring));
    return spot?{spot:spot.e,half:spot.half}:{room:roomUnder(rooms,p)};
  }
  function sideAt(p,corners=false) {
    const {box:{scale}}=houseView,first=corners?null:houseView.first,found=[];
    for(const {id,room} of layoutFloor(currentFloor()).rooms){
      const extra=insideOutline(p,floorOutline(room))?0:6*scale;
      for(const w of room.walls){
        const d=onWall(w,p).distance;
        if(!corners&&(!first||first.end===undefined)&&d<=22*scale)found.push({side:{room:id,wall:w.id},d:d+extra});
        if(!first||first.end!==undefined)wallEnds(w).forEach((c,end)=>{
          const d=Math.hypot(c.x-p.x,c.y-p.y);
          // A tap right on a corner means the corner, not the walls that meet there.
          if(d<=(first||corners?24:15)*scale)found.push({side:{room:id,wall:w.id,end},d:d+extra-15*scale});
        });
      }
    }
    found.sort((a,b)=>a.d-b.d);
    return (found.find(f=>first&&f.side.room!==first.room)||found[0])?.side;
  }
  function tapHouse(p) {
    const {edit,into,tool,first}=houseView;
    if(into){tapInto(p);return;}
    if(!edit){
      const hit=houseAt(p);
      if(houseView.wiring?.choose){if(hit.spot)wireTap(houseView,hit.spot.key);return;}
      if(hit.spot)pickBreaker(hit.spot.panel.id,mapOnly?mapOnly.circuit:(hit.half==="bottom"&&hit.spot.half?hit.spot.half.c:hit.spot.c)?.id,hit.spot.key);
      else if(houseView.pick){houseView.pick=houseView.wiring=null;renderHouse(false);}
      else if(hit.room)openRoom(planById(hit.room).name);
      return;
    }
    const tie=houseView.tying&&currentTie();
    if(tie){
      const side=sideAt(p,true);
      if(side)keepTie(tie,{[tie.ids.has(side.room)?"own":"other"]:side,chosen:true});
      renderHouse(false);
      return;
    }
    if(tool==="move"){const {room}=houseAt(p);houseView.pick=room?{kind:"room",id:room}:null;renderHouse(false);return;}
    let side=sideAt(p);
    // A wall that is matched already is only being looked at, unless the next one is in a room that isn't tied to it yet.
    if(side&&first&&first.end===undefined&&pairsNow().some(p=>p.matched&&(lies(p.a,first)||lies(p.b,first)))&&linkedRooms(currentFloor(),first.room).has(side.room)){houseView.first=null;side=sideAt(p);}
    if(!side||!houseView.first||side.room===first.room){houseView.first=side||null;houseView.last=0;renderHouse(false);return;}
    makeMatch(first,side);
  }
  function makeMatch(a,b) {
    // Where the walls lie on each other already, the view stays as it is.
    const there=a.end===undefined&&pairOf(pairsNow(),a,b);
    houseView.first=null;
    if(!there)houseView.zoomed=false;
    if(changeHouse(floor=>addMatch(floor,a,b))){houseView.last=currentFloor().joins.at(-1).id;renderHouse(!there);}
  }
  // One room gets the side of a wall that the other room has.
  function takeSide(pair,side) {
    const [me,it]=side==="a"?[pair.a,pair.b]:[pair.b,pair.a],floors=copy(houseFloors()),was=copySide(planById(me.room),me.ids[0],planById(it.room));
    if(was){houseView.history.push({floors,others:[was]});save();}
    // The walls of the other room can be different ones now.
    if(houseView.first)houseView.first={room:me.room,wall:me.ids[0]};
    renderHouse(false);
  }
  function pickBreaker(panel,circuit,key="") {
    houseView.pick={panel,circuit,key};
    houseView.wiring=null;
    renderHouse(false);
    el("housePanel").scrollTop=0;
  }
  const placeInHouse = at => placeIn(el("houseCanvas"),houseView.box,at);
  function zoomHouse(place,at,scale) {
    moveView(el("houseCanvas"),houseView,place,at,scale);
    drawHouse(false);
  }
  function houseDown(e) {
    if(!houseView?.box||e.button||!currentFloor()?.rooms.length)return;
    const view=houseView,at={x:e.clientX,y:e.clientY};
    e.preventDefault();
    if(document.activeElement?.closest?.("#houseDialog"))document.activeElement.blur();
    if(e.isPrimary){cancelHouseDrag();view.touches.clear();view.pinch=null;}
    view.gliding=null;
    view.touches.set(e.pointerId,at);
    el("houseCanvas").setPointerCapture(e.pointerId);
    if(view.touches.size>1){cancelHouseDrag();startPinch(el("houseCanvas"),view);}
    else{
      // Only a room that is selected moves with the finger. Anywhere else the map does.
      const place=placeInHouse(at),picked=view.edit&&view.tool==="move"&&!view.tying&&view.pick?.kind==="room"?view.pick.id:0,room=picked&&houseAt(place).room===picked?picked:0;
      view.drag={at,place,room,before:copy(houseFloors()),moved:false};
    }
  }
  function houseMove(e) {
    const view=houseView;
    if(!view?.touches.has(e.pointerId))return;
    const at={x:e.clientX,y:e.clientY},{drag,pinch}=view;
    view.touches.set(e.pointerId,at);
    if(pinch){movePinch(el("houseCanvas"),view);drawHouse(false);}
    else if(drag){
      if(!drag.moved&&Math.hypot(at.x-drag.at.x,at.y-drag.at.y)<6)return;
      drag.moved=true;
      if(!drag.room){zoomHouse(drag.place,at,view.box.scale);return;}
      const tie=tieFor(currentFloor(),layoutFloor(currentFloor()).rooms,drag.room);
      if(tie&&!tie.chosen)houseTies.delete(tie.key);
      const p=placeInHouse(at);
      home().floors=copy(drag.before);
      const floor=currentFloor();
      // Rooms that share a wall travel together. Along a wall matched only by its line, a room can slide.
      for(const axis of ["x","y"]){
        const ids=linkedRooms(floor,drag.room,axis);
        for(const r of floor.rooms)if(ids.has(r.room))r[axis]+=Math.round(p[axis]-drag.place[axis]);
      }
      view.pick={kind:"room",id:drag.room};
      drawHouse(false);
    }
  }
  function houseUp(e) {
    const view=houseView;
    if(!view?.touches.delete(e.pointerId))return;
    if(view.pinch){endPinch(el("houseCanvas"),view);return;}
    const {drag}=view;
    view.drag=null;
    if(!drag)return;
    if(!drag.moved)tapHouse(drag.place);
    else if(drag.room){
      const after=houseFloors(),moved=["x","y"].map(axis=>linkedRooms(currentFloor(),drag.room,axis)),nameOf=p=>[p.a,p.b].map(s=>s.room+":"+s.ids[0]).join("+");
      const odd=()=>pairsNow().filter(p=>p.matched&&moved.some(ids=>ids.has(p.a.room)!==ids.has(p.b.room))&&facesOf(p)),apart=odd();
      home().floors=drag.before;
      const old=odd().map(nameOf),fresh=apart.find(p=>!old.includes(nameOf(p)));
      if(changeHouse(()=>{home().floors=after;})&&fresh)notify(`${planById(fresh.a.room).name} and ${planById(fresh.b.room).name} don’t line up here anymore. Undo puts them back.`);
    }
  }
  function cancelHouseDrag() {
    const {drag}=houseView;
    houseView.drag=null;
    if(drag?.moved&&drag.room){home().floors=drag.before;renderHouse(false);}
  }
  function houseAction(action) {
    const {pick}=houseView;
    if(action==="cancel"){houseView.first=null;renderHouse(false);}
    else if(action==="disarm"){houseView.arm="";renderHouse(false);}
    else if(action==="tie"||action==="tied"){houseView.tying=action==="tie";renderHouse(false);}
    else if(action==="apart"){Object.assign(houseView,{tool:"move",pick:{kind:"room",id:houseView.placed},last:0});renderHouse();}
    else if(action==="open")openRoom(planById(pick.id).name);
    else if(action==="matchall"){
      let count=0;
      houseView.first=null;houseView.last=0;
      if(changeHouse(floor=>{count=matchTouching(floor);}))notify(count?`${count} wall${count===1?"":"s"} matched.`:"These would stretch the rooms too much. Check the room measurements first.",!!count);
    }
    else if(action==="turn")changeHouse(floor=>turnRooms(floor,pick.id,1));
    else if(action==="take"){
      houseView.pick=null;
      changeHouse(floor=>{floor.rooms=floor.rooms.filter(r=>r.room!==pick.id);floor.joins=floor.joins.filter(j=>j.a!==pick.id&&j.b!==pick.id);});
    }else if(action==="erase"){
      const floor=currentFloor();
      if(floor.rooms.length&&!confirm(`Delete ${floor.name}? Its rooms keep their own plans.`))return;
      changeHouse(()=>{home().floors=houseFloors().filter(f=>f.id!==floor.id);});
      if(!houseFloors().length)editHouse("");
    }else if(action==="breaker"){
      const c=circuitOf(housePicked()),panel=panelById(housePicked().panel);
      el("houseDialog").close();
      if(panel!==state)choosePanel(panel.id);
      setMobileView("layout");jumpTo(c.assignment);
    }
  }
  function wireHouse() {
    const dialog=el("houseDialog"),canvas=el("houseCanvas");
    // The same buttons to add something as in a room.
    el("houseTools").insertAdjacentHTML("beforeend",[...el("planTools").querySelectorAll("[data-add]")].map(b=>b.outerHTML).join(""));
    el("houseEdit").onclick=()=>{if(houseMode())stopEditing();else editHouse(currentFloor()?.rooms.length?houseHabit:"arrange");};
    el("houseStart").onclick=()=>editHouse("arrange");
    el("houseMode").onclick=e=>{const mode=e.target.closest("button")?.dataset.mode;if(mode&&mode!==houseMode())editHouse(mode);};
    el("houseTable").onclick=()=>{const only=mapOnly;dialog.close();showTable(only);};
    wireOnly(el("houseOnly"),()=>houseView);
    el("houseFit").onclick=()=>{houseView.zoomed=false;drawHouse();};
    el("houseUndo").onclick=()=>{
      const last=houseView.history.pop();
      if(!last)return;
      home().floors=last.floors;
      for(const state of last.others||[])putBack(state);
      pruneFloors();
      // Someone trying out distances stays with the same building.
      const {pick}=houseView,stays=pick?.kind==="room"&&currentFloor()?.rooms.some(r=>r.room===pick.id);
      Object.assign(houseView,{pick:stays?pick:null,first:null,last:0,tying:false});
      save();renderHouse();
    };
    el("houseTools").onclick=e=>{const {tool,show,add}=e.target.closest("button")?.dataset||{};if(show)toggleShown(show,houseView);else if(add){houseView.arm=houseView.arm===add?"":add;renderHouse(false);}else if(tool){Object.assign(houseView,{tool,pick:null,first:null,last:0,tying:false});renderHouse();}};
    el("houseAway").onclick=e=>{
      const id=Number(e.target.closest("[data-away]")?.dataset.away),{rooms}=id?layoutFloor(currentFloor()):{};
      if(id)glide(houseView,frameBuilding(rooms,id,canvas.clientWidth||360,canvas.clientHeight||360),()=>{if(houseView)drawHouse(false);});
    };
    el("houseFloors").onclick=e=>{
      const id=e.target.closest("[data-floor]")?.dataset.floor;
      if(id==="new"){changeHouse(()=>{houseView.floor=addFloor()||houseView.floor;});showFloor(houseView.floor);}
      else if(id)showFloor(Number(id));
    };
    el("housePanel").onclick=e=>{
      const button=e.target.closest("button");
      if(!button)return;
      const {place,houseAct,unjoin,houseBreaker,houseOutlet,houseRoom,houseInto,tieFlip,matchPair,takeSide:copied,pair,slide}=button.dataset;
      if(isWiring(button.dataset))wireAct(houseView,button.dataset);
      else if(tieFlip)setTie(tieFlip,-currentTie().sign[tieFlip]);
      else if(matchPair)makeMatch(...pairSides(layoutFloor(currentFloor()).rooms,pairsNow()[matchPair]));
      else if(copied){const [at,side]=copied.split(":");takeSide(pairsNow()[at],side);}
      else if(slide){
        const {room,ids,axis,by}=slideFor(currentFloor(),pairsNow()[slide]);
        if(changeHouse(floor=>{for(const r of floor.rooms)if(ids.has(r.room))r[axis]+=by;}))notify(`${planById(room).name} lines up again.`,true);
      }
      else if(pair){
        // Up close, so it shows what is different.
        const {a,ends:[p,q]}=pairsNow()[pair],c={x:(p.x+q.x)/2,y:(p.y+q.y)/2};
        Object.assign(houseView,{first:{room:a.room,wall:a.ids[0]},last:0});
        renderHouse(false);
        glide(houseView,boxAround([p,q,{x:c.x-50,y:c.y-50},{x:c.x+50,y:c.y+50}],canvas.clientWidth||360,canvas.clientHeight||360,64),()=>{if(houseView)drawHouse(false);});
      }
      else if(place)placeOnFloor(Number(place));
      else if(houseInto)enterRoom(Number(houseInto));
      else if(houseRoom){houseView.pick={kind:"room",id:Number(houseRoom)};renderHouse(false);}
      else if(houseAct)houseAction(houseAct);
      else if(unjoin)changeHouse(floor=>{floor.joins=floor.joins.filter(j=>j.id!==Number(unjoin));});
      else if(houseBreaker){const [panel,circuit]=houseBreaker.split(":").map(Number);showOnly(houseView,{panel,circuit});}
      else if(houseOutlet){
        const mate=houseMates().find(e=>e.key===houseOutlet);
        houseView.pick={...housePicked(),key:houseOutlet};
        if(mate.floor&&mate.floor!==currentFloor())showFloor(mate.floor.id);else renderHouse(false);
      }
    };
    el("housePanel").onchange=e=>{
      const id=Number(e.target.dataset.joinKind),name=e.target.value.trim();
      const tied=e.target.dataset.tieFeet||e.target.dataset.tieInches;
      if(tied)setTie(tied);
      else if(id)changeHouse(floor=>{floor.joins.find(j=>j.id===id).kind=e.target.value;});
      else if(e.target.id==="floorName")changeHouse(floor=>{if(name)floor.name=name;});
    };
    el("housePanel").onkeydown=e=>{if(e.key==="Enter"&&e.target.matches("input"))e.target.blur();};
    canvas.onpointerdown=houseDown;
    canvas.onpointermove=houseMove;
    canvas.onpointerup=houseUp;
    canvas.onpointercancel=e=>{
      if(!houseView?.touches.delete(e.pointerId))return;
      cancelHouseDrag();
      if(houseView.pinch)endPinch(canvas,houseView);
    };
    canvas.addEventListener("wheel",e=>{
      if(!houseView?.box)return;
      e.preventDefault();
      const at={x:e.clientX,y:e.clientY};
      zoomHouse(placeInHouse(at),at,wheelZoom(e,houseView.box.scale));
    },{passive:false});
    dialog.onkeydown=e=>{
      if(houseView?.edit&&!e.target.matches("input,select")&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z"){e.preventDefault();el("houseUndo").click();}
    };
    // From a room, closing the whole house goes back there.
    dialog.addEventListener("click",e=>{if(houseView?.back&&e.target.closest("[data-close]")){e.stopPropagation();backToRoom();}});
    dialog.oncancel=e=>{
      const view=houseView;
      if(e.target!==dialog||!view||!(view.edit||view.into||view.pick||view.back))return;
      e.preventDefault();
      if(view.back&&!view.drag&&!view.wiring?.ask)backToRoom();
      else if(view.drag){cancelHouseDrag();view.touches.clear();}
      else if(view.tying){view.tying=false;renderHouse(false);}
      else if(view.wiring){if(view.wiring.ask)view.wiring.ask="";else stopWiring(view);renderHouse(false);}
      else if(view.first||view.pick){view.first=view.pick=null;renderHouse(false);}
      else if(view.arm){view.arm="";renderHouse(false);}
      else stopEditing();
    };
    dialog.onclose=e=>{if(e.target===dialog&&!dialog.open){houseView=null;closeOnly();renderBoard();backToPicker();}};
    new ResizeObserver(()=>{if(houseView&&!houseView.drag&&!houseView.pinch)drawHouse();}).observe(canvas);
  }
  function wirePlans() {
    wireHouse();
    wireWall();
    el("addRoomBtn").onclick=()=>openRoomForm();
    el("planDraw").onclick=()=>openRoomForm(planView.name);
    el("roomForm").onsubmit=saveRoomForm;
    el("roomForm").onchange=()=>el("roomSizes").hidden=el("roomForm").querySelector('[name="roomShape"]:checked').value==="blank";
    el("roomSearch").oninput=renderBoard;
    el("roomGroups").onclick=e=>{
      const card=e.target.closest(".room-card");
      if(!card)return;
      if("house" in card.dataset)openHouse();
      else if(card.dataset.homeless){
        const id=Number(card.dataset.homeless);
        if(state.id!==id)choosePanel(id);
        openPicker(true);el("pickFilter").value="missing";renderPicker();
      }else openRoom(card.dataset.room);
    };
    const dialog=el("planDialog"),canvas=el("planCanvas");
    el("planEdit").onclick=()=>{if(planView.edit)stopEditing();else editPlan("room");};
    el("placeGo").onclick=placeOutlets;
    el("existingText").oninput=()=>{renderExisting();el("existingList").scrollTop=0;};
    el("existing").onkeydown=listKeys("existingText","existingList");
    el("existingList").onclick=e=>{const what=e.target.closest("button")?.dataset.existing;if(what)addExisting(what);};
    el("planUndo").onclick=()=>{
      const last=planView.history.pop();
      if(!last)return;
      restorePlan(last);planView.pick=null;planView.added="";
      // What it takes back is something someone can see happen.
      if(last.edit&&last.edit!==planView.edit)Object.assign(planView,{edit:last.edit,tool:"move"});
      const made=undoAdding(last);
      if(last.gone)panelById(last.gone.panel)?.points.push(last.gone.point);
      if(made||last.gone)renderAll();else{save();renderPlan();}
    };
    el("planMode").onclick=e=>{const mode=e.target.closest("button")?.dataset.mode;if(mode&&mode!==planView.edit)editPlan(mode);};
    readShown();
    for(const id of ["planTools","houseTools"])el(id).insertAdjacentHTML("beforeend",showButtons());
    el("planTools").onclick=e=>{const {tool,add,show}=e.target.closest("button")?.dataset||{};if(show)toggleShown(show,planView);else if(add)addSpot(add);else if(tool)setTool(tool);};
    el("planPanel").onclick=e=>{
      const button=e.target.closest("button");
      if(!button)return;
      const {entry,add,planAct}=button.dataset;
      if(isWiring(button.dataset))wireAct(planView,button.dataset);
      else if(entry){if(planView.pick?.id===entry)planView.pick=null;else{pickSpot(entry);showSpot();}renderPlan();}
      else if(add)addSpot(add);
      else if(planAct)planAction(planAct);
    };
    el("planPanel").onchange=e=>changePlanField(e.target);
    el("planPanel").onkeydown=e=>{if(e.key==="Enter"&&e.target.matches("input"))e.target.blur();};
    canvas.onpointerdown=planDown;
    canvas.onpointermove=planMove;
    canvas.onpointerup=planUp;
    canvas.onpointercancel=e=>{
      if(!planView?.touches.delete(e.pointerId))return;
      cancelPlanDrag();
      if(planView.pinch)endPinch(canvas,planView);
    };
    canvas.addEventListener("wheel",e=>{
      if(!planView?.box||!roomPlan(planView.name))return;
      e.preventDefault();
      if(!planView.drag)zoomPlan(placeOnPlan(e),{x:e.clientX,y:e.clientY},wheelZoom(e,planView.box.scale));
    },{passive:false});
    el("planWide").onclick=()=>{if(planView.edit)editInHouse();else wholeHouse();};
    el("planFit").onclick=()=>{planView.zoomed=false;drawPlan();};
    dialog.onkeydown=e=>{
      if(!planView?.edit||e.target.matches("input,select"))return;
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z"){e.preventDefault();el("planUndo").click();}
      else if(["Delete","Backspace"].includes(e.key)&&planView.pick){e.preventDefault();deletePicked();}
    };
    // Escape steps back out of a selection and editing before closing the room.
    dialog.oncancel=e=>{
      if(e.target!==dialog||!planView?.edit&&!planView?.wiring)return;
      e.preventDefault();
      if(planView.wiring){if(planView.wiring.ask)planView.wiring.ask="";else stopWiring(planView);renderPlan();}
      else if(planView.drag)cancelPlanDrag();
      else if(planView.pick||planView.tool!=="move")setTool("move");
      else el("planEdit").click();
    };
    wireOnly(el("planOnly"),()=>planView);
    dialog.onclose=e=>{if(e.target===dialog&&!dialog.open){planView=null;closeOnly();renderBoard();if(houseView)renderHouse(false);backToPicker();}};
    new ResizeObserver(()=>{if(planView&&!planView.drag&&!planView.pinch)drawPlan();}).observe(canvas);
  }
  function wireWorkspace(){
    for(const b of document.querySelectorAll(".undo-batch"))b.onclick=undoMove;
    el("openCircuitTable").onclick=()=>setMobileView("circuits");
    el("closeCircuitTable").onclick=()=>setMobileView("layout");
    for(const node of document.querySelectorAll("[data-icon]"))node.innerHTML=icon(node.dataset.icon);
    el("quickPanels").onclick=e=>{
      const button=e.target.closest("button");
      if(button){choosePanel(Number(button.dataset.panel));setMobileView("layout");}
    };
    el("outletStat").onclick=()=>setMobileView("points");
    el("reviewStat").onclick=()=>openFinder(true);
    el("findBtn").onclick=()=>openFinder();
    document.addEventListener("keydown",e=>{
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"&&!document.querySelector("dialog[open]")&&!document.body.classList.contains("locked")){
        e.preventDefault();openFinder();
      }
    });
    el("findText").oninput=renderFinder;
    el("finder").onkeydown=listKeys("findText","findResults");
    el("findResults").onclick=e=>{
      const btn=e.target.closest("button");
      if(!btn)return;
      el("finder").close();
      if(btn.dataset.go)return;
      if(btn.dataset.room){openRoom(btn.dataset.room);return;}
      if(state.id!==Number(btn.dataset.panel))choosePanel(Number(btn.dataset.panel));
      const c=circuitFor(Number(btn.dataset.cid)),p=state.points.find(p=>p.id===Number(btn.dataset.pid));
      if(c?.assignment){
        setMobileView("layout");jumpTo(c.assignment);
        if(reviewing&&verificationOf(p||c).status==="needs-recheck")openConfirm(c);
      }else if(p)editPoint(p);
      else if(c)openCircuitDetail(c.id);
    };
    el("roomView").onclick=()=>{if(tableOnly){tableOnly=null;applyTableSearch("points");}showRooms();};
    el("listView").onclick=()=>showRooms(false);
    wirePlans();
    el("pointForm").onsubmit=savePoint;
    el("editKind").onchange=()=>{renderIcons(!iconEditing);renderHalves();};
    el("editHalves").onclick=()=>{el("editBottom").value=el("editCircuit").value;renderHalves(true);el("editBottom").focus();};
    el("iconNow").onclick=()=>renderIcons(el("iconGrid").hidden);
    el("iconGrid").onclick=e=>{
      const button=e.target.closest("button");
      if(!button)return;
      iconEditing=button.dataset.icon;
      renderIcons(false);
      el("iconNow").focus();
    };
    el("deletePoint").onclick=()=>{
      const p=pointEditing;
      if(!p||!confirm(`Delete ${pointName(p)}? Its number will not be reused.`))return;
      el("pointEditor").close();
      changeWithUndo(`${pointName(p)} deleted.`,()=>deletePointRecord(p));
    };
    new ResizeObserver(measureCard).observe(el("breakerCard"));
    el("closeCard").onclick=unpick;
    document.addEventListener("click",e=>{
      const act=e.target.closest("[data-do]")?.dataset.do;
      if(act)breakerAct(act,!!e.target.closest("#circuitDetailDialog"));
      // Tapping beside everything puts the card away.
      else if(picked&&document.body.dataset.mobileView==="layout"&&!e.target.closest(".panel-stack,.side-area,dialog,button,a,label,input,select"))unpick();
    });
    document.addEventListener("keydown",e=>{
      if(e.key==="Escape"&&picked&&!document.querySelector("dialog[open]")&&!e.target.matches("input,select,textarea"))unpick();
    });
    document.addEventListener("click",e=>{
      const button=e.target.closest("[data-edit-point]");
      if(!button)return;
      const panel=Number(button.dataset.editPanel);
      if(panel&&panel!==state.id)choosePanel(panel);
      editPoint(state.points.find(p=>p.id===Number(button.dataset.editPoint)));
    });
    el("confirmList").onchange=e=>{
      const id=Number(e.target.dataset.tick);
      if(e.target.checked)confirming.ticked.add(id);else confirming.ticked.delete(id);
      updateConfirm();
    };
    el("confirmView").onclick=e=>{const view=e.target.closest("button")?.dataset.view;if(view&&view!==confirming.view)showConfirm(view);};
    el("confirmDialog").onclose=()=>{if(!el("confirmDialog").open&&pickWay===confirmWay)pickMap=null;};
    el("confirmList").onclick=e=>{
      if(!e.target.closest("[data-tick-all]"))return;
      for(const box of el("confirmList").querySelectorAll("[data-tick]")){box.checked=true;confirming.ticked.add(Number(box.dataset.tick));}
      updateConfirm();
    };
    el("confirmSave").onclick=()=>{
      const c=state.id===confirming.panel&&circuitFor(confirming.circuit);
      el("confirmDialog").close();
      if(c)saveConfirm(c,confirming.ticked,confirming.added);
    };
    el("tableOnly").onclick=e=>{
      const to=e.target.closest("button")?.dataset.only;
      if(to==="map")openHouse({panel:tableOnly.panel,circuit:tableOnly.circuit});
      else if(to==="assign"){pointAt(circuitFor(tableOnly.circuit).assignment);openPicker();}
      else if(to===""){tableOnly=null;applyTableSearch("points");}
    };
    el("organizeBtn").onclick=()=>openPicker(true);
    el("picker").onclose=()=>{if(!el("picker").open){draft=pickMap=placing=null;delete el("picker").dataset.typing;}};
    wirePickMap();
    // Which field the keyboard is for. This stays until the keyboard is gone: when a tap on an outlet takes the focus away,
    // nothing may move under the finger.
    for(const id of ["targetRoom","pickerName","pickSearch"])el(id).onfocus=()=>{el("picker").dataset.typing=id==="pickSearch"?"search":"name";};
    el("pickSearch").oninput=el("pickFilter").onchange=renderPicker;
    el("pickAdd").onclick=()=>editPoint();
    el("pickGroups").onclick=e=>{
      const tile=e.target.closest("[data-point]"),all=e.target.closest("[data-toggle-room]");
      if(!tile&&!all)return;
      const buttons=all?[...all.closest("section").querySelectorAll("[data-point]")]:[tile];
      const deselect=buttons.every(b=>draft.chosen.has(Number(b.dataset.point)));
      for(const b of buttons){
        const id=Number(b.dataset.point);
        if(deselect)draft.chosen.delete(id);else draft.chosen.add(id);
        b.setAttribute("aria-pressed",!deselect);
      }
      if(el("pickFilter").value==="selected"){renderPicker();return;}
      const group=buttons[0].closest("section");
      group.querySelector("[data-toggle-room]").textContent=group.querySelector('[aria-pressed="false"]')?"Select all":"Deselect all";
      updatePickSummary();
    };
    el("applyPick").onclick=reviewLinks;
    el("confirmMoveLinks").onclick=()=>{el("confirmLinks").close();commitPicker();};
  }

  function updateWarning(row,c) {
    row.classList.toggle("row-warning",danger(c)); row.querySelector(".wire-warning").textContent = danger(c) ? "Check wire" : "";
  }
  function changeCircuit(c,field,value) {
    const previousAssignment=c.assignment,previousVoltage=c.voltage;
    if (field==="voltage") {
      if(feederChildren(state.id,c.id).length && Number(value)!==240){notify("A circuit feeding a subpanel must stay 240 V. Reassign the subpanel first.");return false;}
      c.voltage=Number(value);
      if (!isCompatible(c.voltage,c.assignment)) { c.assignment=""; notify(`Circuit unassigned: ${c.voltage} V requires a ${c.voltage === 240 ? "double-pole or quad center" : "single-pole, tandem, or quad outer"} position.`); }
    } else if (field==="wire") {
      const [gauge,metal]=value.split(" ");
      c.gauge=gauge;
      if (metal==="aluminum") c.metal=metal; else delete c.metal;
    } else if (field==="metal") {
      if (value) c.metal=value; else delete c.metal;
      if (c.gauge && !wireLimit(c)) {notify(`There is no ${c.metal||"copper"} wire that thin on the list, so ${sizeWords(c.gauge)} was cleared. Pick its size again.`);c.gauge="";}
    } else if (["name","gauge","labelMode"].includes(field)) c[field]=value;
    else return false;
    if (!c.assignment && previousAssignment && c.amps) c.previousAmps=c.amps;
    normalizeRatings(state);
    if(c.assignment!==previousAssignment || c.voltage!==previousVoltage){invalidateMapping(c);for(const p of pointsFor(c.id))invalidateMapping(p);}
    if(!c.assignment) for(const child of feederChildren(state.id,c.id)) child.parentCircuitId=null;
    if (["gauge","metal","wire"].includes(field) && danger(c)) notify(wireAlert(c,c.amps));
    return true;
  }
  function removeCircuit(id) {
    const c=circuitFor(id);
    if(!c)return;
    const linked=pointsOn(id).length,subpanels=feederChildren(state.id,id).length;
    if(!confirm(`Delete ${c.name||"this circuit"}${c.assignment?` at breaker ${c.assignment}`:""}?${linked?` Its ${linked} outlet${linked===1?"":"s"} will have no circuit.`:""}${subpanels?` ${subpanels} subpanel feeder link${subpanels===1?"":"s"} will be cleared.`:""}`))return;
    changeWithUndo(`${c.name||"Circuit"} deleted.`,()=>deleteCircuitRecord(c));
  }
  // Drawing a large home takes a moment, so it waits for a pause in typing.
  let quietTimer=null;
  function whenQuiet(draw,now) {
    clearTimeout(quietTimer);
    if (now) draw(); else quietTimer=setTimeout(draw,250);
  }
  function updateCircuit(target,commit) {
    const row=target.closest("tr"); if (!row) return;
    const c=circuitFor(Number(row.dataset.circuitId)),field=target.dataset.field;
    if (!c || !field) return;
    if (field==="assignment") {
      if (!assignCircuit(c,target.value)) renderRows();
      return;
    }
    if (!changeCircuit(c,field,target.value)) { renderRows(); return; }
    save(); updateWarning(row,c);
    whenQuiet(()=>{
      renderPanel(); renderTotals();
      if (field==="name" || field==="voltage") {renderNavigation();renderPointRows();}
    },commit);
    if (commit && (field==="voltage" || sorts.circuits.key===(field==="wire"?"gauge":field))) renderRows();
    else if (commit && field==="name" && c.assignment) {
      for (const option of el("circuitRows").querySelectorAll(`option[value="${c.assignment}"]`)) {
        if (option.closest("tr")!==row) option.textContent = `${c.assignment}${c.amps?" · "+c.amps+" A":""} ⇄ ${c.name || "Unnamed"}`;
      }
    }
    if(commit)applyTableSearch("circuits");
  }
  function updatePoint(target,commit) {
    const row=target.closest("tr"); if (!row) return;
    const p=state.points.find(item=>item.id===Number(row.dataset.pointId)),field=target.dataset.pointField;
    if (!p || !field) return;
    if (field==="circuitId") {
      const next=target.value ? Number(target.value) : null;
      linkPoint(p,next);
    }
    else if(field==="room"&&commit){
      setRoom(p,target.value.trim());
      roomOptions();renderBoard();
    }else p[field]=target.value;
    if(commit&&field==="name")numberPoint(p);
    save(); whenQuiet(renderPanel,commit);
    if (commit && (field==="circuitId" || sorts.points.key===field)) renderPointRows();
    if(commit)applyTableSearch("points");
  }
  function printedLabel(key) {
    const c=circuitAt(key), amps=state.ratings[key];
    const name=unusedAt(key)?emptyWord(key):printCircuit(c);
    return amps ? `${name} · ${amps} A` : name;
  }
  function printSlot(n) {
    const type=kind(n);
    if (type==="tandem") return `<td class="paper-num${n%2===0?" paper-right":""}"><div>${n}a</div><div>${n}b</div></td><td class="paper-description"><div>${printedLabel(`${n}a`)}</div><div>${printedLabel(`${n}b`)}</div></td>`;
    if (type==="quad") return `<td class="paper-num paper-quad-cell${n%2===0?" paper-right":""}" rowspan="2"><div class="paper-quad">${keysAt(n).map(key=>`<div>${escapeHTML(key)}</div>`).join("")}</div></td><td class="paper-description paper-quad-cell" rowspan="2"><div class="paper-quad">${keysAt(n).map(key=>`<div>${printedLabel(key)}</div>`).join("")}</div></td>`;
    const label=designation(n);
    const span=type==="double" ? ' rowspan="2"' : "";
    return `<td class="paper-num${n%2===0?" paper-right":""}"${span}>${label}</td><td class="paper-description"${span}>${printedLabel(label)}</td>`;
  }
  function printCircuit(c) {
    if (!c) return "—";
    const points=pointsOn(c.id);
    return c.labelMode === "points" ? (points.length ? points.map(p=>escapeHTML(nameOn(p,c.id))).join(" · ") : "No outlets linked") : escapeHTML(c.name || "Unnamed circuit");
  }
  function printPanels(scope) {
    if(scope==="panel") return [state];
    const list=[];
    function visit(panel){list.push(panel);for(const child of home().panels.filter(p=>p.parentPanelId===panel.id))visit(child);}
    if(scope==="branch") visit(state);
    else for(const panel of home().panels.filter(p=>p.kind==="main"))visit(panel);
    return list;
  }
  function printHead(table,key,label) {
    const active=sorts[table].key===key;
    return `<th${active?` aria-sort="${sorts[table].dir===1?"ascending":"descending"}"`:""}>${label}${active?` <span class="print-sort-arrow">${sorts[table].dir===1?"▲":"▼"}</span>`:""}</th>`;
  }
  function printSortNote(table) {
    const labels=table==="circuits"?{assignment:"Breaker",name:"Circuit",voltage:"Voltage",amps:"Amps",gauge:"Wire",labelMode:"Directory shows"}:{circuitId:"Breaker",name:"Name",location:"Room and location",id:"No."};
    return `<span class="print-sort-note">Sorted by ${labels[sorts[table].key]} ${sorts[table].dir===1?"▲":"▼"}</span>`;
  }
  function printPanel(panel) {
    const previous=state;state=panel;
    try {
      let grid="";
      for(let r=0;r<state.spaces/2;r++) { grid+="<tr>"; for(let col=0;col<2;col++){const n=r*2+col+1;if(owner(n)===n) grid+=printSlot(n);} grid+="</tr>"; }
      const records=sortedRows("circuits").map(c=>`<tr><td>${escapeHTML(c.assignment||"—")}</td><td>${escapeHTML(c.name||"—")}</td><td>${c.voltage} V</td><td>${c.amps?c.amps+" A":"—"}</td><td class="${danger(c)?"print-warning":""}">${escapeHTML(wireWords(c)||"—")}</td></tr>`).join("");
      const pointRecords=sortedRows("points").map(p=>`<tr><td>${escapeHTML([p.circuitId,...(ownHalf(p)?[p.bottom.circuitId]:[])].map(id=>circuitFor(id)?.assignment||"—").join(" + "))}</td><td>${escapeHTML(pointName(p,true))}</td><td>${escapeHTML([p.room,p.location].filter(Boolean).join(" · ")||"—")}</td><td>${p.id}</td></tr>`).join("");
      const circuitHeads=[["assignment","Breaker"],["name","Circuit"],["voltage","Voltage"],["amps","Amps"],["gauge","Wire"]].map(([key,label])=>printHead("circuits",key,label)).join("");
      const pointHeads=[["circuitId","Breaker"],["name","Name"],["location","Room and location"],["id","No."]].map(([key,label])=>printHead("points",key,label)).join("");
      const feeder=panel.kind==="sub"?home().panels.find(p=>p.id===panel.parentPanelId):null;
      const feederCircuit=feeder?.circuits.find(c=>c.id===panel.parentCircuitId);
      let feedValid=false;
      if(feeder)try{validateFeeder(feeder.id,panel.parentCircuitId,panel.id,panel);feedValid=true;}catch{}
      const source=feeder?`<div class="paper-source${feedValid?"":" print-warning"}">${feedValid?"Fed from":"Feeder needs correction · source"} ${escapeHTML(feeder.name||"Untitled panel")}${feedValid?` · breaker ${escapeHTML(feederCircuit.assignment)}`:""}</div>`:"";
      return `<article class="print-panel${state.spaces>42?" compact dense":state.spaces>32?" compact":""}"><div class="paper-sheet"><div class="paper-title"><div><span class="paper-kicker">ELECTRICAL PANEL · ${escapeHTML(home().name)}</span><h1>${escapeHTML(state.name||"Untitled panel")}</h1>${source}</div><div class="paper-title-meta">DIRECTORY<br>${state.spaces} SPACES<br>${new Date().toLocaleDateString()}</div></div><table class="paper-panel"><colgroup><col class="paper-no-col"><col><col class="paper-no-col"><col></colgroup><thead><tr><th>No.</th><th>Circuit / destination</th><th>No.</th><th>Circuit / destination</th></tr></thead><tbody>${grid}</tbody></table></div>${state.circuits.length||state.points.length?`<div class="paper-detail"><div class="paper-detail-header"><span>PANELBOOK · ${escapeHTML(home().name)}</span><h2>${escapeHTML(state.name||"Untitled panel")} · Circuits &amp; outlets</h2></div>${state.circuits.length?`<h3>Circuits ${printSortNote("circuits")}</h3><table class="paper-index"><thead><tr>${circuitHeads}</tr></thead><tbody>${records}</tbody></table>`:""}${state.points.length?`<h3>Outlets, switches and lights ${printSortNote("points")}</h3><table class="paper-index points-index"><thead><tr>${pointHeads}</tr></thead><tbody>${pointRecords}</tbody></table>`:""}</div>`:""}</article>`;
    } finally {state=previous;}
  }
  function buildPrint(scope="panel") {el("printDirectory").innerHTML=printPanels(scope).map(printPanel).join("");}
  function print(scope) {buildPrint(scope);document.body.dataset.print="directory";window.print();}
  function openScopeDialog(mode) {
    scopeMode=mode;
    const printing=mode==="print";
    el("scopeTitle").textContent=printing?"What would you like to print?":"What would you like to export?";
    el("scopeDescription").textContent=printing?"Choose which panel directories to include.":"Choose how much of your data to save as JSON.";
    const choices=printing?[["panel","Current panel"],["branch","Current panel + subpanels"],["home","All panels in this home"]]:[["panel","Current panel"],["home","Current home"],["everything","Everything"]];
    el("scopeChoices").innerHTML=choices.map(([value,label],index)=>`<label><input type="radio" name="scopeOption" value="${value}"${index===0?" checked":""}>${label}</label>`).join("");
    el("scopeConfirmBtn").textContent=printing?"Print / PDF":"Export JSON";
    const dialog=el("scopeDialog");dialog.returnValue="";dialog.showModal();
  }
  function exportJSON(scope) {
    const payload=scope==="panel"?{version:4,scope,panel:state,homeName:home().name}:scope==="home"?{version:4,scope,home:home()}:{version:4,scope:"everything",workbook};
    const slug=value=>(value||"untitled").trim().replace(/[^a-z0-9_-]+/gi,"-").slice(0,45)||"untitled";
    const fileName=scope==="panel"?`panelbook-panel-${slug(state.name)}.json`:scope==="home"?`panelbook-home-${slug(home().name)}.json`:"panelbook-everything.json";
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json"});const url=URL.createObjectURL(blob);
    const a=document.createElement("a");a.href=url;a.download=fileName;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  function chosenFeeder(parentId,feederId,childId=null,child=null) {
    const value=el(feederId).value;
    validateFeeder(el(parentId).value,value,childId,child);
    return Number(value);
  }
  function showConvertDialog() {
    const blocked=descendants(state.id);
    const options=home().panels.filter(p=>!blocked.has(p.id));
    if(!options.length){notify("Add another main panel before converting this one to a subpanel.");return;}
    el("convertParent").innerHTML=options.map(p=>`<option value="${p.id}">${escapeHTML(p.name||"Untitled panel")}</option>`).join("");
    el("convertParent").value=String(options.find(p=>p.kind==="main")?.id??options[0].id);
    el("convertFeeder").innerHTML=feederOptions(el("convertParent").value,null,state.id,state);
    const dialog=el("convertDialog");dialog.returnValue="";dialog.showModal();
  }
  function convertPanel() {
    if(state.kind==="sub") {state.kind="main";state.parentPanelId=null;state.parentCircuitId=null;renderAll();notify("This panel is now a main panel.",true);return;}
    showConvertDialog();
  }
  function finishConversion() {
    const parent=panelById(Number(el("convertParent").value));
    if(!parent || descendants(state.id).has(parent.id))throw Error("Choose a source panel outside this panel’s branch.");
    const feederId=chosenFeeder("convertParent","convertFeeder",state.id,state);
    state.kind="sub";state.parentPanelId=parent.id;state.parentCircuitId=feederId;
    renderAll();notify("This panel is now a subpanel.",true);
  }
  function deletePanel() {
    const doomed=descendants(state.id);
    if(state.kind==="main" && !home().panels.some(p=>p.kind==="main" && !doomed.has(p.id))){notify("Each home needs a main panel. Add another main panel before deleting this one.");return;}
    const name=state.name||"Untitled panel";
    const extra=doomed.size-1;
    if(!confirm(`Delete ${name} with its circuits and outlets?${extra?` This also deletes the ${extra} subpanel${extra===1?"":"s"} it feeds.`:""} You can undo this right after, and Earlier versions keeps a copy.`))return;
    const parentId=state.parentPanelId;
    el("settingsDialog").close();
    changeWithUndo(`${name} deleted.`,()=>{
      home().panels=home().panels.filter(p=>!doomed.has(p.id));
      state=home().panels.find(p=>p.id===parentId)??home().panels.find(p=>p.kind==="main");
      workbook.selectedPanelId=state.id;selected=1;
    });
  }
  function updateImportFields() {
    const mode=el("panelImportChoices").querySelector('input[name="panelImportMode"]:checked')?.value;
    el("importOverwriteFields").hidden=mode!=="overwrite";
    el("importSubFields").hidden=mode!=="sub";
    el("importFeeder").required=mode==="sub";
    if(mode==="sub" && pendingPanelImport)el("importFeeder").innerHTML=feederOptions(el("importParent").value,null,null,pendingPanelImport);
    if(mode==="overwrite"){
      const target=panelById(Number(el("importTargetPanel").value));
      const children=home().panels.filter(p=>p.parentPanelId===target?.id).length;
      el("importImpact").textContent=children?`The ${children} directly linked subpanel feeder${children===1?"":"s"} will be cleared.`:"The selected panel’s circuits and outlets will be replaced.";
    }
  }
  function showPanelImportDialog(imported) {
    pendingPanelImport=imported;
    el("panelImportTitle").textContent=`Import ${imported.name||"Untitled panel"}`;
    el("importTargetPanel").innerHTML=home().panels.map(p=>`<option value="${p.id}">${escapeHTML(p.name||"Untitled panel")} · ${p.kind==="main"?"main":"subpanel"}</option>`).join("");
    el("importTargetPanel").value=String(state.id);
    el("importParent").innerHTML=home().panels.map(p=>`<option value="${p.id}">${escapeHTML(p.name||"Untitled panel")}</option>`).join("");
    el("importParent").value=String(state.id);
    el("importFeeder").innerHTML=feederOptions(state.id,null,null,imported);
    el("panelImportChoices").querySelector('input[value="main"]').checked=true;
    updateImportFields();
    const dialog=el("panelImportDialog");dialog.returnValue="";dialog.showModal();
  }
  // A copy of a panel that is still in this home must not share its switches and gang boxes.
  function freshLinks(panel,rest) {
    const used=new Set(rest.flatMap(other=>other.points.flatMap(p=>[p.link,p.box?.id])).filter(Boolean)),ids=new Map();
    const fresh=id=>{if(!used.has(id))return id;if(!ids.has(id))ids.set(id,newLink());return ids.get(id);};
    for(const p of panel.points){
      if(p.link)p.link=fresh(p.link);
      if(p.box)p.box.id=fresh(p.box.id);
      for(const part of [p,p.bottom])if(part?.switches)part.switches=part.switches.map(fresh);
    }
    return panel;
  }
  function finishPanelImport() {
    const imported=pendingPanelImport;
    if(!imported)return;
    const mode=el("panelImportChoices").querySelector('input[name="panelImportMode"]:checked')?.value;
    if(mode==="overwrite"){
      const target=panelById(Number(el("importTargetPanel").value));if(!target)throw Error("Choose a panel to replace.");
      if(!confirm(`Replace ${target.name||"Untitled panel"} and all its circuits and outlets with ${imported.name||"Untitled panel"}? The subpanels it feeds will need their feeder chosen again.`))return;
      changeWithUndo("Panel replaced.",()=>{
        Object.assign(target,freshLinks(imported,home().panels.filter(p=>p!==target)));
        for(const child of home().panels.filter(p=>p.parentPanelId===target.id))child.parentCircuitId=null;
        state=target;workbook.selectedPanelId=target.id;selected=1;
      });
    } else if(mode==="main"){
      const panel={...makePanel(allocatePanelId(),imported.name),...freshLinks(imported,home().panels)};
      home().panels.push(panel);choosePanel(panel.id);notify("Panel added as a main panel.",true);
    } else if(mode==="sub"){
      const parent=panelById(Number(el("importParent").value));if(!parent)throw Error("Choose a source panel.");
      const feeder=chosenFeeder("importParent","importFeeder",null,imported);
      const panel={...makePanel(allocatePanelId(),imported.name,"sub",parent.id),...freshLinks(imported,home().panels),parentCircuitId:feeder};
      home().panels.push(panel);choosePanel(panel.id);notify("Panel added as a subpanel.",true);
    } else throw Error("Choose an import option.");
  }
  async function importJSON(data) {
    if(data?.scope==="panel" && data.version===4){
      showPanelImportDialog(assertPanel(data.panel));return;
    }
    if(data?.version!==4 || !["home","everything"].includes(data.scope))throw Error("Import requires a Panelbook version 4 JSON export.");
    const count=data.scope==="home"?1:data.workbook?.homes?.length;
    if(!Number.isInteger(count) || count<1 || count>100)throw Error("Invalid home export.");
    if(!confirm(`Add ${count} imported home${count===1?"":"s"} to your account? Existing homes will stay available.`))return;
    await finishSaving();
    const result=await api("/api/import","POST",data);
    workbook.selectedHomeId=result.homes[0].id;workbook.selectedPanelId=result.homes[0].panels[0].id;
    await loadWorkspace();selected=1;renderAll();notify(`${count} home${count===1?"":"s"} imported.`,true);
  }
  // Tells administrators when the server itself is behind. It asks GitHub now and then, and says nothing if it can't.
  let serverUpdate=null, updating=false;
  const CHANNELS={stable:["Stable","Finished versions only."],beta:["Beta","New things sooner, with a rough edge now and then. Also gets every finished version."],
    alpha:["Alpha","Every version as soon as it is built, before anyone has tried it."]};
  async function checkVersion(how="") {
    if(!currentUser?.isAdmin||currentUser.isLocal||updating)return;
    try{showUpdate(await api("/api/update/notice"+(how&&"/"+how)));}
    catch{if(serverUpdate)showUpdate({...serverUpdate,checked:false});}
  }
  // A server that can update itself has a "self" part. Any other one is updated by whoever runs it.
  function showUpdate(answer) {
    if(updating)return;
    serverUpdate=answer;
    const release=answer.release,own=answer.self,off=!("self" in answer);
    const failed=own?.failed&&own.failed.version===release?.version;
    document.body.classList.toggle("update-ready",!!release);
    el("updateTag").hidden=!release;
    el("updateNotice").classList.toggle("ready",!!release);
    el("updateHeading").textContent=release?`Panelbook ${release.version} is available`:`Panelbook ${currentVersion}`;
    el("updateHow").textContent=release?`This server is on ${currentVersion}. `+(own?.automatic&&!failed?"The update installs by itself once Panelbook isn’t in use. Everything you saved stays.":
        own?"Updating takes a few seconds, and everything you saved stays.":
        release.beta||!currentVersion.includes("-")?"Redeploy it to update. Everything you saved stays.":
        "This is a stable version, so change the image from beta to latest, then redeploy. Everything you saved stays."):
      off?"This server doesn’t look for new versions.":
      !answer.checked?"GitHub can’t be reached right now, so there may be a newer version.":
      own?.ahead?`Newer than the newest ${CHANNELS[own.channel][0]} version. You stay on it until ${CHANNELS[own.channel][0]} has something newer.`:"Up to date.";
    el("updateNotes").hidden=!release;
    if(release)el("updateNotes").href=release.notes;
    el("updateCheckBtn").hidden=off||!!release;
    el("updateNowBtn").hidden=!release||!own;
    el("updateNowBtn").textContent=failed?"Try again":"Update now";
    showUpdateProblem(failed?`Panelbook ${release.version} didn’t start, so this server went back to ${currentVersion}. Everything you saved is still here.`:"");
    el("updateOptions").hidden=!own||!currentUser.isSuperAdmin;
    if(!own)return;
    for(const button of el("updateChannels").children){
      button.hidden=!own.channels.includes(button.dataset.channel);
      button.setAttribute("aria-pressed",String(button.dataset.channel===own.channel));
    }
    el("channelNote").textContent=CHANNELS[own.channel][1];
    el("updateAuto").checked=own.automatic;
  }
  function showUpdateProblem(text) {el("updateProblem").textContent=text;el("updateProblem").hidden=!text;}
  async function setUpdates(change) {
    try{showUpdate(await api("/api/admin/updates","POST",change));}
    catch(error){if(serverUpdate)showUpdate(serverUpdate);showUpdateProblem(error.message);}
  }
  async function updateServer() {
    const release=serverUpdate?.release,button=el("updateNowBtn"),say=text=>{el("updateHow").textContent=text;};
    if(!release||updating)return;
    const failedBefore=serverUpdate.self.failed?.at;
    let problem="";
    updating=button.disabled=true;
    button.textContent="Updating…";
    showUpdateProblem("");
    try {
      say("Saving your changes…");
      await finishSaving();
      say(`Downloading ${release.version}…`);
      await api("/api/update/install","POST",{version:release.version});
      say("Restarting. This page comes back by itself…");
      const end=Date.now()+300000;
      while(Date.now()<end){
        await new Promise(resolve=>setTimeout(resolve,1000));
        try {
          const status=await(await fetch("/api/status",{cache:"no-store"})).json();
          if(status.version===release.version){updating=false;reloadPage();return;}
          const answer=await api("/api/update/notice"),failed=answer.self?.failed;
          if(failed?.version===release.version&&failed.at!==failedBefore){updating=false;button.disabled=false;showUpdate(answer);return;}
        }catch{ /* It is still restarting. */ }
      }
      problem="Panelbook didn’t come back in five minutes. Look at the log of its container.";
    }catch(error){problem=error.message;}
    updating=button.disabled=false;
    showUpdate(serverUpdate);
    showUpdateProblem(problem);
  }
  // An issue goes to GitHub, on a form that has the version and the device filled in. Nothing about the home or its address is in it.
  function deviceWords(agent,fingers=0) {
    const first=list=>list.find(([,look])=>look.test(agent)),version=look=>look?.[1].exec(agent)?.[1];
    // An iPad says that it is a Mac, but no Mac has a screen for fingers.
    const system=/Macintosh/.test(agent)&&fingers>1?"iPad":first([["iPhone",/iPhone/],["iPad",/iPad/],["Android",/Android/],["Windows",/Windows/],["Mac",/Macintosh/],["Linux",/Linux|X11/]])?.[0];
    const browser=first([["Edge",/Edg(?:iOS|A)?\/(\d+)/],["Opera",/OP(?:R|T)\/(\d+)/],["Firefox",/(?:Firefox|FxiOS)\/(\d+)/],["Samsung Internet",/SamsungBrowser\/(\d+)/],["Chrome",/(?:Chrome|CriOS)\/(\d+)/],["Safari",/Version\/(\d+(?:\.\d+)?).*Safari/]]);
    return [system,browser&&`${browser[0]} ${version(browser)}`].filter(Boolean).join(", ");
  }
  function reportLink(link,local) {
    const url=new URL(link),device=deviceWords(navigator.userAgent,navigator.maxTouchPoints);
    for(const [name,value] of Object.entries({version:currentVersion,setup:local?"On this computer":"On a server",device:[device,`${innerWidth} × ${innerHeight}`].filter(Boolean).join(", ")}))if(value)url.searchParams.set(name,value);
    return url.href;
  }
  function showAccountControls(status) {
    csrfToken=status.csrf;currentUser=status.user;currentVersion=status.version;requireSetupCode=!!status.requireSetupCode;
    el("reportBtn").onclick=()=>{el("reportBtn").href=reportLink(el("reportBtn").href,status.localMode);};
    el("brandSubtitle").textContent=`Residential panel directory · v${status.version}`;
    el("signedInAs").textContent=currentUser.isLocal?"Local only":currentUser.username;
    if(!serverUpdate)el("updateHeading").textContent=`Panelbook ${status.version}`;
    el("autoCloseControl").hidden=!currentUser.isLocal;
    el("autoCloseCheckbox").checked=!!status.autoClose;
    if(!currentUser.isLocal && localPresenceTimer){clearInterval(localPresenceTimer);localPresenceTimer=null;localTabId=null;}
    el("convertLoginBtn").hidden=!currentUser.isLocal;
    el("manageUsersBtn").hidden=!currentUser.isAdmin || currentUser.isLocal;
    el("changePasswordBtn").hidden=currentUser.isLocal;
    el("logoutBtn").hidden=currentUser.isLocal;
    el("checkUpdatesBtn").hidden=!status.canUpdate;
  }
  async function enterApp(status) {
    showAccountControls(status);
    load();
    if(touring){workbook=sampleBook();state=home().panels[0];}
    else await loadWorkspace();
    const taken=takeDrafts();
    if(!appEventsWired){
      wireEvents();wireSaving();appEventsWired=true;
      setInterval(pullChanges,8000);
      setInterval(checkVersion,6*60*60*1000);
      document.addEventListener("visibilitychange",pullChanges);
    }
    document.body.classList.remove("locked");
    renderAll();
    let updated=false;
    try{updated=!!sessionStorage.getItem("panelbook-updated");sessionStorage.removeItem("panelbook-updated");}catch{ /* Only a note. */ }
    if(taken){saveSoon();notify("Your unsaved changes from earlier were put back.",true);}
    else if(updated)notify("Panelbook was updated.",true);
    if(currentUser.isLocal)startLocalPresence();
    if(touring){startTour();return;}
    checkVersion();
    newsDue=!!status.news;
    if(newsDue)openNews();
  }
  function wireSaving() {
    document.addEventListener("input",e=>{typingIn=e.target;lastTyped=Date.now();},true);
    for(const type of ["change","focusout"])document.addEventListener(type,()=>{typingIn=null;},true);
    const retry=()=>{if(saveTrouble?.kind==="offline"&&unsavedEdits()){retryCount=0;saveSoon();}};
    window.addEventListener("online",retry);
    window.addEventListener("offline",showSaveState);
    // A phone may close a tab in the background without asking, so keep a copy first.
    document.addEventListener("visibilitychange",()=>{if(document.hidden)keepDrafts();else retry();});
    window.addEventListener("pagehide",keepDrafts);
    window.addEventListener("beforeunload",event=>{
      if(leaving||!unsavedEdits())return;
      keepDrafts();
      if(saveTrouble||refusedHomes.size||!draftKept){event.preventDefault();event.returnValue="";}
    });
    el("saveRetryBtn").addEventListener("click",()=>{
      if(saveTrouble?.kind==="signin"&&!refusedHomes.size){askSignIn();return;}
      refusedHomes.clear();retryCount=0;saveSoon();
    });
    el("saveDiscardBtn").addEventListener("click",async()=>{
      if(!confirm("Discard the changes that can’t be saved? Everything saved before them stays."))return;
      try{await loadWorkspace();keepDrafts();showLatest();}catch(error){notify(error.message);}
    });
    el("signInDialog").addEventListener("cancel",event=>event.preventDefault());
    el("signInOtherBtn").addEventListener("click",()=>{keepDrafts();leaving=true;location.reload();});
    el("signInForm").addEventListener("submit",async event=>{
      event.preventDefault();
      el("signInError").textContent="";el("signInBtn").disabled=true;
      try{
        // Without this, a wrong password would look like another expired sign-in.
        await api("/api/login","POST",{username:currentUser.username,password:el("signInPassword").value});
        if(!await checkSession())return;
        el("signInDialog").close();el("signInPassword").value="";
        saveTrouble=null;await saveSoon();
        if(!unsavedEdits())pullChanges();
      }catch(error){el("signInError").textContent=error.message;}
      finally{el("signInBtn").disabled=false;}
    });
  }
  async function reportLocalPresence() {
    if(!localTabId || !currentUser?.isLocal)return;
    try {
      const result=await api("/api/local/presence","POST",{tabId:localTabId,active:true});
      if(currentUser?.isLocal)el("autoCloseCheckbox").checked=result.autoClose;
    } catch { /* A later heartbeat can reconnect. */ }
  }
  function startLocalPresence() {
    if(localTabId)return;
    localTabId=crypto.randomUUID();
    reportLocalPresence();
    localPresenceTimer=setInterval(reportLocalPresence,15000);
  }
  function offerLegacyExport(message) {
    el("authTitle").textContent="Start Panelbook";
    el("authDescription").textContent=message;
    el("authUsername").parentElement.hidden=true;
    el("authPassword").parentElement.hidden=true;
    el("authSubmit").hidden=true;
    el("localOnlyBtn").hidden=true;
    el("loginChoiceLabel").hidden=true;
    try{el("legacyExportBtn").hidden=!localStorage.getItem(STORAGE_KEY);}catch{el("legacyExportBtn").hidden=true;}
  }
  async function refreshShareDialog() {
    const id=home().id;
    // Only administrators may look up who has an account. Everyone else types the name.
    const [users,members]=await Promise.all([currentUser.isAdmin?api("/api/users"):{users:[]},api(`/api/homes/${id}/members`)]);
    const known=new Set(members.members.map(item=>item.id));
    el("shareTitle").textContent=`Share ${home().name}`;
    el("shareUser").value=el("shareError").textContent="";
    el("shareUsers").innerHTML=users.users.filter(user=>!known.has(user.id)).map(user=>`<option value="${escapeHTML(user.username)}"></option>`).join("");
    el("shareMembers").innerHTML=members.members.map(member=>member.role==="owner"?`<div><span>${escapeHTML(member.username)} · owner</span></div>`
      :`<div><span>${escapeHTML(member.username)}</span><span><select data-member="${member.id}" aria-label="Access for ${escapeHTML(member.username)}">${[["editor","Editor"],["viewer","Viewer"]].map(([value,label])=>`<option value="${value}"${value===member.role?" selected":""}>${label}</option>`).join("")}</select> <button class="button" type="button" data-remove-user="${member.id}">Remove</button></span></div>`).join("");
  }
  async function refreshUsersDialog() {
    const {users}=await api("/api/users");
    el("userList").innerHTML=users.map(user=>{
      const canManage=user.id!==currentUser.id&&!user.isSuperAdmin&&(!user.isAdmin||currentUser.isSuperAdmin);
      const role=user.isSuperAdmin?"super admin":user.isAdmin?"admin":"";
      return `<div><span>${escapeHTML(user.username)}${role?` · ${role}`:""}${user.id===currentUser.id?" · you":""}</span>${canManage?`<span>${currentUser.isSuperAdmin?`<button class="button" type="button" data-toggle-admin="${user.id}" data-admin="${user.isAdmin}">${user.isAdmin?"Remove admin":"Make admin"}</button> `:""}<button class="button" type="button" data-reset-user="${user.id}" data-name="${escapeHTML(user.username)}">Reset password</button> <button class="button danger-button" type="button" data-delete-user="${user.id}" data-name="${escapeHTML(user.username)}">Delete</button></span>`:""}</div>`;
    }).join("");
    return users;
  }
  async function refreshSetupCodes() {
    const {codes}=await api("/api/setup-codes");
    el("setupCodeList").innerHTML=codes.length?codes.map(code=>`<div><span>Code #${code.id} · ${code.unlimited?"Unlimited use":"One-time"}</span><button class="button danger-button" type="button" data-revoke-code="${code.id}">Revoke</button></div>`).join(""):"<p>No active setup codes.</p>";
  }
  // Tokens let an AI agent work on a home through the API.
  const TOKEN_AREAS={panels:"breakers",devices:"outlets",rooms:"room plans"};
  const shortDate = seconds => new Date(seconds*1000).toLocaleDateString(undefined,{month:"short",day:"numeric",...(new Date(seconds*1000).getFullYear()!==new Date().getFullYear()?{year:"numeric"}:{})});
  const shortTime = seconds => `${shortDate(seconds)}, ${new Date(seconds*1000).toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"})}`;
  function tokenRights(can) {
    const areas=Object.keys(TOKEN_AREAS).filter(key=>can.includes(key)).map(key=>TOKEN_AREAS[key]);
    if(!areas.length)return "Read only";
    const verbs=["Add",...(can.includes("change")?["change"]:[]),...(can.includes("delete")?["delete"]:[])];
    return `${verbs.length>1?verbs.slice(0,-1).join(", ")+" and "+verbs.at(-1):"Add"} ${areas.join(", ")}`;
  }
  function agentPrompt(token,can,homeItem) {
    const work=[can.includes("panels")&&"the breakers and circuits",can.includes("rooms")&&"the rooms on each floor with their walls, doors and windows",can.includes("devices")&&"every outlet, switch and light"].filter(Boolean);
    const list=work.length>1?work.slice(0,-1).join(", ")+" and "+work.at(-1):work[0];
    return `${work.length?"Please set up my home in Panelbook":"Please read my home in Panelbook"}, my electrical panel directory, through its API.

API guide, read this first: ${location.origin}/api/v1
Token: ${token}
Send it with every request as the header "Authorization: Bearer <token>". Also set "User-Agent: PanelbookAgent/1.0", because some networks block unnamed scripts.${homeItem?`\nHome: ${homeItem.id} (${homeItem.name})`:""}

`+(work.length?`I'll give you what I have, such as a photo of my breaker panel, a video walkthrough and a map view of the house. From those, fill in ${list}. Ask me when something isn't clear instead of guessing. At the end, tell me what you estimated and what I still need to check.`
      :"You can only read it. Use it to answer my questions about my circuits, outlets and rooms.");
  }
  async function refreshTokens() {
    const {tokens}=await api("/api/tokens");
    const now=Date.now()/1000;
    el("tokenSection").hidden=!tokens.length;
    el("tokenList").innerHTML=tokens.map(t=>{
      const ends=t.expiresAt===null?"never expires":t.expiresAt<=now?"expired":`expires ${shortDate(t.expiresAt)}`;
      return `<div><span><b>${escapeHTML(t.name)}</b> <small>…${escapeHTML(t.hint)}</small><br>${escapeHTML(tokenRights(t.can))}<br>${escapeHTML(t.homeId===null?"All your homes":t.homeName||"Home")} · ${ends} · ${t.lastUsedAt?`last used ${shortTime(t.lastUsedAt)}`:"not used yet"}</span><button class="button danger-button" type="button" data-revoke-token="${t.id}" data-name="${escapeHTML(t.name)}">Revoke</button></div>`;
    }).join("");
  }
  async function openHistory() {
    const {backups}=await api(`/api/homes/${home().id}/backups`);
    el("historyError").textContent="";
    el("backupList").innerHTML=backups.map(b=>`<div><span><b>${escapeHTML(b.label)}</b><br>${shortTime(b.createdAt)}</span><button class="button" type="button" data-restore="${b.id}" data-when="${escapeHTML(shortTime(b.createdAt))}">Restore</button></div>`).join("")||"<p>No earlier versions yet. The first one is kept the next time something changes.</p>";
    if(!el("historyDialog").open)el("historyDialog").showModal();
  }
  async function openTokens() {
    el("tokenError").textContent="";
    el("tokenResult").hidden=true;
    el("tokenForm").hidden=false;
    el("aiHintLine").hidden=!aiHints;
    el("agentText").value="";
    el("tokenHome").innerHTML=workbook.homes.map(h=>`<option value="${h.id}">${escapeHTML(h.name)}</option>`).join("")+(workbook.homes.length>1?'<option value="">All my homes</option>':"");
    el("tokenHome").value=String(home().id);
    await refreshTokens();
    el("apiDialog").showModal();
  }
  async function createToken(event) {
    event.preventDefault();
    const can=[...el("tokenForm").querySelectorAll('[name="tokenCan"]:checked')].map(box=>box.value),days=el("tokenDays").value;
    const homeItem=workbook.homes.find(h=>h.id===Number(el("tokenHome").value));
    el("tokenError").textContent="";
    try{
      const {token}=await api("/api/tokens","POST",{name:el("tokenName").value.trim(),homeId:homeItem?.id??null,can,days:days?Number(days):null});
      el("agentText").value=agentPrompt(token,can,homeItem);
      el("agentText").dataset.token=token;
      el("tokenReach").textContent=["localhost","127.0.0.1","[::1]"].includes(location.hostname)
        ?"This Panelbook only answers on this computer, so your agent has to run here too.":`Your agent has to be able to open ${location.origin}.`;
      el("tokenForm").hidden=true;
      el("tokenResult").hidden=false;
      el("aiHintLine").hidden=true;
      hideAiHints();
      el("apiDialog").scrollTop=0;
      await refreshTokens();
    }catch(error){el("tokenError").textContent=error.message;}
  }
  async function copyText(text,button) {
    const label=button.textContent;
    try{await navigator.clipboard.writeText(text);}
    catch{
      // Browsers only allow the clipboard on secure pages. Fall back to selecting the text.
      const box=el("agentText"),full=box.value;
      box.value=text;box.select();
      const done=document.execCommand("copy");
      box.value=full;
      if(!done){box.select();el("tokenError").textContent="Copy the selected text yourself.";return;}
    }
    button.textContent="Copied";
    setTimeout(()=>{button.textContent=label;},1800);
  }
  async function restoreBackup(button) {
    if(!confirm(`Put ${home().name} back to how it was on ${button.dataset.when}? Everything changed since then is undone, including your own changes. The current version is kept here too.`))return;
    try{
      await finishSaving();
      await api(`/api/homes/${home().id}/restore`,"POST",{backupId:Number(button.dataset.restore)});
      await loadWorkspace();showLatest();
      el("historyDialog").close();
      notify("Earlier version restored.",true);
    }catch(error){el("historyError").textContent=error.message;}
  }
  function setAuthMode(mode) {
    el("authForm").dataset.setup=mode;
    el("authTitle").textContent=mode==="register"?"Create account":"Sign in";
    el("authDescription").textContent=mode==="register"?(requireSetupCode?"Enter a setup code given to you by an administrator.":"Choose a username and password to get started."):"Open your homes and panels.";
    el("authSubmit").textContent=mode==="register"?"Create account":"Sign in";
    el("authModeBtn").textContent=mode==="register"?"Back to sign in":"Create account";
    el("setupTokenField").hidden=mode!=="register"||!requireSetupCode;
    el("setupToken").required=mode==="register"&&requireSetupCode;
    el("authPassword").autocomplete=mode==="register"?"new-password":"current-password";
    el("authPassword").minLength=mode==="register"?12:0;
    el("authError").textContent="";
  }
  async function removeHome() {
    const current=home(),owner=current.role==="owner";
    const message=owner
      ? `Delete ${current.name||"this home"} and all of its panels? Everyone it is shared with loses access. This cannot be undone; export a backup first if needed.`
      : `Leave ${current.name||"this home"}? The owner can share it with you again.`;
    if(!confirm(message))return;
    try{
      if(workbook.homes.some(h=>h!==current&&isUnsaved(h)))await finishSaving();
      await saveQueue;
      await api(owner?`/api/homes/${current.id}`:`/api/homes/${current.id}/members/${currentUser.id}`,"DELETE",{});
      await loadWorkspace();selected=1;renderAll();
      notify(owner?"Home deleted.":"You left the home.",true);
    }catch(error){notify(error.message);}
  }
  function wireAccountEvents() {
    window.addEventListener("pagehide",()=>{
      if(!localTabId || !currentUser?.isLocal)return;
      fetch("/api/local/presence",{method:"POST",credentials:"same-origin",keepalive:true,
        headers:{"Content-Type":"application/json","X-Panelbook-CSRF":csrfToken},
        body:JSON.stringify({tabId:localTabId,active:false})}).catch(()=>{});
    });
    window.addEventListener("pageshow",()=>{if(localTabId)reportLocalPresence();});
    el("autoCloseCheckbox").addEventListener("change",async()=>{
      const checkbox=el("autoCloseCheckbox"),enabled=checkbox.checked;
      checkbox.disabled=true;
      try{
        const result=await api("/api/local/auto-close","POST",{enabled});
        checkbox.checked=result.autoClose;
        notify(enabled?"Panelbook will close after all its tabs close.":"Automatic server close turned off.",true);
      }catch(error){checkbox.checked=!enabled;notify(error.message);}
      finally{checkbox.disabled=false;}
    });
    el("localOnlyBtn").addEventListener("click",async()=>{
      el("authError").textContent="";el("localOnlyBtn").disabled=true;
      try{
        await api("/api/setup/local","POST",{});
        await enterApp(await api("/api/status"));
        history.replaceState(null,"",location.pathname);
      }catch(error){el("authError").textContent=error.message;}
      finally{el("localOnlyBtn").disabled=false;}
    });
    el("authForm").addEventListener("submit",async event=>{
      event.preventDefault();el("authError").textContent="";el("authSubmit").disabled=true;
      try{
        const mode=el("authForm").dataset.setup;
        const data={username:el("authUsername").value.trim(),password:el("authPassword").value};
        if(mode==="true"){data.setupToken=el("setupToken").value.trim();data.openRegistration=el("setupAccess").querySelector(":checked")?.value==="open";}
        if(mode==="register"&&requireSetupCode)data.setupCode=el("setupToken").value.trim();
        await api(mode==="true"?"/api/setup":mode==="register"?"/api/register":"/api/login","POST",data);
        await enterApp(await api("/api/status"));
        history.replaceState(null,"",location.pathname);
      }catch(error){el("authError").textContent=error.message;}
      finally{el("authSubmit").disabled=false;}
    });
    el("authModeBtn").addEventListener("click",()=>setAuthMode(el("authForm").dataset.setup==="register"?"login":"register"));
    el("legacyExportBtn").addEventListener("click",()=>{
      try{
        const workbook=JSON.parse(localStorage.getItem(STORAGE_KEY));
        if(!workbook || workbook.version!==4)throw Error("No version 4 data was found in this browser.");
        const blob=new Blob([JSON.stringify({version:4,scope:"everything",workbook},null,2)],{type:"application/json"});
        const url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download="panelbook-legacy-export.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
      }catch(error){el("authError").textContent=error.message;}
    });
    el("logoutBtn").addEventListener("click",async()=>{
      try{
        await saveSoon();
        if(unsavedEdits()&&!confirm("Some changes aren’t saved yet. Sign out anyway? They stay on this device and save the next time you sign in here."))return;
        keepDrafts();
        await api("/api/logout","POST",{});
        try{sessionStorage.removeItem(SHOWN_KEY);}catch{ /* Nothing was kept. */ }
        leaving=true;location.reload();
      }catch(error){notify(error.message);}
    });
    el("changePasswordBtn").addEventListener("click",()=>{el("currentPassword").value="";el("newPassword").value="";toType(el("passwordDialog"));el("passwordDialog").showModal();});
    el("convertLoginBtn").addEventListener("click",()=>{el("convertUsername").value="";el("convertPassword").value="";toType(el("convertLoginDialog"));el("convertLoginDialog").showModal();el("convertUsername").focus({preventScroll:true});});
    el("convertLoginCancelBtn").addEventListener("click",()=>el("convertLoginDialog").close());
    el("convertLoginSaveBtn").addEventListener("click",async()=>{
      const button=el("convertLoginSaveBtn");button.disabled=true;
      try{
        await api("/api/account/convert","POST",{username:el("convertUsername").value.trim(),password:el("convertPassword").value});
        showAccountControls(await api("/api/status"));
        el("convertLoginDialog").close();renderAll();notify("Login created. Your homes and panels are unchanged.",true);
      }catch(error){alert(error.message);}
      finally{button.disabled=false;}
    });
    el("passwordCloseBtn").addEventListener("click",()=>el("passwordDialog").close());
    el("passwordSaveBtn").addEventListener("click",async()=>{try{await api("/api/account/password","POST",{currentPassword:el("currentPassword").value,newPassword:el("newPassword").value});el("passwordDialog").close();notify("Password changed.",true);}catch(error){alert(error.message);}});
    el("manageUsersBtn").addEventListener("click",async()=>{checkVersion("fresh");try{el("newUsername").value="";el("newUserPassword").value="";el("newSetupCode").hidden=true;el("newSetupCodeMessage").hidden=true;const [status]=await Promise.all([api("/api/status"),refreshUsersDialog(),refreshSetupCodes()]);requireSetupCode=!!status.requireSetupCode;el("registrationSettings").hidden=!currentUser.isSuperAdmin;el("requireSetupCode").checked=requireSetupCode;el("usersDialog").showModal();}catch(error){notify(error.message);}});
    el("requireSetupCode").addEventListener("change",async()=>{const checkbox=el("requireSetupCode");checkbox.disabled=true;try{const result=await api("/api/admin/registration","POST",{requireSetupCode:checkbox.checked});requireSetupCode=result.requireSetupCode;notify(requireSetupCode?"New accounts now require a setup code.":"New accounts can now register without a code.",true);}catch(error){checkbox.checked=requireSetupCode;alert(error.message);}finally{checkbox.disabled=false;}});
    el("updateCheckBtn").addEventListener("click",async event=>{const button=event.currentTarget;button.disabled=true;el("updateHow").textContent="Checking…";await checkVersion("now");button.disabled=false;});
    el("updateNowBtn").addEventListener("click",updateServer);
    el("updateChannels").addEventListener("click",event=>{const button=event.target.closest("[data-channel]");if(button&&!updating&&button.getAttribute("aria-pressed")!=="true")setUpdates({channel:button.dataset.channel});});
    el("updateAuto").addEventListener("change",event=>setUpdates({automatic:event.currentTarget.checked}));
    el("usersCloseBtn").addEventListener("click",()=>el("usersDialog").close());
    el("usersSaveBtn").addEventListener("click",async()=>{try{const result=await api("/api/users","POST",{username:el("newUsername").value.trim(),password:el("newUserPassword").value});el("newUsername").value="";el("newUserPassword").value="";await refreshUsersDialog();notify(`User ${result.user.username} created. Share a home to grant access.`,true);}catch(error){alert(error.message);}});
    el("createSetupCodeBtn").addEventListener("click",async()=>{try{const result=await api("/api/setup-codes","POST",{unlimited:el("setupCodeType").value==="unlimited"});el("newSetupCode").value=result.code;el("newSetupCode").hidden=false;el("newSetupCodeMessage").hidden=false;el("newSetupCode").select();await refreshSetupCodes();}catch(error){alert(error.message);}});
    el("setupCodeList").addEventListener("click",async event=>{const button=event.target.closest("[data-revoke-code]");if(!button)return;if(!confirm("Revoke this setup code? It will stop working immediately."))return;try{await api(`/api/setup-codes/${button.dataset.revokeCode}`,"DELETE",{});await refreshSetupCodes();el("newSetupCode").hidden=true;el("newSetupCodeMessage").hidden=true;notify("Setup code revoked.",true);}catch(error){alert(error.message);}});
    el("userList").addEventListener("click",async event=>{
      const toggle=event.target.closest("[data-toggle-admin]"),reset=event.target.closest("[data-reset-user]"),remove=event.target.closest("[data-delete-user]");
      if(toggle){try{await api(`/api/users/${toggle.dataset.toggleAdmin}/admin`,"POST",{isAdmin:toggle.dataset.admin!=="true"});await refreshUsersDialog();notify("Administrator access updated.",true);}catch(error){alert(error.message);}return;}
      const name=(reset||remove)?.dataset.name;
      if(reset){resetUserId=Number(reset.dataset.resetUser);el("resetPasswordTitle").textContent=`Reset password for ${name}`;el("resetPassword").value="";el("resetPasswordDialog").showModal();return;}
      if(!remove || !confirm(`Delete ${name}? Homes they own will move to you, and their login will stop working.`))return;
      try{
        await api(`/api/users/${remove.dataset.deleteUser}`,"DELETE",{});
        await refreshUsersDialog();
        await finishSaving();await loadWorkspace();renderAll();
        notify(`${name} deleted.`,true);
      }catch(error){alert(error.message);}
    });
    el("resetPasswordCloseBtn").addEventListener("click",()=>el("resetPasswordDialog").close());
    el("resetPasswordSaveBtn").addEventListener("click",async()=>{try{await api(`/api/users/${resetUserId}/password`,"POST",{password:el("resetPassword").value});el("resetPasswordDialog").close();notify("Password reset.",true);}catch(error){alert(error.message);}});
    el("shareHomeBtn").addEventListener("click",async()=>{try{await refreshShareDialog();el("shareDialog").showModal();}catch(error){notify(error.message);}});
    const askTokens=()=>openTokens().catch(error=>notify(error.message));
    for(const id of ["apiAccessBtn","aiStat"])el(id).addEventListener("click",askTokens);
    el("roomGroups").addEventListener("click",event=>{
      if(event.target.closest("[data-ai-setup]"))askTokens();
      else if(event.target.closest("[data-ai-hide]")){hideAiHints();notify("Hidden. AI access is still in the menu.",true);}
    });
    el("aiHintOff").addEventListener("click",()=>{hideAiHints();el("aiHintLine").hidden=true;});
    el("historyBtn").addEventListener("click",()=>openHistory().catch(error=>notify(error.message)));
    el("tokenHistory").addEventListener("click",()=>{el("apiDialog").close();openHistory().catch(error=>notify(error.message));});
    el("tokenForm").addEventListener("submit",createToken);
    el("tokenAnother").addEventListener("click",()=>{el("agentText").value="";delete el("agentText").dataset.token;el("tokenResult").hidden=true;el("tokenForm").hidden=false;});
    el("copyAgentText").addEventListener("click",e=>copyText(el("agentText").value,e.target));
    el("copyToken").addEventListener("click",e=>copyText(el("agentText").dataset.token,e.target));
    el("apiDialog").addEventListener("close",()=>{el("agentText").value="";delete el("agentText").dataset.token;});
    el("tokenList").addEventListener("click",async event=>{
      const button=event.target.closest("[data-revoke-token]");
      if(!button || !confirm(`Revoke ${button.dataset.name}? An agent using it stops working right away.`))return;
      try{await api(`/api/tokens/${button.dataset.revokeToken}`,"DELETE",{});await refreshTokens();}catch(error){el("tokenError").textContent=error.message;}
    });
    el("backupList").addEventListener("click",event=>{const button=event.target.closest("[data-restore]");if(button)restoreBackup(button);});
    el("shareCloseBtn").addEventListener("click",()=>el("shareDialog").close());
    el("removeHomeBtn").addEventListener("click",removeHome);
    el("shareForm").addEventListener("submit",async event=>{
      event.preventDefault();
      const username=el("shareUser").value.trim();
      try{await api(`/api/homes/${home().id}/members`,"POST",{username,role:el("shareRole").value});await refreshShareDialog();notify(`Shared with ${username}.`,true);}
      catch(error){el("shareError").textContent=error.message;}
    });
    el("shareMembers").addEventListener("change",async event=>{
      const id=event.target.dataset.member;
      if(!id)return;
      try{await api(`/api/homes/${home().id}/members/${id}`,"PUT",{role:event.target.value});notify("Access changed.",true);}
      catch(error){el("shareError").textContent=error.message;refreshShareDialog().catch(()=>{});}
    });
    el("shareMembers").addEventListener("click",async event=>{const button=event.target.closest("[data-remove-user]");if(!button)return;try{await api(`/api/homes/${home().id}/members/${button.dataset.removeUser}`,"DELETE",{});await refreshShareDialog();notify("Home access removed.",true);}catch(error){alert(error.message);}});
  }

  // What's new, once for everyone who had an account before version 1, and a tour of the maps on a sample house.
  // The tour is a page of its own that only has the sample house, so nothing in it can reach a real home.
  function sampleHome() {
    const main=makePanel(1,"Main panel"),kinds={o:"outlet",s:"switch",l:"light",x:"other"};
    const box=(w,h)=>wallsFrom([[0,0],[w,0],[w,h],[0,h]]);
    main.types={7:"double",8:"double",17:"double"};
    main.unused={16:"spare"};
    main.ratings={16:20};
    main.circuits=[["1",20,"Kitchen counter","12","gfci"],["2",20,"Dishwasher","12"],["3",20,"Fridge","12"],["4",15,"Kitchen lights","14"],["5",15,"Living room","14"],["6",15,"Downstairs lights","14"],
      ["7/9",50,"Range","6"],["8/10",30,"Dryer","10"],["11",20,"Washer","12"],["12",15,"Bedrooms","14","afci"],["13",20,"Bathrooms","12","gfci"],["14",15,"Upstairs lights","14"],["15",20,"Garage","12"],["17/19",50,"EV charger","6"]
    ].map(([assignment,amps,name,gauge,type],i)=>{
      main.ratings[assignment]=amps;
      return {id:i+1,name,assignment,voltage:assignment.includes("/")?240:120,amps,gauge,labelMode:"circuits",verification:emptyVerification(),protection:{...emptyProtection(),...(type?{type,deviceKind:"breaker"}:{})}};
    });
    main.nextCircuitId=main.circuits.length+1;
    // Name, width, depth, doors as [wall, middle, width, more], counters as [x, y, width, depth].
    const open={open:true},glass={kind:"window"};
    const rooms=[["Garage",216,264,[[3,108,168,{...open,top:84}],[2,60,32,{flip:2}]]],
      ["Kitchen",168,144,[[4,84,32,{flip:1}],[3,84,84,open],[1,112,36,glass]],[[0,0,168,25],[46,74,76,36]]],
      ["Laundry",96,144,[[3,48,30,{flip:1}]]],
      ["Living room",264,192,[[1,84,84,open],[1,216,30,{flip:1}],[2,60,36],[3,194,36,glass],[3,74,36,glass]]],
      ["Main bedroom",168,156,[[3,38,30],[1,84,36,glass]]],["Bathroom",96,156,[[3,66,28,{flip:1}]]],["Hall",264,42,[]],["Kids’ room",264,138,[[1,60,30],[3,132,36,glass]]]
    ].map(([name,w,h,doors,counters=[]],i)=>({id:i+1,name,walls:box(w,h),doors:doors.map(([wall,at,width,more],n)=>({id:n+1,wall,at,width,flip:0,...more})),counters:counters.map(([x,y,w,h],n)=>({id:n+1,x,y,w,h}))}));
    // Rooms by where their middle is, and matches as [kind, room, wall, room, wall].
    const floors=[["1st floor",[[1,108,132],[2,300,72],[3,432,72],[4,348,240]],[["line",1,2,2,4],["line",1,2,4,4],["wall",2,2,3,4],["line",2,3,4,1],["line",3,3,4,1]]],
      ["2nd floor",[[5,300,78],[6,432,78],[7,348,177],[8,348,267]],[["wall",5,2,6,4],["line",5,3,7,1],["line",6,3,7,1],["wall",7,3,8,1]]]
    ].map(([name,placed,joins],i)=>({id:i+1,name,rooms:placed.map(([room,x,y])=>({room,x,y,turn:0})),joins:joins.map(([kind,a,aw,b,bw],n)=>({id:n+1,kind,a,aw,ae:0,b,bw,be:0}))}));
    // Room, kind, place, circuit, name, and for a light the switches it belongs to.
    main.points=[[2,"o",24,0,1,"Counter left",{height:44}],[2,"o",70,0,1,"Counter middle",{height:44}],[2,"o",150,0,1,"Counter right",{height:44}],[2,"x",92,0,2,"Dishwasher",{height:18,icon:"dishwasher"}],
      [2,"o",168,60,3,"Fridge"],[2,"o",0,100,7,"Range"],[2,"s",22,144,4,"Kitchen switch",{height:48,box:{id:1,place:0}}],[2,"s",22,144,4,"Island switch",{height:48,box:{id:1,place:1}}],
      [2,"l",50,52,4,"Ceiling light left","Kitchen switch","Second kitchen switch"],[2,"l",118,52,4,"Ceiling light right","Kitchen switch","Second kitchen switch"],[2,"l",84,92,4,"Island light","Island switch"],
      [3,"o",28,0,9,"Washer"],[3,"o",68,0,8,"Dryer"],[3,"s",16,144,6,"Laundry switch"],[3,"l",48,72,6,"Laundry light","Laundry switch"],
      [4,"o",0,50,5,"Sofa outlet"],[4,"o",0,140,5,"TV outlet"],[4,"o",130,192,5,"Window outlet"],[4,"o",264,150,5,"Lamp outlet"],[4,"s",264,96,6,"Living room switch"],[4,"s",140,0,4,"Second kitchen switch"],[4,"l",132,100,6,"Living room light","Living room switch"],
      [1,"o",0,70,13,"Workbench"],[1,"o",60,0,13,"Freezer"],[1,"x",216,190,14,"EV charger",{icon:"ev-charger"}],[1,"s",216,92,6,"Garage switch"],[1,"l",108,130,6,"Garage light","Garage switch"],
      [5,"o",0,30,10,"Bed left"],[5,"o",0,120,10,"Bed right"],[5,"o",168,60,null,"Dresser"],[5,"s",100,156,12,"Bedroom switch"],[5,"l",84,78,12,"Bedroom light","Bedroom switch"],
      [6,"o",96,40,11,"Vanity"],[6,"s",62,156,12,"Bathroom switch"],[6,"l",48,78,12,"Bathroom light","Bathroom switch"],[7,"o",20,0,5,"Hall outlet"],[7,"s",236,0,12,"Hall switch"],[7,"l",132,21,12,"Hall light","Hall switch"],
      [8,"o",50,138,10,"Desk"],[8,"o",264,70,10,"Bunk bed"],[8,"s",90,0,12,"Kids’ switch"],[8,"l",132,69,12,"Kids’ light","Kids’ switch"]
    ].map(([room,kind,x,y,circuitId,name,...more],i,all)=>{
      const link=name=>all.findIndex(p=>p[5]===name)+1;
      return {id:i+1,circuitId,name,room:rooms[room-1].name,location:"",kind:kinds[kind],spot:{x,y},verification:emptyVerification(),protection:null,...(kind==="s"?{link:i+1}:{}),...(kind==="l"?{switches:more.map(link)}:more[0])};
    });
    main.nextPointId=main.points.length+1;
    return {id:1,name:"Sample house",autoColors:true,panels:[main],rooms,floors,revision:1,role:"owner"};
  }
  const sampleBook = () => {const h=sampleHome();return {version:4,homes:[h],nextHomeId:2,nextPanelId:2,selectedHomeId:1,selectedPanelId:1};};
  // Draws something of the sample house while a real home is open. Nothing may wait in between.
  function withSample(draw) {
    const real=[workbook,state];
    workbook=sampleBook();state=workbook.homes[0].panels[0];
    try{return draw();}finally{[workbook,state]=real;}
  }

  // The sections of before 1.0.0, with the icons they had.
  const OLD_TABS=[["Panels","M12 4v5M12 9H6v4M12 9h6v4M4 13h4v6H4zM16 13h4v6h-4zM9 2h6v5H9z"],["Layout","M5 3h14v18H5zM12 3v18M5 8h14M5 13h14M5 18h14"],
    ["Circuits","M13 2 5 14h6l-1 8 8-12h-6z"],["Outlets","M6 3h12v18H6zM10 9v2M14 9v2M10 15h4"]];
  let newsDue=false,newsRead=Promise.resolve();
  function newsPages() {
    const glyph=path=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
    const arrows=(wide,path)=>`<svg viewBox="0 0 ${wide} 28" aria-hidden="true"><path d="${path}"/></svg>`;
    const found=(mark,name,where)=>`<li>${mark}<span><strong>${name}</strong><small>${where}</small></span></li>`,tag=(key,amps)=>`<span class="breaker-tag">${key}<i>${amps} A</i></span>`;
    const sent=(kind,name)=>`<li>${icon(kind)}${name}</li>`;
    return [
      // The old sections, and where each one is now: the first three are all in Breakers, and two of them became one.
      {title:"Welcome to the new Panelbook",text:`Everything you had is still here. <b>Layout</b> and <b>Circuits</b> are now together in <b>Breakers</b>. To change panels, tap the name at its top left. ${phone.matches?"Print, import and export are in the menu at the top right.":"Import and export are under <b>Files &amp; account</b>."}`,
        show:`<div class="news-tabs"><em>Before</em><div class="was">${OLD_TABS.map(([name,path])=>`<span>${glyph(path)}${name}</span>`).join("")}</div><div class="down"><em>Now</em>${arrows(80,"M40 2v24M34 20l6 6 6-6")}${arrows(160,"M40 2 69 24M62 25.5l7-1.5-1.5-7M120 2 91 24M98 25.5l-7-1.5 1.5-7")}${arrows(80,"M40 2v24M34 20l6 6 6-6")}</div>
          <div class="now"><div><strong>Main panel${glyph("M6 9l6 6 6-6")}</strong><span>${icon("panel")}Breakers</span><small>Top left</small><p><b>Panel</b><i>Table</i></p></div><div><span>${icon("outlet")}Outlets</span><small>By room</small></div></div></div>`},
      {title:"It looks like your panel",text:"Tap a breaker to see what is on it. Tap it again to change its name or amps. To move a circuit, hold its name and drag it to another breaker.",
        show:'<div class="news-panel"><div id="newsGrid" class="panel-grid"></div></div>'},
      {title:"Find it, then check it",text:"<b>Find anything</b> goes from a room or an outlet to its breaker. <b>Confirm</b> on a breaker helps you check it for real: switch it off, then tick what went dark.",
        show:`<div class="news-find"><p>${glyph("M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0zM15.2 15.2 21 21")}kitchen</p><ul>${found(tag("1",20),"Kitchen counter","3 outlets")}${found(tag("4",15),"Kitchen lights","3 switches, 3 lights")}${found('<span class="news-tick">'+icon("check")+"</span>","Island light","Went dark with breaker 4")}</ul></div>`},
      {title:"Let your AI agent fill it in",text:"Under <b>AI access</b>, make a token for the AI agent you already use. Give it photos of your panel, a floor plan or a video, and it enters everything for you. <b>Earlier versions</b> brings back what you had before.",
        show:`<div class="news-ai"><ul>${sent("panel","Photo of the panel")}${sent("plan","Floor plan")}${sent("table","Your old list")}</ul><i></i><span class="ai-mark">${icon("ai")}</span><i></i><ul>${sent("bolt","Breakers")}${sent("room","Rooms")}${sent("outlet","Outlets")}</ul></div>`},
      {title:"Your whole house on a map",text:"Draw your rooms, put them together floor by floor, and place every outlet, switch and light. Tap one and everything on its breaker lights up. The tour shows how, on a sample house.",
        show:'<svg id="newsHouse" class="plan" preserveAspectRatio="xMidYMid meet"></svg>'}];
  }
  function openNews() {
    const pages=newsPages(),track=el("newsPages");
    track.innerHTML=pages.map(p=>`<section><div class="news-show" aria-hidden="true" inert>${p.show}</div><h2>${p.title}</h2><p>${p.text}</p></section>`).join("");
    el("newsDots").innerHTML=pages.map((p,i)=>`<button type="button" data-news="${i}" aria-label="Page ${i+1} of ${pages.length}"></button>`).join("");
    withSample(()=>{
      const grid=el("newsGrid"),floor=home().floors[0],c=state.circuits[4],mates=pointsOn(c.id).map(p=>state.id+":"+p.id),{rooms}=layoutFloor(floor),box=frameHouse(rooms,400,264,14);
      buildGrid(grid,buildSlot);fillSlots(grid);
      for(const row of grid.querySelectorAll("[data-key]"))row.classList.toggle("selected",row.dataset.key==="3");
      el("newsHouse").setAttribute("viewBox",[box.x,box.y,box.w,box.h].join(" "));
      el("newsHouse").innerHTML=houseMarkup(floor,{scale:box.scale,pick:{kind:"spot",id:mates[0],mates}});
    });
    el("newsDialog").showModal();
    el("newsDialog").focus({preventScroll:true});
    track.scrollLeft=0;
    showNewsPage(0);
  }
  const newsAt = () => {const track=el("newsPages");return Math.round(track.scrollLeft/(track.clientWidth||1));};
  function showNewsPage(at) {
    const pages=[...el("newsPages").children],last=at===pages.length-1;
    pages.forEach((page,i)=>{page.inert=i!==at;});
    for(const dot of el("newsDots").children)dot.setAttribute("aria-current",Number(dot.dataset.news)===at?"page":"false");
    el("newsBack").disabled=!at;
    el("newsFoot").classList.toggle("last",last);
    el("newsNext").hidden=last;
    el("newsTour").hidden=el("newsDone").hidden=!last;
  }
  function turnNews(to) {
    const track=el("newsPages"),at=Math.max(0,Math.min(track.children.length-1,to));
    track.scrollTo({left:at*track.clientWidth,behavior:calm.matches?"auto":"smooth"});
    showNewsPage(at);
  }
  // It counts as seen once it is closed, on every device of this account.
  function readNews() {
    if(!newsDue)return;
    newsDue=false;
    newsRead=api("/api/account/news","POST",{}).catch(()=>{ /* It shows again next time. */ });
  }
  function wireNews() {
    const dialog=el("newsDialog"),track=el("newsPages");
    el("newsBtn").addEventListener("click",openNews);
    dialog.addEventListener("close",()=>{track.replaceChildren();readNews();});
    el("newsBack").addEventListener("click",()=>turnNews(newsAt()-1));
    el("newsNext").addEventListener("click",()=>turnNews(newsAt()+1));
    el("newsDots").addEventListener("click",event=>{const dot=event.target.closest("[data-news]");if(dot)turnNews(Number(dot.dataset.news));});
    // A finger can turn the pages too.
    let settled=0;
    track.addEventListener("scroll",()=>{clearTimeout(settled);settled=setTimeout(()=>{if(dialog.open)showNewsPage(newsAt());},90);},{passive:true});
    dialog.addEventListener("keydown",event=>{const by={ArrowRight:1,ArrowLeft:-1}[event.key];if(by){event.preventDefault();turnNews(newsAt()+by);}});
    window.addEventListener("resize",()=>{if(dialog.open&&track.children.length)track.scrollLeft=[...track.children].findIndex(page=>!page.inert)*track.clientWidth;});
    el("newsTour").addEventListener("click",async()=>{
      el("newsTour").disabled=true;
      try{
        await finishSaving();
        readNews();await newsRead;
        leaving=true;location.assign("/?tour");
      }catch(error){dialog.close();notify(error.message);}
      finally{el("newsTour").disabled=false;}
    });
  }

  // Each step puts the page in the state it is about, so going back and forth always works, whatever was tapped in between.
  const tourKey = name => {const p=state.points.find(p=>p.name===name);return state.id+":"+p.id;};
  const tourOnly = name => ({panel:state.id,circuit:state.circuits.find(c=>c.name===name).id});
  function tourStage(...open) {
    for(const dialog of [...document.querySelectorAll("dialog[open]")].reverse())if(!open.includes(dialog.id))dialog.close();
    if(!open.length)setMobileView("points");
    mapOnly=null;
  }
  function tourHouse(view={}) {
    tourStage("houseDialog");
    if(!el("houseDialog").open)openHouse();
    Object.assign(houseView,{floor:1,edit:false,into:"",arm:"",tool:"move",pick:null,wiring:null,back:null,first:null,last:0,tying:false,zoomed:false,box:null},view);
    renderHouse();
  }
  function tourRoom(edit,pick="",...also) {
    tourStage("planDialog",...also);
    if(!el("planDialog").open)openRoom("Kitchen");
    Object.assign(planView,{name:"Kitchen",edit,added:"",tool:"move",pick:null,wiring:null,zoomed:false,box:null});
    if(pick)pickSpot(tourKey(pick));
    renderPlan();
  }
  // With the names below them.
  const litOn = canvas => [...el(canvas).querySelectorAll(".plan-spot.picked,.plan-spot.mate,.plan-tag")];
  const TOUR=[
    // Only the rooms first, then making one: its walls, what is in it, and how high. After that the whole house.
    {title:"Start with your rooms",text:"<b>Outlets</b> opens on your rooms. Each card is a small map of one room, with its outlets, switches and lights. Tapping a card opens that room. Next, how you make one.",
      go:()=>tourStage(),at:()=>[...el("roomGroups").querySelectorAll("[data-room]")].slice(0,4),leads:"planDialog"},
    {title:"Draw the room itself",text:"This is the kitchen, after <b>Edit room</b>. Drag its walls or type their exact length, and add doors, windows and counters.",
      go:()=>tourRoom("room"),at:()=>[el("planTools")]},
    {title:"Add outlets, switches and lights",text:"At the top, switch from <b>Room</b> to <b>Outlets</b>. Tap what you want to add, then drag it into place. It snaps to the nearest wall.",
      go:()=>tourRoom("outlets"),at:()=>[el("planTools")]},
    {title:"A wall from the front",text:"Tap something on a wall, then <b>See this wall</b>. Here you see and set how high everything is. The arrows turn you to the next wall.",
      go:()=>{tourRoom("","Counter left","wallDialog");if(!el("wallDialog").open)openWall("Kitchen",1,false,tourKey("Counter left"));},at:()=>[el("wallCanvas")]},
    {title:"The whole house",text:"All your rooms together make one map, floor by floor. It is the first card under <b>Outlets</b>. Tap it.",
      go:()=>tourStage(),at:()=>[el("roomGroups").querySelector("[data-house]")],leads:"houseDialog"},
    {title:"What a switch turns on",text:"Tap a switch and choose <b>Show what it controls</b>. Lines go to its lights, also in another room. This one in the living room is for the kitchen.",
      go:()=>{tourHouse({pick:{...tourOnly("Kitchen lights"),key:tourKey("Second kitchen switch")}});wireAct(houseView,{wire:"show"});},at:()=>litOn("houseCanvas")},
    {title:"Tap an outlet",text:()=>`Everything on the same breaker lights up, and the list has all of it by name. A dot at the top means there is more on that floor. ${touch.matches?"Pinch":"Scroll"} to zoom in.`,
      go:()=>tourHouse({pick:{...tourOnly("Living room"),key:tourKey("TV outlet")}}),at:()=>litOn("houseCanvas")},
    {title:"Only one breaker",text:"Choose a breaker here, and only what it powers stays on the map. That is handy right before you switch one off.",
      go:()=>{tourHouse();showOnly(houseView,tourOnly("Upstairs lights"));},at:()=>[el("houseOnly")]},
    {title:"Change things from the whole house too",text:"Choose <b>Edit</b>, then tap a room to go in and add outlets or change its walls. <b>Arrange</b> puts rooms together: match a wall in one room with the same wall in the next, and they line up.",
      go:()=>tourHouse({into:"outlets"}),at:()=>[el("houseMode")]},
    {title:"That was the tour",text:"Nothing you did here was saved, and your own home is just as you left it. You can stay and try things on this sample house for as long as you like.",
      go:()=>tourStage(),at:()=>[]}];
  let tourAt=0,tourUntil=0,tourFrame=0;
  function showTour(at) {
    const step=TOUR[at],last=at===TOUR.length-1,tour=el("tour");
    tourAt=at;
    tour.classList.remove("small");
    document.body.classList.toggle("tour-rooms",!at);
    step.go();
    el("tourCount").textContent=last?"Done":`${at+1} of ${TOUR.length-1}`;
    el("tourTitle").textContent=step.title;
    el("tourText").innerHTML=typeof step.text==="function"?step.text():step.text;
    el("tourBack").hidden=!at||last;
    el("tourNext").hidden=el("tourSkip").hidden=last;
    el("tourStay").hidden=el("tourHome").hidden=!last;
    raiseTour();
    followTour();
    el("tourCard").focus({preventScroll:true});
  }
  // Whatever is behind an open sheet can't be pressed, so the tour moves into the one on top.
  function raiseTour() {
    const tour=el("tour"),over=!tour.classList.contains("small")&&[...document.querySelectorAll("dialog[open]")].pop()||document.body;
    if(tour.parentNode===over&&tour.classList.contains("on"))return;
    // The last part of a map has a place of its own in the layout, so this goes first.
    over.prepend(tour);
    tour.classList.add("on");
    if(tour.showPopover&&!tour.matches(":popover-open"))tour.showPopover();
  }
  function placeTour() {
    const tour=el("tour"),mark=el("tourMark"),card=el("tourCard"),wide=innerWidth,high=innerHeight,small=tour.classList.contains("small");
    const all=small?[]:TOUR[tourAt].at().filter(Boolean).map(node=>node.getBoundingClientRect()).filter(r=>r.width&&r.height);
    mark.hidden=!all.length;
    tour.classList.toggle("plain",!all.length);
    if(!all.length){card.dataset.at=small?"small":"middle";card.style.removeProperty("left");card.style.removeProperty("top");return;}
    const pad=7,left=Math.max(4,Math.min(...all.map(r=>r.left))-pad),top=Math.max(4,Math.min(...all.map(r=>r.top))-pad);
    const right=Math.min(wide-4,Math.max(...all.map(r=>r.right))+pad),bottom=Math.min(high-4,Math.max(...all.map(r=>r.bottom))+pad);
    Object.assign(mark.style,{left:left+"px",top:top+"px",width:Math.max(0,right-left)+"px",height:Math.max(0,bottom-top)+"px"});
    if(phone.matches){
      card.style.removeProperty("left");card.style.removeProperty("top");
      card.dataset.at=top>high-bottom?"top":"bottom";
      // Below the bar of a map, which has the buttons the text is about.
      const bar=tour.parentNode.querySelector(":scope>header");
      if(bar&&top>high-bottom)card.style.top=bar.getBoundingClientRect().bottom+8+"px";
      return;
    }
    // Beside it if there is room, otherwise above or below it.
    const w=card.offsetWidth,h=card.offsetHeight,gap=16,inside=(v,most)=>Math.max(gap,Math.min(most-gap,v));
    const x=right+gap+w<wide?right+gap:left-gap-w>0?left-gap-w:null;
    const y=x!==null?inside(top,high-h):bottom+gap+h<high?bottom+gap:Math.max(gap,top-gap-h);
    card.dataset.at="free";
    card.style.left=(x??inside((left+right-w)/2,wide-w))+"px";card.style.top=y+"px";
  }
  // What the tour points at moves while sheets slide in and maps are dragged.
  function followTour(time=700) {
    tourUntil=Math.max(tourUntil,performance.now()+time);
    if(tourFrame)return;
    const step=()=>{placeTour();tourFrame=performance.now()<tourUntil?requestAnimationFrame(step):0;};
    tourFrame=requestAnimationFrame(step);
  }
  function startTour() {
    document.body.classList.add("touring");
    const leave=()=>{leaving=true;location.replace("/");};
    el("tourBack").addEventListener("click",()=>showTour(tourAt-1));
    el("tourNext").addEventListener("click",()=>showTour(tourAt+1));
    for(const id of ["tourSkip","tourHome","tourLeave"])el(id).addEventListener("click",leave);
    el("tourStay").addEventListener("click",()=>{el("tour").classList.add("small");followTour();});
    new MutationObserver(()=>{
      const {leads}=TOUR[tourAt];
      if(leads&&el(leads).open&&!el("tour").classList.contains("small"))showTour(tourAt+1);
      raiseTour();followTour();
    }).observe(document.body,{subtree:true,attributeFilter:["open"]});
    for(const type of ["pointermove","pointerup","keyup","wheel"])document.addEventListener(type,()=>followTour(400),{capture:true,passive:true});
    document.addEventListener("scroll",()=>followTour(200),{capture:true,passive:true});
    window.addEventListener("resize",()=>followTour());
    showTour(0);
  }

  function setMobileView(view,scroll=true) {
    if(!MOBILE_VIEWS.includes(view))view="layout";
    document.body.dataset.mobileView=view;
    if(view==="points"){openBoard();renderBoard();}else leaveTable();
    el("closeCircuitTable").setAttribute("aria-pressed",view==="layout");
    el("openCircuitTable").setAttribute("aria-pressed",view==="circuits");
    renderWhere();
    for(const tab of document.querySelectorAll("[data-mobile-tab]")){
      const active=tab.dataset.mobileTab===(view==="circuits"?"layout":view);
      tab.classList.toggle("active",active);
      if(active)tab.setAttribute("aria-current","page");else tab.removeAttribute("aria-current");
    }
    try{sessionStorage.setItem(MOBILE_VIEW_KEY,view);}catch{ /* The default view is fine. */ }
    if(scroll)window.scrollTo(0,0);
  }
  function setMobileMenu(open) {
    document.body.classList.toggle("menu-open",open);
    el("mobileMenuBtn").setAttribute("aria-expanded",String(open));
    el("mobileBackdrop").hidden=!open;
    footSheet();
  }
  // Safari on an iPhone cuts off whatever is fixed at the line where the sections at the bottom end, and shows the
  // page below it, behind its floating address. While a sheet is open, this part of the page looks like the sheet.
  // A keyboard moves that line up. How much it covers is kept for lists that have to end above it.
  function footSheet() {
    const foot=el("sheetFoot"),tabs=el("mobileTabs"),style=getComputedStyle(tabs),fixed=style.position==="fixed",view=window.visualViewport;
    const line=fixed?tabs.getBoundingClientRect().bottom+parseFloat(style.bottom):0,seen=view?Math.min(line,view.offsetTop+view.height):line;
    const keys=Math.round(line-seen)+"px",styles=document.body.style;
    if(styles.getPropertyValue("--keys")!==keys){
      styles.setProperty("--keys",keys);
      if(keys==="0px")styles.removeProperty("--seen");else styles.setProperty("--seen",Math.floor(view.height)+"px");
      document.body.classList.toggle("keys-up",keys!=="0px");
      // A sheet gets shorter to stay above the keyboard, so keep the field in view.
      if(keys!=="0px" && document.activeElement?.closest("dialog[open]"))document.activeElement.scrollIntoView({block:"nearest"});
    }
    foot.hidden=true;
    const sheet=[...document.querySelectorAll("dialog[open]")].pop()||(document.body.classList.contains("menu-open")?el("documentActions"):null);
    if(!fixed || !sheet)return;
    // A short sheet may begin below that line, behind the keyboard.
    const from=Math.min(line,Math.max(seen,sheet.getBoundingClientRect().top+30)),end=document.documentElement.scrollHeight;
    foot.style.top="0px";foot.hidden=false;
    const top=Math.floor(from-foot.getBoundingClientRect().top);
    foot.style.top=top+"px";foot.style.height=Math.max(0,Math.min(line-from+120,end-top))+"px";
  }
  function wireMobileEvents() {
    el("mobileTabs").addEventListener("click",e=>{const tab=e.target.closest("[data-mobile-tab]");if(tab)setMobileView(tab.dataset.mobileTab);});
    el("mobileMenuBtn").addEventListener("click",()=>setMobileMenu(!document.body.classList.contains("menu-open")));
    el("mobileBackdrop").addEventListener("click",()=>setMobileMenu(false));
    new MutationObserver(footSheet).observe(document.body,{subtree:true,attributeFilter:["open"]});
    for(const type of ["scroll","resize"])window.addEventListener(type,()=>{if(!el("sheetFoot").hidden)footSheet();},{passive:true});
    for(const type of ["scroll","resize"])window.visualViewport?.addEventListener(type,footSheet,{passive:true});
    // A finger on a sheet never moves the page behind it, also where the sheet itself has nothing to scroll.
    const scrolls=at=>{const {overflowX,overflowY}=getComputedStyle(at);return /auto|scroll/.test(overflowY)&&at.scrollHeight>at.clientHeight||/auto|scroll/.test(overflowX)&&at.scrollWidth>at.clientWidth;};
    for(const sheet of document.querySelectorAll("dialog,#documentActions,#mobileBackdrop"))sheet.addEventListener("touchmove",event=>{
      if(!event.cancelable||event.target.closest("input,textarea,select"))return;
      for(let at=event.target;at;at=at===sheet?null:at.parentElement)if(scrolls(at))return;
      event.preventDefault();
    },{passive:false});
    el("documentActions").addEventListener("click",e=>{
      if(!e.target.closest("button,a"))return;
      setMobileMenu(false);
      // On a phone the buttons at the top of the page are in here instead.
      const press=e.target.closest("[data-press]")?.dataset.press;
      if(press)el(press).click();
    });
    document.addEventListener("keydown",e=>{if(e.key==="Escape")setMobileMenu(false);});
    phone.addEventListener("change",()=>setMobileMenu(false));
    document.addEventListener("click",e=>{
      const opener=e.target.closest("[data-dialog]");
      if (opener) {
        const dialog = el(opener.dataset.dialog);
        dialog.querySelector(".dialog-warning").textContent="";
        dialog.showModal();
      }
      if (e.target.closest("[data-close]")) e.target.closest("dialog").close();
      const go=e.target.closest("[data-go]");
      if (go) {setMobileView("layout");jumpTo(go.dataset.go);if(!touch.matches)rowFor(go.dataset.go).querySelector(".slot-amps").focus();}
    });
    for (const id of ["panelsDialog","settingsDialog"]) {
      el(id).addEventListener("click",e=>{
        if (e.target.closest("button")) el(id).close();
      },true);
    }
  }
  // Which breaker everything goes by, without showing its card.
  function pointAt(key) {
    selected=owner(breakerNumber(key));
    selectedKey=key;
    renderPanel();
  }
  // What the buttons of a breaker do. They are the same on its card and on its full sheet.
  function breakerAct(act,inSheet) {
    const c=inSheet&&!detailEmpty?circuitFor(detailCircuitId):circuitAt(selectedKey),sheet=el("circuitDetailDialog");
    if(inSheet&&["seeOutlets","assignOutlets","focusName"].includes(act))sheet.close();
    if(act==="moreBtn")openBreakerDetail();
    else if(act==="confirmBtn")openConfirm(c);
    else if(act==="moveBtn")openMove();
    else if(act==="unassignBtn")assignCircuit(c,"");
    else if(act==="markSpare")setUnused(selectedKey,unusedAt(selectedKey)?"":"spare");
    else if(act==="assignOutlets")openPicker();
    else if(act==="focusName"){setMobileView("layout",false);jumpTo(selectedKey);rowFor(selectedKey).querySelector(".slot-name").focus();}
    else if(act==="seeOutlets"){
      const only={panel:state.id,circuit:c.id};
      if(bestFloor(only))openHouse(only);else showTable(only);
    }
  }
  function rowFor(key) {
    return el("panelGrid").querySelector(`[data-key="${key}"]`);
  }
  function jumpTo(key) {
    selectKey(key);
    rowFor(key).scrollIntoView({block:"nearest"});
  }
  function closeChoices(input) {
    input.setAttribute("aria-expanded","false");
    input.removeAttribute("aria-activedescendant");
    input.parentElement.querySelector(".matches").hidden = true;
  }
  function showChoices(input, all=false) {
    if (input.readOnly) return;
    const key = input.closest("[data-key]").dataset.key, list = input.parentElement.querySelector(".matches");
    const q = all ? "" : normalizeSearch(input.value);
    const results = state.circuits.filter(c=>c.assignment!==key && normalizeSearch(c.name).includes(q))
      .sort((a,b)=>Number(isCompatible(b.voltage,key))-Number(isCompatible(a.voltage,key)));
    const options = results.map(c=>`<div role="option" data-id="${c.id}" aria-disabled="${!isCompatible(c.voltage,key)}">
      <b>${escapeHTML(c.name || "Unnamed circuit")}</b><span>${c.assignment?"Breaker "+c.assignment:"Unassigned"} · ${c.voltage} V${c.amps?" · "+c.amps+" A":""}</span></div>`);
    if (q && !state.circuits.some(c=>normalizeSearch(c.name)===q)) {
      if (circuitAt(key)) options.push(`<div role="option" data-id="rename"><b>Rename to “${escapeHTML(input.value.trim())}”</b><span>Keep wire and linked outlets</span></div>`);
      options.push(`<div role="option" data-id="new"><b>+ Create “${escapeHTML(input.value.trim())}”</b></div>`);
    }
    if (!circuitAt(key)) {
      const words = [["spare","Spare","Breaker with nothing connected"],...(/^\d+$/.test(key)?[["blank","Blank","No breaker in this space"]]:[])].filter(([word])=>unusedAt(key)!==word && (!q || word.startsWith(q)));
      options.unshift(...words.map(([word,name,about])=>`<div role="option" data-id="${word}"><b>${name}</b><span>${about}</span></div>`));
    }
    if (!options.length) { closeChoices(input); return; }
    list.id = "choices-"+key;
    list.innerHTML = options.join("");
    list.hidden = false;
    const rect = input.getBoundingClientRect();
    const bottom = cardTop();
    list.classList.toggle("above",rect.bottom>bottom-220 && rect.top>bottom-rect.bottom);
    [...list.children].forEach((item,i)=>item.id=list.id+"-"+i);
    input.setAttribute("aria-controls",list.id);
    input.setAttribute("aria-expanded","true");
    input.removeAttribute("aria-activedescendant");
  }
  function commitName(input, id) {
    const key = input.closest("[data-key]").dataset.key;
    const name = input.value.trim(), current = circuitAt(key);
    typingIn = null;
    closeChoices(input);
    input.value = current?.name || "";
    if (!id && (!name || name===current?.name?.trim())) return;
    // Someone who names an empty one "Spare" means just that, unless there is a circuit called Spare.
    const word = id || (state.circuits.some(c=>normalizeSearch(c.name)===normalizeSearch(name)) ? "" : normalizeSearch(name));
    if (!current && (word==="spare" || word==="blank" && /^\d+$/.test(key))) { setUnused(key,word); return; }
    if (id==="rename" && current && name && home().role!=="viewer") {
      renameCircuit(current.id,name);
      return;
    }
    const matches = state.circuits.filter(c=>normalizeSearch(c.name)===normalizeSearch(name));
    if (!id && matches.length>1) {notify("Choose a matching circuit from the list.");return;}
    const choice = id ? circuitFor(Number(id)) : matches[0];
    if (choice) assignCircuit(choice,key);
    // What feeds a subpanel can't leave its breaker, so a new name is always for the circuit itself.
    else if (name && current && home().role!=="viewer" && feederChildren(state.id,current.id).length) renameCircuit(current.id,name);
    else if (name) assignCircuit(newCircuit(name,key),key,true);
  }
  function moveTo(key, target, mode) {
    if (!target || key===target) return;
    if (mode==="breaker") swapBreakers(owner(breakerNumber(key)),owner(breakerNumber(target)));
    else if (circuitAt(key)) assignCircuit(circuitAt(key),target);
    else notify("There is no circuit here to move.");
  }
  function fillDestinations() {
    const whole = el("moveKind").value==="breaker";
    el("moveHint").textContent = whole?"The breaker moves with its amps and circuits. It trades places with the one at the destination.":
      "The circuit moves with its wire and outlets. Breakers and their amps stay. If the destination has a circuit, the two swap.";
    el("moveTarget").innerHTML = assignments().filter(key=>{
      const n = owner(breakerNumber(key));
      return whole ? n!==selected && keysAt(n)[0]===key : key!==selectedKey && isCompatible(circuitAt(selectedKey)?.voltage,key);
    }).map(key=>{
      const n = owner(breakerNumber(key));
      const labels = (whole?keysAt(n):[key]).map(k=>[k,circuitAt(k)?.name||(unusedAt(k)?emptyWord(k):"—"),state.ratings[k]?state.ratings[k]+" A":""].join(" "));
      return `<option value="${key}">${escapeHTML(labels.join(" · "))}</option>`;
    }).join("");
    el("moveDialog").querySelector('[value="move"]').disabled = !el("moveTarget").value;
  }
  function openMove() {
    if (home().role==="viewer") return;
    el("moveTitle").textContent = "Move from "+selectedKey;
    el("moveKind").options[0].disabled = !circuitAt(selectedKey);
    el("moveKind").value = moveDefault();
    fillDestinations();
    el("moveDialog").returnValue = "";
    el("moveDialog").showModal();
  }
  function wireDrag(grid) {
    let drag, frame, holdTimer;
    // The real grid stays underneath and keeps the finger. Only its picture changes, so targets never shift about.
    function updateTarget() {
      const {x,y,source,mode} = drag;
      const target = document.elementFromPoint(x,y)?.closest("[data-key]");
      if (target!==drag.target) {
        const key = source.dataset.key, to = target?.dataset.key;
        const same = !target || (mode==="breaker" ? owner(breakerNumber(to))===owner(breakerNumber(key)) : to===key);
        const why = !circuitAt(key) && mode!=="breaker" ? whyNotMove(key,key,mode) : same ? "" : whyNotMove(key,to,mode);
        drag.target?.classList.remove("no-drop");
        drag.target = target;
        const shown = !same && !why;
        if (shown) showMovePreview(key,to,mode);
        else hideMovePreview();
        // The panel itself says it all then, and the label would only cover it.
        drag.ghost.hidden = shown;
        target?.classList.toggle("no-drop",!!why && !same);
        drag.ghost.textContent = why || drag.label;
        drag.ghost.className = "drag-ghost"+(why?" refused":"")+(drag.touch?" above":"");
      }
      const bottom = window.innerHeight;
      // Near an edge the page scrolls, faster the closer it gets. A sideways swap there keeps both under the pointer.
      const depth = y<56 && y<drag.startY-8 ? y-56 : y>bottom-56 && y>drag.startY+8 ? y-bottom+56 : 0;
      if (depth) window.scrollBy(0,Math.max(-14,Math.min(14,depth/4)));
      frame = requestAnimationFrame(updateTarget);
    }
    function place(e) {
      drag.x=e.clientX; drag.y=e.clientY;
      // Beside the pointer, or centered above a finger without leaving the screen.
      const half = drag.touch ? drag.ghost.offsetWidth/2+8 : 0;
      drag.ghost.style.transform = `translate(${Math.max(half,Math.min(window.innerWidth-half,drag.x))}px,${drag.y}px)`;
    }
    function lift(e) {
      clearTimeout(holdTimer);
      const {source} = drag, key = source.dataset.key;
      source.querySelector("input:focus")?.blur();
      window.getSelection?.()?.removeAllRanges();
      drag.label = drag.mode==="breaker" ? "Breaker "+designation(owner(breakerNumber(key))) : circuitAt(key)?.name || "Unnamed circuit";
      drag.ghost = document.createElement("div");
      drag.ghost.className = "drag-ghost"+(drag.touch?" above":"");
      drag.ghost.textContent = drag.label;
      document.body.append(drag.ghost);
      document.body.classList.add("moving");
      source.classList.add("dragging");
      place(e);
      updateTarget();
    }
    function cancel() {
      if (!drag) return;
      clearTimeout(holdTimer);
      cancelAnimationFrame(frame);
      drag.target?.classList.remove("no-drop");
      drag.source.classList.remove("dragging");
      if (drag.ghost) {
        drag.ghost.remove();
        document.body.classList.remove("moving");
        hideMovePreview();
      }
      drag = null;
    }
    grid.addEventListener("pointerdown",e=>{
      const held = e.target.closest(".tile,.hardware");
      if (e.button || !e.isPrimary || home().role==="viewer" || !held) return;
      // While someone types, dragging picks letters, and the list of names scrolls.
      if (e.target.matches("input:focus") || e.target.closest(".matches")) return;
      cancel();
      const handle = !!e.target.closest(".grip"), touch = e.pointerType!=="mouse";
      const source = e.target.closest("[data-key]");
      // Holding the breaker moves the breaker. Holding the name beside it moves only that circuit.
      drag = {source,mode:e.target.closest(".hardware")||!circuitAt(source.dataset.key)?"breaker":"circuit",x:e.clientX,y:e.clientY,startY:e.clientY,id:e.pointerId,touch,handle:handle&&!touch};
      e.target.setPointerCapture(e.pointerId);
      // The lines are only for dragging, so they need less of a hold than the breaker does. A mouse needs none there.
      if (!drag.handle) holdTimer = setTimeout(()=>lift(e),handle?250:400);
    });
    // Keep native scrolling until the hold completes. Changing touch-action
    // mid-gesture cannot claim a swipe, so cancel only held touch moves here.
    grid.addEventListener("touchmove",e=>{
      if (e.touches.length!==1) { cancel(); return; }
      if (drag?.ghost && e.cancelable) e.preventDefault();
    },{passive:false});
    grid.addEventListener("touchstart",e=>{
      if (e.touches.length!==1) cancel();
    },{passive:true});
    // A long press on a phone would otherwise open a menu or pick a word.
    for (const type of ["dragstart","contextmenu","selectstart"]) grid.addEventListener(type,e=>{if(drag)e.preventDefault();});
    grid.addEventListener("pointermove",e=>{
      if (!drag || drag.id!==e.pointerId) return;
      if (!drag.ghost) {
        const far = Math.hypot(e.clientX-drag.x,e.clientY-drag.y);
        if (drag.handle) { if (far>=4) lift(e); }
        // A swipe before the hold completes cancels this gesture entirely.
        else if (far>8) cancel();
        return;
      }
      place(e);
    });
    grid.addEventListener("pointerup",e=>{
      if (!drag || e.pointerId!==drag.id) return;
      const {source,ghost,mode} = drag;
      const target = document.elementFromPoint(e.clientX,e.clientY)?.closest("[data-key]");
      const allowed = ghost && target && target!==source && !whyNotMove(source.dataset.key,target.dataset.key,mode);
      cancel();
      if (!ghost) return;
      // The click that follows letting go isn't meant for whatever is underneath.
      grid.addEventListener("click",stopClick,{capture:true,once:true});
      function stopClick(event) { event.preventDefault();event.stopImmediatePropagation(); }
      setTimeout(()=>grid.removeEventListener("click",stopClick,true),50);
      if (allowed) moveTo(source.dataset.key,target.dataset.key,mode);
    });
    grid.addEventListener("lostpointercapture",cancel);
    grid.addEventListener("pointercancel",cancel);
    document.addEventListener("keydown",e=>{if (e.key==="Escape") cancel();});
    window.addEventListener("blur",cancel);
  }
  function wireTapSelection(grid) {
    const fields=".slot-amps,.slot-name";
    let editOnTap = false;
    // Focus opens the phone keyboard before click. Wait until the completed
    // tap so selecting an unselected breaker never starts editing it.
    const holdFocus=e=>{
      if(e.target.matches(fields) && e.target!==document.activeElement) e.preventDefault();
    };
    grid.addEventListener("pointerdown",e=>{
      const row=e.target.closest("[data-key]");
      editOnTap=!!row && picked && row.dataset.key===selectedKey;
      holdFocus(e);
    });
    grid.addEventListener("mousedown",holdFocus);
    grid.addEventListener("click",e=>{
      const row=e.target.closest("[data-key]");
      if(!row || e.target.closest(".matches,.num,.grip"))return;
      const key=row.dataset.key;
      const canEdit=editOnTap && key===selectedKey;
      editOnTap=false;
      if(key!==selectedKey || !picked) {
        // Commit an open edit in the previous row before the selection moves.
        if(document.activeElement?.matches?.(fields))document.activeElement.blur();
        selectKey(key);
      }
      const field=e.target.matches(fields) ? e.target : e.target.closest(".handle") ? row.querySelector(".slot-amps") :
        e.target.closest(".tile") ? row.querySelector(".slot-name") : null;
      if(!field || field.readOnly)return;
      if(!canEdit) {e.preventDefault();return;}
      if(document.activeElement===field)return;
      const original=field.value;
      field.focus({preventScroll:true});
      field.select();
      // Touch browsers can place a caret after focus selected the text.
      requestAnimationFrame(()=>{
        if(document.activeElement===field && field.value===original)field.select();
      });
    });
  }
  function wireMap() {
    const grid = el("panelGrid");
    wireDrag(grid);
    wireTapSelection(grid);
    el("compareBtn").onclick=showComparison;
    el("compareGrid").onclick=e=>{
      const row=e.target.closest("[data-compare-key]");
      if(row)highlightPosition(row.dataset.compareKey);
    };
    el("openBreaker").onclick=()=>{
      el("compareDialog").close();
      const key=el("openBreaker").dataset.keyToOpen;
      setMobileView("layout",false);
      jumpTo(key);
      rowFor(key).querySelector(".num").focus({preventScroll:true});
    };
    el("dragHint").textContent = "Tap a breaker to see it, and tap again to change its name or amps. To move a circuit, hold its name and drag. To move the whole breaker, hold the breaker itself.";
    el("undoMove").addEventListener("click",undoMove);
    el("moveKind").addEventListener("change",fillDestinations);
    el("moveDialog").addEventListener("close",()=>{
      if (el("moveDialog").returnValue==="move") moveTo(selectedKey,el("moveTarget").value,el("moveKind").value);
    });
    el("wireAlerts").addEventListener("click",e=>{
      const {alert,dismiss}=e.target.dataset;
      if(alert)jumpTo(alert);
      else if(dismiss)askHideWire(circuitFor(Number(dismiss)));
    });
    function changeAmps(e) {
      const input = e.target;
      if (!input.matches(".slot-amps")) return;
      const key = input.closest("[data-key]").dataset.key;
      setRating(key,input.value);
      input.value = state.ratings[key] ?? "";
      syncHandle(input);
    }
    el("circuitDetailBody").addEventListener("keydown",e=>{if(e.key==="Enter"&&e.target.matches("input"))e.target.blur();});
    grid.addEventListener("change",changeAmps);
    grid.addEventListener("focusin",e=>{
      const key=e.target.closest("[data-key]")?.dataset.key;
      // Pressing a number focuses it too, but the page may only move once the click is over.
      if (!key || !e.target.matches("input,:focus-visible")) return;
      if (key!==selectedKey || !picked) selectKey(key);
      if (e.target.matches("input")) e.target.select();
      if (e.target.matches(".slot-name") && !e.target.value) showChoices(e.target,true);
    });
    grid.addEventListener("input",e=>{
      if(e.target.matches(".slot-name"))showChoices(e.target);
      if(e.target.matches(".slot-amps"))syncHandle(e.target);
    });
    grid.addEventListener("focusout",e=>{
      if (!e.target.matches(".slot-name") || e.target.readOnly) return;
      if (document.visibilityState==="hidden") {closeChoices(e.target);return;}
      commitName(e.target);
    });
    grid.addEventListener("pointerdown",e=>{
      if(e.target.closest(".matches"))e.preventDefault();
    });
    grid.addEventListener("click",e=>{
      const row=e.target.closest("[data-key]");
      if(!row)return;
      if(row.dataset.key!==selectedKey || !picked) selectKey(row.dataset.key);
      const option=e.target.closest("[role=option]");
      if(option) {
        const field=row.querySelector(".slot-name");
        commitName(field,option.dataset.id);
        field.blur();
      } else if (e.target===document.activeElement && e.target.matches(".slot-name") && !e.target.value && e.target.getAttribute("aria-expanded")==="false") showChoices(e.target,true);
    });
    grid.addEventListener("keydown",e=>{
      const input=e.target;
      if (!input.matches("input") || input.readOnly || e.isComposing) return;
      if (e.key==="Escape") {
        input.value=input.matches(".slot-name") ? circuitAt(selectedKey)?.name||"" : state.ratings[selectedKey]??"";
        if(input.matches(".slot-amps"))syncHandle(input);
        input.blur();return;
      }
      if (input.matches(".slot-amps")) {if(e.key==="Enter")input.blur();return;}
      if (e.key==="ArrowDown" && input.getAttribute("aria-expanded")==="false") showChoices(input,true);
      const list=input.parentElement.querySelector(".matches");
      const items=list.hidden ? [] : [...list.children];
      const active=items.findIndex(item=>item.getAttribute("aria-selected")==="true");
      if (items.length && ["ArrowDown","ArrowUp"].includes(e.key)) {
        e.preventDefault();
        const index=e.key==="ArrowDown"?(active+1)%items.length:active<=0?items.length-1:active-1;
        items.forEach((item,i)=>item.setAttribute("aria-selected",i===index));
        items[index].scrollIntoView({block:"nearest"});
        input.setAttribute("aria-activedescendant",items[index].id);
      } else if (e.key==="Enter") {
        e.preventDefault();
        commitName(input,items[active]?.dataset.id);
        input.blur();
      }
    });
  }
  function wireEvents() {
    wireMobileEvents();
    wireWorkspace();
    wireNews();
    document.addEventListener("click",event=>{
      const button=event.target.closest("[data-detail-circuit]");
      if(button)openCircuitDetail(Number(button.dataset.detailCircuit),Number(button.dataset.detailPanel||state.id));
    });
    el("circuitDetailCloseBtn").addEventListener("click",()=>el("circuitDetailDialog").close());
    el("circuitDetailDialog").addEventListener("close",()=>{detailCircuitId=null;detailEmpty=false;});
    el("circuitDetailBody").addEventListener("change",event=>updateDetail(event.target));
    el("circuitDetailBody").addEventListener("click",event=>{
      if(event.target.closest("[data-remove-circuit]")){removeCircuit(detailCircuitId);return;}
      const look=event.target.closest("[data-look-color],[data-look-icon]");
      if(look){setLook(circuitFor(detailCircuitId),look.dataset.lookIcon===undefined?"color":"icon",look.dataset.lookColor??look.dataset.lookIcon);return;}
      const wire=event.target.closest("[data-wire]")?.dataset.wire;
      if(wire==="hide"){askHideWire(circuitFor(detailCircuitId));return;}
      if(wire==="show"){delete circuitFor(detailCircuitId).wireOk;renderAll();return;}
      const button=event.target.closest("[data-detail-open-panel]");
      if(button){el("circuitDetailDialog").close();choosePanel(Number(button.dataset.detailOpenPanel));setMobileView("layout");}
    });
    el("checkUpdatesBtn").addEventListener("click",checkPortableUpdate);
    el("updateCancelBtn").addEventListener("click",()=>el("updateDialog").close());
    el("updateInstallBtn").addEventListener("click",installPortableUpdate);
    el("homeSelect").addEventListener("change",e=>{const chosen=workbook.homes.find(h=>h.id===Number(e.target.value));if(!chosen)return;workbook.selectedHomeId=chosen.id;workbook.selectedPanelId=chosen.panels[0].id;state=chosen.panels[0];selected=1;renderAll();});
    el("renameHomeBtn").addEventListener("click",()=>{const name=prompt("Rename this home or location:",home().name);if(name===null)return;const clean=name.trim().slice(0,80);if(!clean){notify("Enter a home name.");return;}home().name=clean;renderAll();});
    el("panelNav").addEventListener("click",e=>{const button=e.target.closest("[data-open-panel]");if(button)choosePanel(Number(button.dataset.openPanel));});
    el("linkedPanels").addEventListener("click",e=>{const button=e.target.closest("[data-open-panel]");if(button)choosePanel(Number(button.dataset.openPanel));});
    el("addHomeBtn").addEventListener("click",async()=>{const name=prompt("Name this home or location:",`Home ${workbook.nextHomeId}`);if(name===null)return;const clean=name.trim().slice(0,80);if(!clean){notify("Enter a home name.");return;}try{const {home:h}=await api("/api/homes","POST",{name:clean});h.panels.forEach(normalizeRatings);workbook.homes.push(h);savedHomes.set(h.id,homeSnapshot(h));workbook.nextHomeId=Math.max(workbook.nextHomeId,h.id+1);workbook.selectedHomeId=h.id;workbook.selectedPanelId=h.panels[0].id;state=h.panels[0];selected=1;renderAll();}catch(error){notify(error.message);}});
    el("addMainBtn").addEventListener("click",()=>{const name=prompt("Name this main panel:",`Main panel ${home().panels.filter(p=>p.kind==="main").length+1}`);if(name===null)return;const clean=name.trim().slice(0,80);if(!clean){notify("Enter a panel name.");return;}const p=makePanel(allocatePanelId(),clean);home().panels.push(p);choosePanel(p.id);});
    el("addSubBtn").addEventListener("click",()=>{
      el("newSubName").value="";el("newSubFeeder").innerHTML=feederOptions(state.id);
      if(el("newSubFeeder").options.length===1){notify("Add an unused 240 V circuit with a breaker and amp rating to this panel first.");return;}
      el("addSubDialog").returnValue="";toType(el("addSubDialog"));el("addSubDialog").showModal();el("newSubName").focus({preventScroll:true});
    });
    el("addSubDialog").addEventListener("close",()=>{if(el("addSubDialog").returnValue!=="confirm")return;try{
      const name=el("newSubName").value.trim();if(!name)throw Error("Enter a subpanel name.");
      const feeder=validateFeeder(state.id,el("newSubFeeder").value);
      const panel=makePanel(allocatePanelId(),name,"sub",state.id);panel.parentCircuitId=feeder.id;
      home().panels.push(panel);choosePanel(panel.id);notify("Subpanel added with the selected 240 V feeder.",true);
    }catch(error){notify(error.message);}});
    el("parentPanelSelect").addEventListener("change",e=>{const parent=panelById(Number(e.target.value));if(!parent || descendants(state.id).has(parent.id))return;state.parentPanelId=parent.id;state.parentCircuitId=null;renderAll();notify("Choose an unused 240 V feeder from the new source panel.");});
    el("feederCircuitSelect").addEventListener("change",e=>{try{const feeder=validateFeeder(state.parentPanelId,e.target.value,state.id,state);state.parentCircuitId=feeder.id;renderAll();}catch(error){notify(error.message);renderNavigation();}});
    el("goParentBtn").addEventListener("click",()=>choosePanel(state.parentPanelId));
    el("convertPanelBtn").addEventListener("click",convertPanel);
    el("deletePanelBtn").addEventListener("click",deletePanel);
    el("convertParent").addEventListener("change",e=>{el("convertFeeder").innerHTML=feederOptions(e.target.value,null,state.id,state);});
    el("convertDialog").addEventListener("close",()=>{if(el("convertDialog").returnValue==="confirm")try{finishConversion();}catch(error){notify(error.message);}});
    el("panelImportChoices").addEventListener("change",updateImportFields);
    el("importTargetPanel").addEventListener("change",updateImportFields);
    el("importParent").addEventListener("change",e=>{el("importFeeder").innerHTML=feederOptions(e.target.value,null,null,pendingPanelImport);});
    el("panelImportDialog").addEventListener("close",()=>{try{if(el("panelImportDialog").returnValue==="confirm")finishPanelImport();}catch(error){notify(error.message);}finally{pendingPanelImport=null;}});
    wireMap();
    el("autoColors").addEventListener("change",e=>{
      if(e.target.checked)home().autoColors=true;else delete home().autoColors;
      renderAll();
    });
    el("spaceCount").addEventListener("change",e=>setSpaces(Number(e.target.value)));
    el("panelName").addEventListener("input",e=>{state.name=e.target.value;save();el("panelCaption").textContent=state.name.trim()||"Untitled panel";renderNavigation();});
    el("addCircuitBtn").addEventListener("click",addCircuit);
    el("circuitRows").addEventListener("input",e=>{if(e.target.matches('[data-field="name"]'))updateCircuit(e.target,false);});
    el("circuitRows").addEventListener("change",e=>{if(e.target.matches('[data-field="assignment"],[data-field="voltage"],[data-field="wire"],[data-field="labelMode"],[data-field="name"]'))updateCircuit(e.target,true);});
    el("circuitRows").addEventListener("click",e=>{const btn=e.target.closest("[data-delete]");if(!btn)return;removeCircuit(Number(btn.dataset.delete));});
    el("addPointBtn").addEventListener("click",()=>editPoint());
    for(const [table,prefix] of [["circuits","circuit"],["points","point"]]){
      el(`${prefix}Search`).addEventListener("input",()=>applyTableSearch(table));
      el(`${prefix}Filter`).addEventListener("click",()=>{
        const open=el(`${prefix}Options`).classList.toggle("open");
        el(`${prefix}Filter`).setAttribute("aria-expanded",open);
      });
      el(`${prefix}Sort`).innerHTML=SORT_FIELDS[table].map(key=>`<option value="${key}">${SORT_WORDS[key]}</option>`).join("");
      el(`${prefix}Sort`).addEventListener("change",e=>{if(e.target.value!==sorts[table].key)changeSort(table,e.target.value);});
      document.querySelector(`[data-sort-turn="${table}"]`).addEventListener("click",()=>changeSort(table,sorts[table].key));
      el(`${prefix}SearchColumn`).addEventListener("change",()=>applyTableSearch(table));
      el(`${prefix}SearchScope`).addEventListener("change",()=>applyTableSearch(table));
      el(`${prefix}SearchResults`).addEventListener("click",event=>{
        const button=event.target.closest("[data-open-search-panel]");
        if(!button)return;
        el(`${prefix}SearchScope`).value="panel";
        choosePanel(Number(button.dataset.openSearchPanel));
      });
    }
    el("pointRows").addEventListener("input",e=>{if(e.target.matches('[data-point-field="name"],[data-point-field="location"]'))updatePoint(e.target,false);});
    el("pointRows").addEventListener("change",e=>{if(e.target.matches('[data-point-field="name"],[data-point-field="location"],[data-point-field="room"],[data-point-field="circuitId"]'))updatePoint(e.target,true);});
    el("pointRows").addEventListener("click",e=>{const btn=e.target.closest("[data-delete-point]");if(!btn)return;const id=Number(btn.dataset.deletePoint);const p=state.points.find(x=>x.id===id);if(!p)return;if(!confirm(`Delete ${pointName(p)}? Its number will not be reused.`))return;changeWithUndo(`${pointName(p)} deleted.`,()=>deletePointRecord(p));});
    for (const [table,id] of [["circuits","circuitTable"],["points","pointTable"]]) el(id).addEventListener("click",e=>{const button=e.target.closest("[data-sort-key]");if(button)changeSort(table,button.dataset.sortKey);});
    el("printDirectoryBtn").addEventListener("click",()=>openScopeDialog("print"));window.addEventListener("afterprint",()=>{delete document.body.dataset.print;});
    el("exportBtn").addEventListener("click",()=>openScopeDialog("export"));
    el("scopeDialog").addEventListener("close",()=>{if(el("scopeDialog").returnValue!=="confirm")return;const scope=el("scopeChoices").querySelector('input[name="scopeOption"]:checked')?.value;if(!scope)return;if(scopeMode==="print")print(scope);else exportJSON(scope);});
    el("importBtn").addEventListener("click",()=>el("importFile").click());
    el("importFile").addEventListener("change",async e=>{const file=e.target.files?.[0];e.target.value="";if(!file)return;if(file.size>20*1024*1024){notify("The JSON file exceeds 20 MB.");return;}try{await importJSON(JSON.parse(await file.text()));}catch(error){notify(`Import failed: ${error.message}`);}});
  }
  async function init() {
    for(let n=2;n<=84;n+=2){const option=document.createElement("option");option.value=n;option.textContent=`${n} spaces`;el("spaceCount").append(option);}
    wireAccountEvents();
    let view="layout";
    try{view=sessionStorage.getItem(MOBILE_VIEW_KEY)||view;}catch{ /* Use the default view. */ }
    setMobileView(view,false);
    if(location.protocol==="file:"){
      offerLegacyExport("Run Panelbook.exe, then import your old JSON export. This file page can export data saved by this browser.");
      return;
    }
    try{
      const status=await api("/api/status");
      requireSetupCode=!!status.requireSetupCode;
      el("brandSubtitle").textContent=`Residential panel directory · v${status.version}`;
      if(status.needsSetup){
        el("authForm").dataset.setup="true";
        el("authTitle").textContent=status.canUseLocal?"Choose how to start":"Create first account";
        el("authDescription").textContent=status.canUseLocal?"Use Panelbook on this machine without a login, or create a login for accounts and sharing.":"This account can create users and share homes.";
        el("authSubmit").textContent=status.canUseLocal?"Create login":"Create account";
        el("localOnlyBtn").hidden=!status.canUseLocal;
        el("loginChoiceLabel").hidden=!status.canUseLocal;
        el("setupAccess").hidden=!!status.localMode;
        el("setupTokenField").hidden=false;
        const token=/^#setup=(.+)$/.exec(location.hash)?.[1];
        if(token)el("setupToken").value=decodeURIComponent(token);
      }else if(status.user)await enterApp(status);
      else{setAuthMode("login");el("authModeBtn").hidden=false;}
    }catch(error){offerLegacyExport(`Could not reach the Panelbook server: ${error.message}. Run Panelbook.exe.`);}
  }
  init();
})();
