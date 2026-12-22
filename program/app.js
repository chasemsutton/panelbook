(() => {
  "use strict";
  const STORAGE_KEY = "panelbook-workspace-v4";
  const SORT_KEY = "panelbook-sort-preference-v1";
  const MOBILE_VIEW_KEY = "panelbook-mobile-view-v1";
  const MOBILE_VIEWS = ["layout","circuits","points"];
  const phone = window.matchMedia("(max-width:700px)");
  const SORT_FIELDS = {circuits:["assignment","name","voltage","amps","gauge","labelMode"],points:["circuitId","name","location","id"]};
  const GAUGES = {"14":15,"12":20,"10":30,"8":40,"6":55,"4":70,"2":95,"1/0":125};
  const VERIFICATION_LABELS = {unverified:"Unverified",confirmed:"Confirmed","needs-recheck":"Needs rechecking"};
  const PROTECTION_LABELS = {unknown:"Unknown / not recorded",none:"No GFCI / AFCI",gfci:"GFCI",afci:"AFCI",dual:"GFCI + AFCI"};
  const emptyVerification = () => ({status:"unverified",verifiedAt:"",verifiedBy:""});
  const emptyProtection = () => ({type:"unknown",deviceKind:"custom",devicePointId:null,device:"",resetLocation:""});
  const el = id => document.getElementById(id);
  const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"})[c]);
  const makePanel = (id,name,kind="main",parentPanelId=null) => ({id,name,kind,parentPanelId,parentCircuitId:null,spaces:24,types:{},ratings:{},circuits:[],nextCircuitId:1,points:[],nextPointId:1});
  const initial = () => ({version:4,homes:[{id:1,name:"Home",panels:[makePanel(1,"Main panel")]}],nextHomeId:2,nextPanelId:2,selectedHomeId:1,selectedPanelId:1});
  let workbook = initial();
  let state = workbook.homes[0].panels[0];
  let selected = 1, selectedKey = "1", lastMove = null;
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
  let saveBlocked = false;
  let appEventsWired = false;
  let resetUserId = null;
  let detailCircuitId = null;
  // Phones show compact rows; one row per table can be opened for editing.
  const editingRows = {circuits:null,points:null}, openLocations = new Set();

  async function api(path,method="GET",data) {
    const options={method,credentials:"same-origin",headers:{}};
    if(data!==undefined){options.headers["Content-Type"]="application/json";options.body=JSON.stringify(data);}
    if(method!=="GET" && csrfToken)options.headers["X-Panelbook-CSRF"]=csrfToken;
    const response=await fetch(path,options);
    const result=await response.json();
    if(!response.ok){const error=Error(result.error||`Request failed (${response.status}).`);error.status=response.status;throw error;}
    return result;
  }

  function homeSnapshot(h) { return JSON.stringify({name:h.name,panels:h.panels}); }
  function allocatePanelId() {
    let id;
    do {const bytes=crypto.getRandomValues(new Uint8Array(6));id=bytes.reduce((value,byte)=>value*256+byte,0)+1;}
    while(workbook.homes.some(h=>h.panels.some(p=>p.id===id)));
    workbook.nextPanelId=Math.max(workbook.nextPanelId,id+1);
    return id;
  }

  async function loadWorkspace() {
    const response=await api("/api/workspace");
    const homes=response.homes;
    for(const h of homes) for(const panel of h.panels) normalizeRatings(panel);
    if(!homes.length)throw Error("No homes are available for this account.");
    const selectedHome=homes.find(h=>h.id===workbook.selectedHomeId)||homes[0];
    const selectedPanel=selectedHome.panels.find(p=>p.id===workbook.selectedPanelId)||selectedHome.panels[0];
    workbook={version:4,homes,nextHomeId:Math.max(...homes.map(h=>h.id))+1,nextPanelId:Math.max(...homes.flatMap(h=>h.panels.map(p=>p.id)))+1,selectedHomeId:selectedHome.id,selectedPanelId:selectedPanel.id};
    state=selectedPanel;
    savedHomes=new Map(homes.map(h=>[h.id,homeSnapshot(h)]));
    saveBlocked=false;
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
      await saveQueue;
      if(saveBlocked || workbook.homes.some(h=>h.role!=="viewer" && homeSnapshot(h)!==savedHomes.get(h.id)))
        throw Error("Some changes are not saved yet. Export a backup or reload before updating.");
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
          if(status.version===expectedVersion){location.reload();return;}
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
  function pointsFor(id) { return state.points.filter(p => p.circuitId === id); }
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
      device=point?`#${point.id} · ${point.name || "Unnamed point"}`:`Endpoint #${record.devicePointId} no longer on this circuit`;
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
    for(const panel of feederChildren(state.id,circuit.id))panel.parentCircuitId=null;
    state.circuits=state.circuits.filter(c=>c!==circuit);
  }
  function verificationBadge(record) {
    const status=verificationOf(record).status;
    return `<span class="verification-badge ${status}">${VERIFICATION_LABELS[status]}</span>`;
  }
  function verificationNote(record) {
    const v=verificationOf(record);
    return v.verifiedAt?`${v.status==="confirmed"?"Confirmed":"Last confirmed"} ${new Date(v.verifiedAt).toLocaleString()} · ${v.verifiedBy}`:"No confirmation recorded";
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
  function verificationSelect(record,id,attributes,assigned=true) {
    return `<select id="${id}" ${attributes}>${Object.entries(VERIFICATION_LABELS).map(([value,label])=>`<option value="${value}"${verificationOf(record).status===value?" selected":""}${value==="confirmed"&&!assigned?" disabled":""}>${label}</option>`).join("")}</select>`;
  }
  function protectionFields(protection,circuit,prefix,attributes,inherit=false) {
    const values=protection || emptyProtection();
    const choice=values.deviceKind==="point"?`point:${values.devicePointId}`:values.deviceKind || "custom";
    const disabled=inherit&&!protection?" disabled":"";
    const automatic=resolvedProtection({...values,resetLocation:""},circuit).resetLocation;
    return `<div class="detail-fields">
      <label class="dialog-field">Protection type<select id="${prefix}Type" ${attributes} data-protection-field="type">${inherit?`<option value=""${!protection?" selected":""}>Use circuit record</option>`:""}${Object.entries(PROTECTION_LABELS).map(([value,label])=>`<option value="${value}"${protection&&values.type===value?" selected":""}>${label}</option>`).join("")}</select></label>
      <label class="dialog-field">Protective device<select id="${prefix}Device" ${attributes} data-protection-field="deviceChoice"${disabled}>
        <option value="custom"${choice==="custom"?" selected":""}>Custom / endpoint group</option>
        <option value="breaker"${choice==="breaker"?" selected":""}>Breaker itself (${escapeHTML(circuit.assignment || "unassigned")})</option>
        ${pointsFor(circuit.id).map(p=>`<option value="point:${p.id}"${choice===`point:${p.id}`?" selected":""}>#${p.id} · ${escapeHTML(p.name || "Unnamed point")}${p.location?` · ${escapeHTML(p.location)}`:""}</option>`).join("")}</select></label>
      ${choice==="custom"?`<label class="dialog-field detail-wide">Custom protective device / endpoint group<input id="${prefix}CustomDevice" ${attributes} data-protection-field="device" maxlength="160" placeholder="e.g. Hall bathroom outlet group" value="${escapeHTML(values.device)}"${disabled}></label>`:""}
      <label class="dialog-field detail-wide">Reset location${choice!=="custom"?" (optional override)":""}<textarea id="${prefix}Reset" ${attributes} data-protection-field="resetLocation" maxlength="500" rows="2" placeholder="${escapeHTML(automatic || "e.g. Hall bathroom, left of the sink")}"${disabled}>${escapeHTML(values.resetLocation)}</textarea></label>
      ${choice!=="custom"?`<p class="detail-hint detail-wide">Leave the reset location blank to use ${choice==="breaker"?"the panel and breaker position":"the selected endpoint’s location"}. Selected devices follow name and location changes. Moved or deleted endpoints are preserved as custom records.</p>`:""}</div>`;
  }
  function protectionSummary(protection,circuit) {
    const resolved=resolvedProtection(protection,circuit);
    return `<span class="protection-type">${PROTECTION_LABELS[protection.type]}</span><dl class="reset-record"><div><dt>Protective device</dt><dd>${escapeHTML(resolved.device||"Not recorded")}${protection.deviceKind==="custom"&&protection.device?` <small>(custom)</small>`:""}</dd></div><div><dt>Reset location</dt><dd>${escapeHTML(resolved.resetLocation||"Not recorded")}</dd></div></dl>`;
  }
  function openCircuitDetail(circuitId,panelId=state.id) {
    const panel=panelById(panelId);
    if(!panel?.circuits.some(c=>c.id===circuitId))return;
    if(state.id!==panel.id)choosePanel(panel.id);
    detailCircuitId=circuitId;
    renderCircuitDetail();
    if(!el("circuitDetailDialog").open)el("circuitDetailDialog").showModal();
  }
  function renderCircuitDetail() {
    if(detailCircuitId===null)return;
    const c=circuitFor(detailCircuitId);
    if(!c){el("circuitDetailDialog").close();return;}
    const focusId=document.activeElement?.id;
    const openEditors=[...el("circuitDetailBody").querySelectorAll("details[open]")].map(item=>item.querySelector("select").id);
    const points=pointsFor(c.id),confirmed=points.filter(p=>verificationOf(p).status==="confirmed").length;
    const protection=protectionOf(c),overrides=points.filter(p=>p.protection);
    el("circuitDetailTitle").textContent=c.name||"Unnamed circuit";
    el("circuitDetailContext").textContent=`${home().name} · ${state.name} · ${c.assignment?`Breaker ${c.assignment}`:"Unassigned breaker"}`;
    const ancestors=[];
    let cursor=state;
    while(cursor.parentPanelId!==null){
      const parent=panelById(cursor.parentPanelId);
      if(!parent)break;
      const feeder=parent.circuits.find(item=>item.id===cursor.parentCircuitId);
      ancestors.unshift(`<li>${feeder?`<button class="detail-link" type="button" data-detail-circuit="${feeder.id}" data-detail-panel="${parent.id}">${escapeHTML(parent.name)} · breaker ${escapeHTML(feeder.assignment||"unassigned")}</button>`:`${escapeHTML(parent.name)} · feeder not assigned`}</li>`);
      cursor=parent;
    }
    const children=feederChildren(state.id,c.id);
    el("circuitDetailBody").innerHTML=`
      <dl class="circuit-facts"><div><dt>Voltage</dt><dd>${c.voltage} V</dd></div><div><dt>Breaker rating</dt><dd>${c.amps==null?"Not recorded":`${c.amps} A`}</dd></div><div><dt>Wire gauge</dt><dd>${c.gauge?`${escapeHTML(c.gauge)} AWG`:"Not recorded"}</dd></div><div><dt>Points confirmed</dt><dd>${confirmed} / ${points.length}</dd></div></dl>
      <section class="detail-section protection-section" aria-labelledby="detailProtectionTitle"><h3 id="detailProtectionTitle">Protection &amp; reset locations</h3><p class="detail-hint">Points use the circuit record unless their protection is recorded separately.</p><div class="reset-overview"><div><h4>Circuit record</h4>${protectionSummary(protection,c)}</div>${overrides.map(p=>`<div><h4>#${p.id} · ${escapeHTML(p.name||"Unnamed point")}</h4>${protectionSummary(p.protection,c)}</div>`).join("")}</div><details class="circuit-protection-editor"><summary>Edit circuit protection record</summary>${protectionFields(protection,c,"circuitProtection","data-circuit-protection")}</details></section>
      <section class="detail-section" aria-labelledby="detailMappingTitle"><h3 id="detailMappingTitle">Breaker mapping ${verificationBadge(c)}</h3><label class="dialog-field">Verification status${verificationSelect(c,"circuitVerification","data-circuit-verification",!!c.assignment)}</label><p class="verification-note">${escapeHTML(verificationNote(c))}</p>${!c.assignment?`<p class="detail-hint">Assign a breaker in the circuits table before confirming this mapping.</p>`:""}</section>
      ${ancestors.length||children.length?`<section class="detail-section"><h3>Panel connections</h3>${ancestors.length?`<h4>Upstream feeders</h4><ol class="feeder-path">${ancestors.join("")}</ol>`:""}${children.length?`<h4>Supplied subpanels</h4><div class="detail-panel-links">${children.map(p=>`<button type="button" class="button" data-detail-open-panel="${p.id}">${escapeHTML(p.name)} →</button>`).join("")}</div>`:""}</section>`:""}
      <section class="detail-section" aria-labelledby="detailPointsTitle"><h3 id="detailPointsTitle">Connected outlets / switches <span class="count">${points.length}</span></h3><p class="detail-hint">Confirmation records the date and person. Changed breaker or circuit assignments flag confirmed mappings for rechecking.</p><div class="detail-points">${points.map(p=>`<article class="detail-point"><div class="detail-point-heading"><h4>#${p.id} · ${escapeHTML(p.name||"Unnamed point")}</h4>${verificationBadge(p)}</div><p class="point-description">${escapeHTML([p.room,p.location].filter(Boolean).join(" · ")||"Location not recorded")}</p><div class="point-reset">${protectionSummary(protectionOf(c,p),c)}<small>${p.protection?"Recorded for this point":"Uses circuit record"}</small></div><label class="dialog-field">Mapping verification${verificationSelect(p,`pointVerification${p.id}`,`data-point-verification="${p.id}"`)}</label><p class="verification-note">${escapeHTML(verificationNote(p))}</p><details class="point-protection-editor"><summary>Record protection for this point</summary>${protectionFields(p.protection,c,`pointProtection${p.id}`,`data-protection-point="${p.id}"`,true)}</details></article>`).join("")||`<p class="detail-empty">No points are linked yet. Assign outlets / switches to this circuit to document what it supplies.</p>`}</div></section>`;
    if(home().role==="viewer")for(const field of el("circuitDetailBody").querySelectorAll("input,select,textarea"))field.disabled=true;
    el("detailSaveStatus").textContent=home().role==="viewer"?"View-only access":el("saveStatus").textContent;
    for(const id of openEditors){const select=el(id);if(select)select.closest("details").open=true;}
    if(focusId)el(focusId)?.focus({preventScroll:true});
  }
  function updateDetail(target) {
    if(home().role==="viewer")return;
    const c=circuitFor(detailCircuitId);
    if(!c)return;
    if(target.hasAttribute("data-circuit-verification"))setVerification(c,target.value,!!c.assignment);
    else if(target.hasAttribute("data-point-verification")){
      const p=pointsFor(c.id).find(item=>item.id===Number(target.dataset.pointVerification));
      if(!p)return;
      setVerification(p,target.value,p.circuitId!==null);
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
  function danger(c) { return Boolean(c.gauge && Number.isFinite(c.amps) && c.amps > GAUGES[c.gauge]); }
  function save() {
    if (lastMove && !canUndo()) {lastMove=null;updateUndo();}
    queueHomeSave(home()?.id);
  }
  function setSaveStatus(message) {
    el("saveStatus").textContent=message;
    el("saveStatus").parentElement.classList.toggle("failed",message.startsWith("Not saved"));
    el("detailSaveStatus").textContent=message;
  }
  function queueHomeSave(homeId) {
    const h=workbook.homes.find(item=>item.id===homeId);
    if(!h || h.role==="viewer" || saveBlocked || homeSnapshot(h)===savedHomes.get(h.id))return;
    setSaveStatus("Saving…");
    saveQueue=saveQueue.then(async()=>{
      const latest=workbook.homes.find(item=>item.id===h.id);
      if(!latest || latest.role==="viewer")return;
      const snapshot=homeSnapshot(latest);
      if(snapshot===savedHomes.get(h.id))return;
      const response=await api(`/api/homes/${h.id}`,"PUT",{name:latest.name,panels:latest.panels,revision:latest.revision});
      latest.revision=response.revision;
      savedHomes.set(h.id,snapshot);
      setSaveStatus("Saved");
      if(homeSnapshot(latest)!==snapshot)queueHomeSave(latest.id);
    }).catch(error=>{
      setSaveStatus("Not saved · export a backup");
      if(error.status===409)saveBlocked=true;
      notify(error.message);
    });
  }
  function notify(message, ok = false) {
    for (const id of ["settingsDialog","panelsDialog"]) {
      const dialog=el(id);
      if (dialog.open) dialog.querySelector(".dialog-warning").textContent=message;
    }
    const node = el("message"); node.textContent = message; node.classList.toggle("ok", ok);
    el("detailMessage").textContent=el("circuitDetailDialog").open?message:"";
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => {
      node.textContent = "";
      el("detailMessage").textContent = "";
    }, ok ? 2400 : 7000);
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
  function assertPanel(data) {
    if (!data || !Number.isInteger(data.spaces) || data.spaces < 12 || data.spaces > 42 || data.spaces % 2 || typeof data.name !== "string" || !data.types || Array.isArray(data.types) || typeof data.types !== "object" || !Array.isArray(data.circuits) || !Number.isSafeInteger(data.nextCircuitId) || data.nextCircuitId < 1) throw Error("Invalid panel format.");
    if (data.name.length > 80 || data.circuits.length > 84) throw Error("Panel data exceeds the supported size.");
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
    const usedIds = new Set(), usedAssignments = new Set();
    const circuits = data.circuits.map(c => {
      if (!c || !Number.isSafeInteger(c.id) || c.id < 1 || c.id >= data.nextCircuitId || usedIds.has(c.id) || typeof c.name !== "string" || c.name.length > 100 || ![120,240].includes(c.voltage) || !["circuits","points"].includes(c.labelMode) || typeof c.assignment !== "string" || (c.assignment && (!allowed.has(c.assignment) || usedAssignments.has(c.assignment))) || !isCompatible(c.voltage,c.assignment) || !(c.amps === null || (Number.isInteger(c.amps) && c.amps > 0 && c.amps <= 400)) || typeof c.gauge !== "string" || (c.gauge && !(c.gauge in GAUGES))) throw Error("Invalid, conflicting, or incompatible circuit record.");
      usedIds.add(c.id); if (c.assignment) usedAssignments.add(c.assignment);
      if (c.previousAmps!==undefined && (!Number.isInteger(c.previousAmps) || c.previousAmps<1 || c.previousAmps>400)) throw Error("Invalid previous rating.");
      return {id:c.id,name:c.name,assignment:c.assignment,voltage:c.voltage,amps:c.amps,...(c.previousAmps?{previousAmps:c.previousAmps}:{}),gauge:c.gauge,labelMode:c.labelMode,
        verification:assertVerification(c.verification===undefined?{}:c.verification,!!c.assignment),protection:assertProtection(c.protection===undefined?{}:c.protection)};
    });
    if (!Array.isArray(data.points) || data.points.length > 1000 || !Number.isSafeInteger(data.nextPointId) || data.nextPointId < 1) throw Error("Invalid point data.");
    const ids=new Set();
    const points=data.points.map(p=>{
      if (!p || !Number.isSafeInteger(p.id) || p.id < 1 || p.id >= data.nextPointId || ids.has(p.id) || typeof p.name !== "string" || p.name.length > 160 || typeof p.location !== "string" || p.location.length > 500 || !(p.circuitId === null || Number.isSafeInteger(p.circuitId) && usedIds.has(p.circuitId))) throw Error("Invalid or duplicate point of consumption.");
      if(p.room!==undefined && (typeof p.room!=="string"||p.room.length>80))throw Error("Invalid room name.");
      ids.add(p.id);
      return {id:p.id,circuitId:p.circuitId,name:p.name,location:p.location,...(p.room?.trim()?{room:p.room.trim()}:{}),
        verification:assertVerification(p.verification===undefined?{}:p.verification,p.circuitId!==null),protection:p.protection==null?null:assertProtection(p.protection)};
    });
    for(const record of [...circuits,...points]){
      const protection=record.protection,circuitId=Object.hasOwn(record,"circuitId")?record.circuitId:record.id;
      if(!protection || protection.deviceKind==="custom")continue;
      if(circuitId===null || (protection.deviceKind==="point" && !points.some(p=>p.id===protection.devicePointId && p.circuitId===circuitId)))throw Error("Choose a protective endpoint on the same circuit.");
    }
    return normalizeRatings({name:data.name,spaces:data.spaces,types,...(data.ratings?{ratings:{...data.ratings}}:{}),circuits,nextCircuitId:data.nextCircuitId,points,nextPointId:data.nextPointId});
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
      return {id:h.id,name:h.name,panels};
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
      amps:item.amps==null?"":`${item.amps} A`,gauge:item.gauge?`${item.gauge} AWG`:"",
      labelMode:item.labelMode==="points"?"Outlet / switch names":"Circuit name",
      verification:VERIFICATION_LABELS[verificationOf(item).status],
      protection:[protectionSearch(protectionOf(item),item,panel),...panel.points.filter(p=>p.circuitId===item.id&&p.protection).map(p=>protectionSearch(p.protection,item,panel))].join(" ")
    };
    const circuit=panel.circuits.find(c=>c.id===item.circuitId);
    return {circuitId:circuit?`${circuit.assignment||"Unassigned"} · ${circuit.name||"Unnamed circuit"}`:"Unassigned",
      name:item.name||"",room:item.room||"",location:item.location||"",id:String(item.id),verification:VERIFICATION_LABELS[verificationOf(item).status],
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
  function matchesSearch(fields,column,query) {
    return !query || (column==="all"?Object.values(fields):[fields[column]??""]).some(value=>normalizeSearch(value).includes(query));
  }
  function searchResultRow(table,panel,item,fields) {
    const values=table==="circuits"
      ? [panel.name||"Untitled panel",fields.assignment,item.name||"—",fields.voltage,fields.amps||"—",fields.gauge||"—",fields.labelMode]
      : [panel.name||"Untitled panel",fields.circuitId,item.name||"—",[item.room,item.location].filter(Boolean).join(" · ")||"—",String(item.id)];
    return `<tr>${values.map(value=>`<td>${escapeHTML(value)}</td>`).join("")}<td>${table==="circuits"?`<button class="button" type="button" data-detail-circuit="${item.id}" data-detail-panel="${panel.id}">Circuit details</button>`:`<button class="button" type="button" data-open-search-panel="${panel.id}">Open panel</button>`}</td></tr>`;
  }
  function applyTableSearch(table) {
    const prefix=table==="circuits"?"circuit":"point";
    const query=normalizeSearch(el(`${prefix}Search`).value);
    const column=el(`${prefix}SearchColumn`).value;
    const scope=el(`${prefix}SearchScope`).value;
    const wide=scope!=="panel"&&!!query;
    const items=table==="circuits"?state.circuits:state.points;
    const byId=new Map(items.map(item=>[item.id,item]));
    let visible=0;
    for(const row of el(table==="circuits"?"circuitRows":"pointRows").rows){
      const item=byId.get(Number(table==="circuits"?row.dataset.circuitId:row.dataset.pointId));
      const fields=searchFields(table,item);
      row.hidden=!matchesSearch(fields,column,query);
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
      status.textContent=visible?`Showing ${visible} of ${total} ${table==="circuits"?"circuits":"outlets / switches"} in this ${scope==="tree"?"tree":"location / home"}.`:`No ${table==="circuits"?"circuits":"outlets / switches"} match your search.`;
      return;
    }
    const status=el(`${prefix}SearchStatus`);
    status.hidden=!query||!items.length;
    if(!status.hidden)status.textContent=visible?`Showing ${visible} of ${items.length} ${table==="circuits"?"circuits":"outlets / switches"}.`:`No ${table==="circuits"?"circuits":"outlets / switches"} match your search.`;
  }
  function renderSortHeaders() {
    for (const [name,id] of [["circuits","circuitTable"],["points","pointTable"]]) {
      for (const button of el(id).querySelectorAll("[data-sort-key]")) {
        const active=sorts[name].key === button.dataset.sortKey;
        button.dataset.direction=active ? (sorts[name].dir === 1 ? "asc" : "desc") : "";
        button.closest("th").setAttribute("aria-sort",active ? (sorts[name].dir === 1 ? "ascending" : "descending") : "none");
      }
    }
  }
  function changeSort(table,key) {
    if (!SORT_FIELDS[table]?.includes(key)) return;
    sorts[table].dir=sorts[table].key === key ? -sorts[table].dir : 1;
    sorts[table].key=key;
    if (table === "circuits") renderRows(); else renderPointRows();
    renderSortHeaders();applyRole();
    try { localStorage.setItem(SORT_KEY,JSON.stringify(sorts)); }
    catch { el("saveStatus").textContent="Storage unavailable · export a backup"; }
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
    return c?.gauge && amps > GAUGES[c.gauge]
      ? `${amps} A exceeds the ${GAUGES[c.gauge]} A reference for ${c.gauge} AWG copper.` : "";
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
    return home().role !== "viewer" && lastMove?.panel === state && lastMove.after === JSON.stringify(state);
  }
  function updateUndo(){
    const available=canUndo();
    el("undoMove").disabled=!available;
    for(const button of document.querySelectorAll(".undo-batch"))button.hidden=!available;
  }
  function undoMove() {
    if (!canUndo()) return;
    Object.assign(state,JSON.parse(lastMove.before));
    lastMove = null;
    renderAll();
    notify("Change undone.",true);
  }
  function reviewAssignment(warnings, apply) {
    const dialog = el("reviewDialog");
    el("reviewWarnings").innerHTML = warnings.map(w=>`<li>${escapeHTML(w)}</li>`).join("");
    dialog.returnValue = "";
    dialog.addEventListener("close",()=>{
      if (dialog.returnValue==="confirm") apply();
    },{once:true});
    dialog.showModal();
  }
  function assignCircuit(c, key, create=false) {
    if (!c || home().role === "viewer" || key === c.assignment) return;
    if (key && (!assignments().includes(key) || !isCompatible(c.voltage,key))) {
      notify(`Choose a ${c.voltage} V breaker for ${c.name || "this circuit"}.`);
      return;
    }
    if (create && state.circuits.length >= 84) { notify("This panel already has 84 circuits."); return; }
    const from = c.assignment, other = key && circuitAt(key);
    const changes = [[c,key]];
    if (other) changes.push([other,from]);
    const warnings = [];
    for (const [item,to] of changes) {
      const amps = state.ratings[to], previous = item.amps || item.previousAmps;
      const name = item.name || "Unnamed circuit";
      if (!checkFeeder(item,to,amps)) return;
      if (!to && other) warnings.push(`${name} will be unassigned. Its record and outlets will be kept.`);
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
    reviewAssignment(warnings,apply);
  }
  function swapBreakers(from, to) {
    if (home().role === "viewer" || from === to) return;
    // A two-space assembly may trade places with two one-space assemblies.
    // Refuse partial overlaps or an exchange that would split another breaker.
    const size = spansTwo(kind(from)) || spansTwo(kind(to)) ? 2 : 1;
    const positions = n => size === 2 ? [n,n+2] : [n];
    const all = [...positions(from),...positions(to)];
    if (new Set(all).size !== all.length || all.some(n=>!isPosition(n)) ||
        [from,to].some(n=>owner(n)!==n || (size===2 && spansTwo(kind(n+2))))) {
      notify("Choose two separate areas with enough room for the whole breaker.");
      return;
    }
    const before = JSON.stringify(state), types = {}, ratings = {}, moves = [];
    for (const [start,end] of [[from,to],[to,from]]) {
      for (const n of positions(start)) {
        if (owner(n)!==n) continue;
        const target = end+n-start, type = kind(n);
        if (type!=="single") types[target] = type;
        const targets = keysAt(target,type);
        keysAt(n).forEach((key,i)=>{
          if (state.ratings[key]) ratings[targets[i]] = state.ratings[key];
          const c = circuitAt(key);
          if (c) moves.push([c,targets[i]]);
        });
      }
    }
    for (const n of all) {
      for (const key of keysAt(n)) delete state.ratings[key];
      delete state.types[n];
    }
    Object.assign(state.types,types);
    Object.assign(state.ratings,ratings);
    for (const [c,key] of moves) markMoved(c,key);
    return finishMove(before,keysAt(to)[0],"Breakers moved with their ratings and circuits.");
  }
  function newCircuit(name="", key="") {
    return {id:state.nextCircuitId,name,assignment:"",voltage:key.includes("/")?240:120,amps:null,
      gauge:"",labelMode:"circuits",verification:emptyVerification(),protection:emptyProtection()};
  }
  function selectKey(key) {
    selected = owner(breakerNumber(key));
    selectedKey = key;
    for (const row of el("panelGrid").querySelectorAll("[data-key]")) {
      row.classList.toggle("selected",row.dataset.key===key);
    }
    renderInspector();
  }
  function gaugeOptions(c) {
    return '<option value="">Unknown</option>'+Object.keys(GAUGES).sort((a,b)=>parseInt(b)-parseInt(a))
      .map(g=>`<option value="${g}"${g===c?.gauge?" selected":""}>${g} AWG</option>`).join("");
  }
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
      <div class="slot-tools">
        <button class="grip" title="Hold to drag, or click to move" aria-label="Move from ${key}"><svg viewBox="0 0 16 24" aria-hidden="true"><path d="M5 6h.1M11 6h.1M5 12h.1M11 12h.1M5 18h.1M11 18h.1"/></svg></button>
        <button class="num" aria-label="Select breaker ${key}">${key}</button>
      </div>
      <span class="slot-icon"></span><div class="label-wrap">
        <input class="slot-name" aria-label="Circuit at ${key}" role="combobox" aria-expanded="false" aria-autocomplete="list" maxlength="100" autocomplete="off" placeholder="Add circuit">
        <span class="wrapped-name" aria-hidden="true"></span><small></small>
        <div class="matches" role="listbox" hidden></div>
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
    const name=c?c.name||"Unnamed circuit":"Open";
    row.className="breaker-row"+(halfSpace(key)?" half-space":"")+(c&&danger(c)?" warning":"");
    row.dataset.compareKey=key;
    row.setAttribute("aria-label",`Breaker ${key}, ${name}, ${state.ratings[key]?state.ratings[key]+" amps":"unknown amperage"}`);
    row.innerHTML=`<span class="num">${key}</span>
      <span class="compare-label">${escapeHTML(name)}</span>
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
    el("compareName").textContent=`${key} · ${c?c.name||"Unnamed circuit":"Open position"}`;
    el("compareInfo").textContent=[amps?amps+" A":"Amps unknown",key.includes("/")?"240 V":"120 V",
      c?.gauge&&c.gauge+" AWG",c&&pointsFor(c.id).length+" linked",c&&danger(c)&&"Check wire"].filter(Boolean).join(" · ");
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
  function renderPanel() {
    const grid = el("panelGrid"), readonly = home().role==="viewer";
    const layout = JSON.stringify([state.id,state.spaces,state.types]);
    selected = owner(Math.min(selected,state.spaces));
    if (!keysAt(selected).includes(selectedKey)) selectedKey = keysAt(selected)[0];
    // Retain inputs across commits so Tab, clicks and drags don't lose focus.
    if (grid.dataset.layout!==layout) {
      grid.dataset.layout = layout;
      buildGrid(grid,buildSlot);
    }
    for (const row of grid.querySelectorAll("[data-key]")) {
      const key = row.dataset.key, c = circuitAt(key), amps = state.ratings[key];
      const name = row.querySelector(".slot-name"), rating = row.querySelector(".slot-amps");
      const warning = wireAlert(c,amps);
      row.className = "breaker-row"+(key===selectedKey?" selected":"")+(warning?" warning":"")+(c?" assigned":"");
      row.classList.toggle("half-space",halfSpace(key));
      name.value = c?.name || "";
      row.querySelector(".slot-icon").innerHTML=glyph(c?symbolFor(c.name):"plus");
      row.querySelector(".wrapped-name").textContent = name.value;
      name.placeholder = c ? "Unnamed circuit" : readonly ? "Unassigned" : "Add circuit";
      name.title = c?.name || "Type to create or assign a circuit";
      rating.value = amps ?? "";
      syncHandle(rating);
      rating.title = `Breaker ${key} · ${amps ? amps+" A" : "Amperage unknown"}${readonly?"":" · Edit amperage"}`;
      name.readOnly = rating.readOnly = readonly;
      row.querySelector(".grip").disabled = readonly;
      const meta = row.querySelector("small");
      const points = c?.labelMode==="points" ? pointsFor(c.id).map(p=>p.name||"Unnamed point").join(", ") || "No points linked" : c ? pointsFor(c.id).length+" linked" : "";
      meta.textContent = [warning?"⚠ Check wire":"",c?.gauge?c.gauge+" AWG":"",key.includes("/")?"240 V":"",points].filter(Boolean).join(" · ");
      meta.title = warning || meta.textContent;
    }
    el("panelCaption").textContent = state.name.trim() || "Untitled panel";
    el("panelCapacity").textContent = `${state.spaces} spaces`;
    el("tabCircuitCount").textContent = state.circuits.length;
    el("tabPointCount").textContent = state.points.length;
    updateUndo();
    const keys = assignments(), mapped = keys.filter(key=>circuitAt(key)).length;
    el("nextOpen").disabled=mapped===keys.length;
    el("outletTotal").textContent=state.points.length+" outlets & switches";
    const rooms=groupRooms(state.points).filter(g=>g.name).length;
    el("roomTotal").textContent=rooms+" room"+(rooms===1?"":"s")+" · "+state.points.filter(p=>!p.circuitId).length+" unassigned";
    el("reviewCount").textContent=reviewItems(state).length+" to review";
    el("mappedCount").textContent = `${mapped} of ${keys.length} mapped`;
    el("openCount").textContent = `${keys.length-mapped} open`;
    el("mappingBar").innerHTML = keys.map(key=>`<i class="${circuitAt(key)?"filled":""}"></i>`).join("");
    el("wireAlerts").innerHTML = state.circuits.filter(danger).map(c=>
      `<button data-alert="${escapeHTML(c.assignment)}">⚠ ${escapeHTML(c.assignment)} · ${escapeHTML(c.name || "Unnamed circuit")} — ${wireAlert(c,c.amps)}</button>`).join("");
    renderInspector();
  }
  function renderInspector() {
    const key = selectedKey, c = circuitAt(key), keys = assignments(), idx = keys.indexOf(key);
    const readonly = home().role==="viewer";
    el("selectionTitle").textContent = `Breaker ${key}`;
    el("selectionHint").textContent = key.includes("/") ? "240 V · Legs A + B" : `120 V · Leg ${leg(breakerNumber(key))}`;
    el("previousSlot").disabled = idx<=0;
    el("nextSlot").disabled = idx===keys.length-1;
    el("breakerType").value = kind(selected);
    el("selectedAmps").value = state.ratings[key] ?? "";
    el("selectedAmps").disabled = readonly;
    el("selectedGauge").innerHTML = gaugeOptions(c);
    el("selectedGauge").disabled = !c || readonly;
    el("unassignBtn").disabled = !c;
    el("assignOutlets").hidden=readonly;
    const points=c?pointsFor(c.id):[];
    const summary=c?[c.gauge && c.gauge+" AWG",points.length+" linked"].filter(Boolean).join(" · "):"";
    el("selectionInfo").innerHTML=c?
      `<button class="circuit-link" data-detail-circuit="${c.id}"><strong>${escapeHTML(c.name||"Unnamed circuit")}</strong><span>${escapeHTML(summary)} · Details →</span></button>`:
      readonly?"Unassigned":'<button id="focusName">+ Assign a circuit</button>';
    el("connected").innerHTML=c?`<h3>Connected <span class="count">${points.length}</span></h3>
      ${groupRooms(points).map(g=>`<h4>${escapeHTML(g.name||"No room")}</h4>${g.items.map(p=>`<button data-point="${p.id}">${icon(symbolFor(p.name))}<span>${escapeHTML(p.name||"Unnamed outlet")}</span><small>#${p.id}</small></button>`).join("")}`).join("")||"<p>No outlets or switches linked yet.</p>"}`:"";
    const linked = c ? feederChildren(state.id,c.id) : [];
    el("linkedPanels").innerHTML = linked.map(p=>`<button class="detail-link" data-open-panel="${p.id}">Feeds ${escapeHTML(p.name || "Untitled subpanel")} →</button>`).join("");
  }
  function renderNavigation() {
    const current=home(),select=el("homeSelect");
    select.innerHTML=workbook.homes.map(h=>`<option value="${h.id}"${h.id===current.id?" selected":""}>${escapeHTML(h.name||"Untitled home")}</option>`).join("");
    el("removeHomeBtn").textContent=current.role==="owner"?"Delete home":"Leave home";

    el("mobileContextHome").textContent=current.name||"Untitled home";
    el("homeLabel").textContent=current.name||"Untitled home";
    el("quickPanels").innerHTML=current.panels.map(p=>`<button data-panel="${p.id}" class="${p===state?"active":""}">${icon("panel")}<span>${escapeHTML(p.name||"Untitled panel")}</span></button>`).join("");
    const nav=el("panelNav");nav.innerHTML="";
    function appendPanel(p,container){
      const tree=document.createElement("div");tree.className="panel-tree";
      const button=document.createElement("button");button.type="button";button.className=`panel-nav-item${p.id===state.id?" active":""}`;
      button.dataset.openPanel=String(p.id);
      const source=p.kind==="sub"?current.panels.find(x=>x.id===p.parentPanelId):null;
      const feeder=source?.circuits.find(c=>c.id===p.parentCircuitId);
      let feedValid=false;
      if(p.kind==="sub")try{validateFeeder(p.parentPanelId,p.parentCircuitId,p.id,p);feedValid=true;}catch{}
      button.innerHTML=`<span>${p.kind==="sub"?"↳ ":"▣ "}${escapeHTML(p.name||"Untitled panel")}</span><small>${p.kind==="main"?"Main panel":`Subpanel · ${feedValid?`fed by ${escapeHTML(feeder.assignment)}`:"feeder required"}`}</small>`;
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
  const rowKey = id => `${state.id}:${id}`;
  function editCell(label,open) {
    return `<td class="edit-cell"><button class="row-edit-btn" type="button" data-edit-row aria-expanded="${open}" aria-label="${open?"Done editing":"Edit"} ${escapeHTML(label)}" title="${open?"Done":"Edit"}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg><span>Done</span></button></td>`;
  }
  function circuitSummary(c) {
    const warn=danger(c);
    const chips=[c.assignment?`<span class="chip breaker">Brk ${escapeHTML(c.assignment)}</span>`:`<span class="chip unassigned">Unassigned</span>`,`<span class="chip">${c.voltage} V</span>`,
      c.amps?`<span class="chip">${c.amps} A</span>`:"",c.gauge?`<span class="chip${warn?" warning":""}" title="${warn?"Undersized wire":""}">${escapeHTML(c.gauge)} AWG${warn?" ⚠":""}</span>`:"",verificationBadge(c)];
    return `<strong class="compact-name${c.name?"":" untitled"}">${escapeHTML(c.name||"Unnamed circuit")}</strong><div class="chips">${chips.join("")}</div>`;
  }
  function pointSummary(p) {
    const c=p.circuitId===null?null:circuitFor(p.circuitId);
    const chips=[`<span class="chip number">#${p.id}</span>`,p.room?`<span class="chip">${escapeHTML(p.room)}</span>`:"",c?`<span class="chip breaker">${c.assignment?`Brk ${escapeHTML(c.assignment)}`:"Unassigned"} · ${escapeHTML(c.name||"Unnamed circuit")}</span>`:`<span class="chip unassigned">No circuit</span>`,verificationBadge(p)];
    return `<strong class="compact-name${p.name?"":" untitled"}">${escapeHTML(p.name||"Unnamed point")}</strong><div class="chips">${chips.join("")}</div>${p.location?`<p class="compact-location">${escapeHTML(p.location)}</p>`:""}`;
  }
  function toggleRowEditing(table,row) {
    const key=rowKey(Number(table==="circuits"?row.dataset.circuitId:row.dataset.pointId));
    editingRows[table]=editingRows[table]===key?null:key;
    if(table==="circuits")renderRows();else renderPointRows();
    applyRole();
    el(table==="circuits"?"circuitRows":"pointRows").querySelector("tr.editing")?.scrollIntoView({block:"nearest"});
  }
  // Long outlet locations are cut to one line until the card is tapped.
  function toggleLocation(row) {
    const key=rowKey(Number(row.dataset.pointId)),text=row.querySelector(".compact-location");
    if(!text || (!openLocations.has(key) && text.scrollWidth<=text.clientWidth))return;
    if(!openLocations.delete(key))openLocations.add(key);
    row.classList.toggle("location-open",openLocations.has(key));
  }
  function renderRows() {
    const body = el("circuitRows"); body.innerHTML = "";
    const keys = assignments();
    for (const c of sortedRows("circuits")) {
      const tr = document.createElement("tr"); tr.dataset.circuitId = c.id; tr.className = danger(c) ? "row-warning" : "";
      const editing = editingRows.circuits===rowKey(c.id); tr.classList.toggle("editing",editing);
      const options = [`<option value="">Unassigned</option>`,...keys.filter(k => isCompatible(c.voltage,k)).map(k => `<option value="${escapeHTML(k)}"${k === c.assignment ? " selected" : ""}>${escapeHTML(k)}${state.ratings[k]?" · "+state.ratings[k]+" A":""}${circuitAt(k) && c.assignment!==k?" ⇄ "+escapeHTML(circuitAt(k).name || "Unnamed"):""}</option>`)].join("");
      tr.innerHTML = `<td class="assignment-cell"><select data-field="assignment" aria-label="Breaker for ${escapeHTML(c.name || "circuit")}" title="${c.voltage} V positions only">${options}</select></td><td class="name-cell"><input data-field="name" aria-label="Friendly name for breaker ${escapeHTML(c.assignment || "unassigned")}" maxlength="100" placeholder="Kitchen lights" value="${escapeHTML(c.name)}"><div class="record-meta">${verificationBadge(c)}<button class="detail-link" type="button" data-detail-circuit="${c.id}" aria-label="Details for ${escapeHTML(c.name||"unnamed circuit")}">Details →</button></div></td><td class="voltage-cell"><select data-field="voltage" aria-label="Voltage for ${escapeHTML(c.name || "circuit")}"><option value="120"${c.voltage === 120 ? " selected" : ""}>120 V</option><option value="240"${c.voltage === 240 ? " selected" : ""}>240 V</option></select></td><td class="amps-cell">${c.assignment?`<button class="detail-link" data-go="${escapeHTML(c.assignment)}" title="Edit on breaker">${c.amps?c.amps+" A":"Set amps"}</button>`:"—"}</td><td class="gauge-cell"><select data-field="gauge" aria-label="Wire gauge for ${escapeHTML(c.name || "circuit")}">${gaugeOptions(c)}</select><div class="wire-warning">${danger(c) ? "Undersized wire" : ""}</div></td><td class="label-cell"><select data-field="labelMode" aria-label="Breaker label for ${escapeHTML(c.name || "circuit")}"><option value="circuits"${c.labelMode === "circuits" ? " selected" : ""}>Circuit name</option><option value="points"${c.labelMode === "points" ? " selected" : ""}>Outlet / switch names</option></select></td><td><button class="delete-btn" type="button" data-delete="${c.id}" aria-label="Delete circuit at ${escapeHTML(c.assignment || "unassigned")}" title="Delete circuit">×</button></td>${editCell(c.name||"circuit",editing)}<td class="compact-cell">${circuitSummary(c)}</td>`;
      body.append(tr);
    }
    el("emptyCircuits").hidden = state.circuits.length > 0;
    el("circuitCount").textContent = String(state.circuits.length);
    applyTableSearch("circuits");
    renderCircuitCards();
  }
  function renderPointRows() {
    const body=el("pointRows"); body.innerHTML="";
    for (const p of sortedRows("points")) {
      const tr=document.createElement("tr"); tr.dataset.pointId=String(p.id);
      const editing=editingRows.points===rowKey(p.id); tr.classList.toggle("editing",editing); tr.classList.toggle("location-open",openLocations.has(rowKey(p.id)));
      const options=[`<option value="">Unassigned</option>`,...state.circuits.slice().sort((a,b)=>breakerOrder(a.assignment,b.assignment)).map(c=>`<option value="${c.id}"${p.circuitId === c.id ? " selected" : ""}>${escapeHTML(c.assignment || "Unassigned")} · ${escapeHTML(c.name || "Unnamed circuit")}</option>`)].join("");
      tr.innerHTML=`<td class="point-circuit-cell"><select data-point-field="circuitId" aria-label="Circuit for point ${p.id}">${options}</select></td><td class="name-cell"><input data-point-field="name" aria-label="Point name ${p.id}" maxlength="160" placeholder="Guest room outlet" value="${escapeHTML(p.name)}"><div class="record-meta">${verificationBadge(p)}${p.circuitId!==null?`<button class="detail-link" type="button" data-detail-circuit="${p.circuitId}">View circuit →</button>`:""}</div></td><td class="point-location-cell"><input data-point-field="room" maxlength="80" list="roomNames" placeholder="Room" aria-label="Room for point ${p.id}" value="${escapeHTML(p.room)}"><textarea data-point-field="location" aria-label="Location for point ${p.id}" maxlength="500" placeholder="Wall or room details">${escapeHTML(p.location)}</textarea></td><td class="serial-cell"><span>${p.id}</span></td><td><button class="delete-btn" type="button" data-delete-point="${p.id}" aria-label="Delete point ${p.id}" title="Delete point">×</button></td>${editCell(p.name||`point ${p.id}`,editing)}<td class="compact-cell">${pointSummary(p)}</td>`;
      body.append(tr);
    }
    el("emptyPoints").hidden=state.points.length>0;
    el("pointCount").textContent=String(state.points.length);
    applyTableSearch("points");
    renderBoard();roomOptions();
  }
  function renderAll() {
    el("panelName").value = state.name; el("spaceCount").value = String(state.spaces);
    el("convertPanelBtn").textContent=state.kind==="main"?"Make subpanel":"Make main panel";
    renderNavigation();renderPanel(); renderTotals(); renderRows(); renderPointRows(); renderSortHeaders(); applyRole(); save();
  }
  function applyRole() {
    const role=home().role,readonly=role==="viewer";
    document.body.dataset.role=role;
    el("shareHomeBtn").hidden=role!=="owner" || currentUser?.isLocal;
    el("importBtn").disabled=readonly;
    for(const id of ["renameHomeBtn","addMainBtn","addSubBtn","convertPanelBtn","deletePanelBtn","addCircuitBtn","addPointBtn","panelName","spaceCount","breakerType","parentPanelSelect","feederCircuitSelect"])
      el(id).disabled=readonly;
    for(const field of document.querySelectorAll("#circuitRows input,#circuitRows select,#circuitRows button:not([data-detail-circuit],[data-edit-row]),#pointRows input,#pointRows select,#pointRows textarea,#pointRows button:not([data-detail-circuit],[data-edit-row])"))field.disabled=readonly;
  }
  function convert(n,type) {
    const current = kind(n); if (current === type) return;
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
    if (type === "single") delete state.types[n]; else state.types[n] = type;
    renderAll(); notify(`Position ${n} is now ${type.replace("double","double-pole")}.`,true);
  }
  function setSpaces(spaces) {
    if (spaces < state.spaces) {
      const beyond = state.circuits.some(c => c.assignment && (Number.parseInt(c.assignment,10) > spaces || (c.assignment.includes("/") && Number(c.assignment.split("/")[1]) > spaces)));
      if (beyond || Object.keys(state.ratings).some(key=>breakerNumber(key)>spaces)) { el("spaceCount").value = String(state.spaces); notify("Move circuits and ratings outside the new panel size before removing those spaces."); return; }
      for (let n=1;n<=spaces;n++) if (spansTwo(kind(n)) && n+2>spaces) { el("spaceCount").value=String(state.spaces); notify(`Convert the two-space breaker at ${n} before shrinking the panel.`); return; }
      for (const key of Object.keys(state.types)) if (Number(key)>spaces) delete state.types[key];
    }
    state.spaces=spaces; selected=Math.min(selected,spaces); renderAll();
  }
  function addCircuit() {
    showCircuitCards(false);
    el("circuitSearch").value="";
    if (state.circuits.length>=84) {notify("This panel already has 84 circuits.");return;}
    const id=state.nextCircuitId; editingRows.circuits=rowKey(id);
    state.circuits.push(newCircuit());
    state.nextCircuitId++;
    renderAll(); el("circuitRows").querySelector(`[data-circuit-id="${id}"] [data-field="name"]`)?.focus();
  }
  const symbols = {
    outlet:"M5 2h14v20H5z M9 8v3m6-3v3m-5 5q2-3 4 0",
    light:"M9 17h6m-5 4h4M9 14C1 5 11 0 16 5q4 4-1 9",
    kitchen:"M4 3v6q0 3 3 3t3-3V3M7 3v18m12 0V3q-5 2-5 10h5",
    laundry:"M4 2h16v20H4z M4 7h16 M8 4.5h.1 M16 14a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
    garage:"M3 21V8l9-5 9 5v13M7 21V11h10v10M7 15h10M7 19h10",
    bed:"M3 5v15m18 0v-8q0-3-4-3h-6v7M3 16h18M8 10a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0",
    plus:"M5 12h14M12 5v14",check:"M4 12l5 5L20 6",
    panel:"M5 3h14v18H5zM12 3v18M5 9h14M5 15h14",
    bolt:"M14 2 4 14h7l-1 8 10-12h-7z",
    room:"M4 21h16M6 21V3h12v18M14 12h.1"
  };
  const icon = kind => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${symbols[kind]}"/></svg>`;
  function symbolFor(name) {
    if (/light|lamp|switch/i.test(name)) return "light";
    if (/kitchen|range|oven|fridge|counter/i.test(name)) return "kitchen";
    if (/dryer|washer|laundry/i.test(name)) return "laundry";
    if (/garage|shop/i.test(name)) return "garage";
    if (/bedroom/i.test(name)) return "bed";
    return "outlet";
  }
  function glyph(kind) {return `<span class="glyph ${kind}">${icon(kind)}</span>`;}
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
    p.circuitId=next;
  }
  function makePoints(names,room,location,circuitId,offset=0) {
    return names.map((name,i)=>({id:state.nextPointId+offset+i,name,location,...(room?{room}:{}),circuitId,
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
    renderPicker();
    el("picker").showModal();
    el("pickGroups").scrollTop=0;
  }
  function matchingPoints(items,query,filter){
    const q=normalizeSearch(query);
    return items.filter(p=>{
      if(filter==="selected"&&!draft.chosen.has(p.id) || filter==="free"&&p.circuitId!==null ||
         filter==="missing"&&p.room || filter==="recheck"&&verificationOf(p).status!=="needs-recheck")return false;
      return !q||normalizeSearch([p.room,p.name,p.location,"#"+p.id,circuitLabel(circuitFor(p.circuitId))].join(" ")).includes(q);
    });
  }
  function pointTile(p,picking){
    const c=circuitFor(p.circuitId), selected=picking&&draft.chosen.has(p.id);
    const fresh=picking&&p.id>=state.nextPointId;
    const label=fresh?"New outlet":circuitLabel(c);
    return `<button class="point-tile" data-point="${p.id}" ${picking?'aria-pressed="'+selected+'"':""}>
      ${glyph(symbolFor(p.name))}<span><strong>${escapeHTML(p.name||"Unnamed outlet")}</strong>
      <small>${fresh?"":"#"+p.id}${p.location?" · "+escapeHTML(p.location):""}</small>
      <span class="source ${c?"linked":""}">${escapeHTML(label)}</span></span>
      ${picking?`<i>${icon("check")}</i>`:""}</button>`;
  }
  function renderGroups(root,items,picking=false){
    const groups=groupRooms(items);
    root.innerHTML=groups.map(({name,items})=>{
      const all=picking&&items.every(p=>draft.chosen.has(p.id));
      const action=picking?`<button data-toggle-room>${all?"Deselect":"Select"} all</button>`:
        home().role==="viewer"?"":`<button data-add-room="${escapeHTML(name)}">+ Add</button>`;
      return `<section class="room-group"><h3>${icon("room")}<span>${escapeHTML(name||"No room")}</span><b>${items.length}</b>${action}</h3>
      <div class="tiles">${items.map(p=>pointTile(p,picking)).join("")}</div></section>`;
    }).join("")||`<div class="empty">${state.points.length||draft?.added.length?"No matching outlets. Try another search or filter.":"No outlets yet. Add a room’s outlets and switches together, one name per line."}</div>`;
  }
  function renderBoard(){
    renderGroups(el("roomGroups"),matchingPoints(state.points,el("roomSearch").value,el("roomFilter").value));
    el("organizeBtn").disabled=!state.points.length;
  }
  function renderPicker(){
    const {added}=draft;
    const root=el("pickGroups"), scroll=root.scrollTop, focus=document.activeElement;
    const id=focus?.dataset?.point;
    renderGroups(root,matchingPoints([...state.points,...added],el("pickSearch").value,el("pickFilter").value),true);
    root.scrollTop=scroll;
    if(id)root.querySelector(`[data-point="${id}"]`)?.focus({preventScroll:true});
    updatePickSummary();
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
      for(const p of state.points)if(chosen.has(p.id))p.room=name;
      return;
    }
    if(!c){
      if(!name)throw Error("Name the new circuit first.");
      if(state.circuits.some(item=>normalizedName(item.name)===normalizedName(name)))throw Error("That circuit exists. Assign it on the map first, or use a different name.");
      if(state.circuits.length>=84)throw Error("This panel already has 84 circuits.");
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
    }
  }
  function reviewLinks(){
    const moved=movingPoints(draft);
    if(draft.organize||!moved.length){commitPicker();return;}
    el("confirmLinksContext").textContent=`These ${moved.length} outlet or switch records will move to breaker ${draft.key}. Previously confirmed mappings will need rechecking.`;
    el("linkChanges").innerHTML=moved.map(p=>`<li><strong>#${p.id} · ${escapeHTML(p.name||"Unnamed outlet")}</strong>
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
  let pointEditing=null;
  function editPoint(p=null,room=""){
    const readonly=home().role==="viewer";
    if(readonly&&!p)return;
    pointEditing=p;
    roomOptions(draft?.added);
    el("pointTitle").textContent=p?`Outlet or switch #${p.id}`:"Add outlets & switches";
    el("savePoint").textContent=p?"Save changes":draft?"Add to selection":"Add outlets";
    el("nameLabel").textContent=p?"Name":"Outlet or switch names · one per line";
    el("pointNames").value=p?.name||"";
    el("pointNames").rows=p?1:4;
    el("editRoom").value=p?.room||room;
    el("pointNotes").value=p?.location||"";
    el("pointError").textContent="";
    el("editLink").hidden=!!draft;
    const key=circuitFor(p?.circuitId)?.assignment;
    el("locatePoint").hidden=!key;
    el("locatePoint").textContent=key?"Show breaker "+key+" on map →":"";
    el("locatePoint").onclick=()=>{
      el("pointEditor").close();
      setMobileView("layout");jumpTo(key);
    };
    el("editCircuit").innerHTML='<option value="">Unassigned</option>'+state.circuits.map(c=>`<option value="${c.id}">${escapeHTML(circuitLabel(c))}</option>`).join("");
    el("editCircuit").value=p?.circuitId||"";
    for(const field of el("pointForm").querySelectorAll("input,textarea,select"))field.disabled=readonly;
    el("savePoint").hidden=readonly;
    el("pointForm").oninput=()=>el("locatePoint").hidden=true;
    el("pointEditor").showModal();
    if(!readonly)el(room||p?"pointNames":"editRoom").focus();
  }
  function savePoint(event){
    event.preventDefault();
    if(home().role==="viewer")return;
    const room=el("editRoom").value.trim(),location=el("pointNotes").value.trim(),p=pointEditing;
    const names=el("pointNames").value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const next=Number(el("editCircuit").value)||null;
    const error=message=>el("pointError").textContent=message;
    if(!names.length||names.some(s=>s.length>160)||p&&names.length!==1)return error("Enter one name per line, up to 160 characters each.");
    if(!p&&state.points.length+(draft?.added.length||0)+names.length>1000)return error("A panel can have up to 1,000 outlets and switches.");
    if(draft){
      const added=makePoints(names,room,location,null,draft.added.length);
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
      linkPoint(p,next);
      p.name=names[0];p.location=location;
      if(room)p.room=room;else delete p.room;
    }else{
      state.points.push(...makePoints(names,room,location,next));
      state.nextPointId+=names.length;
      el("roomSearch").value=el("pointSearch").value="";
      el("roomFilter").value="all";
    }
    el("pointEditor").close();
    finishMove(before,selectedKey,p?"Outlet updated.":"Outlets added.");
  }

  function reviewItems(panel){
    const items=[];
    for(const c of panel.circuits){
      const issues=[!c.assignment?"No breaker":!c.amps?"Missing amps":danger(c)?"Check wire":"",
        !c.gauge&&"Missing wire gauge",verificationOf(c).status==="needs-recheck"&&"Recheck mapping"];
      if(issues.some(Boolean))items.push({c,hint:issues.filter(Boolean).join(" · ")});
    }
    for(const p of panel.points){
      const c=panel.circuits.find(c=>c.id===p.circuitId);
      if(!c||verificationOf(p).status==="needs-recheck")items.push({p,c,hint:c?"Recheck mapping":"No circuit"});
    }
    return items;
  }
  let reviewing=false;
  function renderFinder(){
    const q=normalizeSearch(el("findText").value),matches=[];
    for(const panel of reviewing?[state]:home().panels){
      const items=reviewing?reviewItems(panel):[...panel.circuits.map(c=>({c})),
        ...panel.points.map(p=>({p,c:panel.circuits.find(c=>c.id===p.circuitId)}))];
      for(const {p,c,hint} of items){
        const name=p?p.name||"Outlet #"+p.id:c.name||"Unnamed circuit";
        const info=[panel.name,p?.room,p?.location,p&&c?.name,c?.assignment?"Breaker "+c.assignment:c?"No breaker":"No circuit",hint].filter(Boolean).join(" · ");
        if(q&&!normalizeSearch(name+" "+info+" #"+(c?.assignment||"")+" "+(p?"#"+p.id:"")).includes(q))continue;
        matches.push(`<button data-panel="${panel.id}" data-cid="${c?.id||""}" data-pid="${p?.id||""}">
          ${glyph(p?"outlet":"bolt")}<span><strong>${escapeHTML(name)}</strong><small>${escapeHTML(info)}</small></span>→</button>`);
      }
    }
    if(!reviewing){
      for(const key of assignments())if(!circuitAt(key)&&(!q||normalizeSearch("Breaker #"+key).includes(q)))
        matches.push(`<button data-go="${key}">${glyph("panel")}<span>Breaker ${key}<small>Open · ${escapeHTML(state.name)}</small></span>→</button>`);
    }
    el("findResults").innerHTML=matches.join("")||`<div class="empty">${reviewing&&!q?"No outstanding items.":"No results found."}</div>`;
    el("findResults").scrollTop=0;
  }
  function openFinder(review=false){
    reviewing=review;
    el("findTitle").textContent=review?"Review this panel":"Find in home";
    el("findText").value="";
    renderFinder();
    el("finder").showModal();
    el("findText").focus();
  }
  function showRooms(rooms=true){
    document.querySelector(".points-section").classList.toggle("rooms-view",rooms);
    el("roomView").setAttribute("aria-pressed",rooms);
    el("listView").setAttribute("aria-pressed",!rooms);
    if(rooms)renderBoard();
    else roomOptions();
  }
  function showCircuitCards(cards=true){
    el("circuitDirectory").classList.toggle("summary-view",cards);
    el("summaryView").setAttribute("aria-pressed",cards);
    el("circuitListView").setAttribute("aria-pressed",!cards);
    if(cards)renderCircuitCards();
  }
  function editCircuitRow(c){
    el("circuitSearch").value="";
    editingRows.circuits=rowKey(c.id);
    setMobileView("circuits");showCircuitCards(false);renderRows();applyRole();
    const field=el("circuitRows").querySelector(`[data-circuit-id="${c.id}"] select`);
    field.scrollIntoView({block:"center"});
    field.focus();
  }
  function renderCircuitCards(){
    const q=normalizeSearch(el("circuitQuery").value),filter=el("circuitFilter").value;
    const cards=[];
    for(const c of sortedRows("circuits")){
      const points=pointsFor(c.id);
      if(filter==="empty"&&points.length || filter==="free"&&c.assignment ||
         filter==="recheck"&&verificationOf(c).status!=="needs-recheck")continue;
      const rooms=groupRooms(points).map(g=>g.name||"No room").join(", ");
      if(q&&!normalizeSearch([circuitLabel(c),rooms,...points.map(p=>p.name+" "+p.location)].join(" ")).includes(q))continue;
      const info=[c.voltage+" V",c.amps?c.amps+" A":"",c.gauge?c.gauge+" AWG":""].filter(Boolean).join(" · ");
      cards.push(`<article class="circuit-card">
        <button data-detail-circuit="${c.id}">${glyph(symbolFor(c.name))}
          <span><strong>${escapeHTML(c.name||"Unnamed circuit")}</strong><small>${escapeHTML(info)}${danger(c)?" · Check wire":""}</small></span>
        </button>
        <button class="map-link" data-map-id="${c.id}">${c.assignment?"#"+escapeHTML(c.assignment):"No breaker"}</button>
        <button class="outlet-link" title="${c.assignment?"Assign outlets":"Choose a breaker first"}" data-connect-id="${c.id}">${icon("outlet")}<span>${points.length?points.length+" linked":c.assignment&&home().role!=="viewer"?"+ Assign outlets":"No outlets"}<small>${escapeHTML(rooms)}</small></span></button>
        ${verificationBadge(c)}
        <button class="button" data-edit-id="${c.id}">Edit</button>
      </article>`);
    }
    el("circuitCards").innerHTML=cards.join("")||`<div class="empty">${state.circuits.length?"No circuits match.":"Name a breaker on the map or add your first circuit here."}</div>`;
  }
  function wireWorkspace(){
    for(const b of document.querySelectorAll(".undo-batch"))b.onclick=undoMove;
    el("summaryView").onclick=()=>showCircuitCards();
    el("circuitListView").onclick=()=>showCircuitCards(false);
    el("circuitQuery").oninput=el("circuitFilter").onchange=renderCircuitCards;
    el("circuitCards").onclick=e=>{
      const button=e.target.closest("button");
      if(!button)return;
      const {editId,mapId,connectId}=button.dataset;
      const c=circuitFor(Number(editId||mapId||connectId));
      if(!c)return;
      if(editId||!c.assignment){editCircuitRow(c);return;}
      if(connectId&&home().role!=="viewer"){selectKey(c.assignment);openPicker();}
      else {setMobileView("layout");jumpTo(c.assignment);}
    };
    for(const node of document.querySelectorAll("[data-icon]"))node.innerHTML=icon(node.dataset.icon);
    el("quickPanels").onclick=e=>{
      const button=e.target.closest("button");
      if(button){choosePanel(Number(button.dataset.panel));setMobileView("layout");}
    };
    el("nextOpen").onclick=()=>{
      const keys=assignments(),start=keys.indexOf(selectedKey)+1;
      const key=[...keys.slice(start),...keys.slice(0,start)].find(k=>!circuitAt(k));
      if(key){jumpTo(key);rowFor(key).querySelector(".slot-name").focus();}
    };
    el("outletStat").onclick=()=>{setMobileView("points");showRooms();};
    el("reviewStat").onclick=()=>openFinder(true);
    el("findBtn").onclick=()=>openFinder();
    document.addEventListener("keydown",e=>{
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"&&!document.querySelector("dialog[open]")&&!document.body.classList.contains("locked")){
        e.preventDefault();openFinder();
      }
    });
    el("findText").oninput=renderFinder;
    el("finder").onkeydown=e=>{
      const list=[el("findText"),...el("findResults").querySelectorAll("button")];
      const index=list.indexOf(document.activeElement);
      if(e.key==="Enter"&&index===0){e.preventDefault();list[1]?.click();}
      else if(["ArrowUp","ArrowDown"].includes(e.key)){
        e.preventDefault();list[Math.max(0,Math.min(list.length-1,index+(e.key==="ArrowUp"?-1:1)))].focus();
      }
    };
    el("findResults").onclick=e=>{
      const btn=e.target.closest("button");
      if(!btn)return;
      el("finder").close();
      if(btn.dataset.go)return;
      if(state.id!==Number(btn.dataset.panel))choosePanel(Number(btn.dataset.panel));
      const c=circuitFor(Number(btn.dataset.cid)),p=state.points.find(p=>p.id===Number(btn.dataset.pid));
      if(c?.assignment){
        setMobileView("layout");jumpTo(c.assignment);
        if(reviewing&&verificationOf(p||c).status==="needs-recheck")openCircuitDetail(c.id);
      }else if(p)editPoint(p);
      else if(c)editCircuitRow(c);
    };
    el("roomView").onclick=()=>showRooms();
    el("listView").onclick=()=>showRooms(false);
    el("roomSearch").oninput=el("roomFilter").onchange=renderBoard;
    el("roomGroups").onclick=e=>{
      const tile=e.target.closest("[data-point]");
      if(tile)editPoint(state.points.find(p=>p.id===Number(tile.dataset.point)));
      if(e.target.hasAttribute("data-add-room"))editPoint(null,e.target.dataset.addRoom);
    };
    el("pointForm").onsubmit=savePoint;
    el("toggleEditor").onclick=e=>{
      const open=e.target.getAttribute("aria-expanded")!=="true";
      e.target.setAttribute("aria-expanded",open);
      e.target.textContent=open?"Hide settings ▾":"Breaker settings ▴";
    };
    el("assignOutlets").onclick=()=>openPicker();
    el("organizeBtn").onclick=()=>openPicker(true);
    el("picker").onclose=()=>{if(!el("picker").open)draft=null;};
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
    el("connected").onclick=e=>{
      const b=e.target.closest("[data-point]");
      if(b)editPoint(state.points.find(p=>p.id===Number(b.dataset.point)));
    };
  }

  function updateWarning(row,c) {
    row.classList.toggle("row-warning",danger(c)); row.querySelector(".wire-warning").textContent = danger(c) ? "Undersized wire" : "";
  }
  function updateCircuit(target,commit) {
    const row=target.closest("tr"); if (!row) return;
    const c=circuitFor(Number(row.dataset.circuitId)),field=target.dataset.field;
    if (!c || !field) return;
    const previousAssignment=c.assignment,previousVoltage=c.voltage;
    const children=feederChildren(state.id,c.id);
    if (field==="assignment") {
      if (!assignCircuit(c,target.value)) renderRows();
      return;
    } else if (field==="voltage") {
      if(children.length && Number(target.value)!==240){notify("A circuit feeding a subpanel must stay 240 V. Reassign the subpanel first.");renderRows();return;}
      c.voltage=Number(target.value);
      if (!isCompatible(c.voltage,c.assignment)) { c.assignment=""; notify(`Circuit unassigned: ${c.voltage} V requires a ${c.voltage === 240 ? "double-pole or quad center" : "single-pole, tandem, or quad outer"} position.`); }
    } else if (["name","gauge","labelMode"].includes(field)) c[field]=target.value;
    else return;
    if (!c.assignment && previousAssignment && c.amps) c.previousAmps=c.amps;
    normalizeRatings(state);
    if(c.assignment!==previousAssignment || c.voltage!==previousVoltage){invalidateMapping(c);for(const p of pointsFor(c.id))invalidateMapping(p);}
    if(!c.assignment) for(const child of feederChildren(state.id,c.id)) child.parentCircuitId=null;
    if (field==="gauge" && danger(c)) notify(wireAlert(c,c.amps));
    save(); updateWarning(row,c); renderPanel(); renderTotals();
    if(field==="name" || field==="voltage") renderNavigation();
    if (field==="name" || field==="voltage") renderPointRows();
    if (commit && (field==="voltage" || sorts.circuits.key===field)) renderRows();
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
      if(target.value.trim())p.room=target.value.trim();else delete p.room;
      roomOptions();
    }else p[field]=target.value;
    save(); renderPanel();
    if (commit && (field==="circuitId" || sorts.points.key===field)) renderPointRows();
    if(commit)applyTableSearch("points");
  }
  function printedLabel(key) {
    const c=circuitAt(key), amps=state.ratings[key];
    const name=printCircuit(c);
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
    const points=pointsFor(c.id);
    return c.labelMode === "points" ? (points.length ? points.map(p=>escapeHTML(p.name || "Unnamed point")).join(" · ") : "No points linked") : escapeHTML(c.name || "Unnamed circuit");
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
    const labels=table==="circuits"?{assignment:"Breaker",name:"Friendly name",voltage:"Voltage",amps:"Amps",gauge:"Wire",labelMode:"Breaker label"}:{circuitId:"Circuit",name:"Friendly name",location:"Location / description",id:"No."};
    return `<span class="print-sort-note">Sorted by ${labels[sorts[table].key]} ${sorts[table].dir===1?"▲":"▼"}</span>`;
  }
  function printPanel(panel) {
    const previous=state;state=panel;
    try {
      let grid="";
      for(let r=0;r<state.spaces/2;r++) { grid+="<tr>"; for(let col=0;col<2;col++){const n=r*2+col+1;if(owner(n)===n) grid+=printSlot(n);} grid+="</tr>"; }
      const records=sortedRows("circuits").map(c=>`<tr><td>${escapeHTML(c.assignment||"—")}</td><td>${escapeHTML(c.name||"—")}</td><td>${c.voltage} V</td><td>${c.amps??"—"} A</td><td class="${danger(c)?"print-warning":""}">${escapeHTML(c.gauge||"—")} AWG</td></tr>`).join("");
      const pointRecords=sortedRows("points").map(p=>`<tr><td>${escapeHTML(circuitFor(p.circuitId)?.assignment||"—")}</td><td>${escapeHTML(p.name||"—")}</td><td>${escapeHTML([p.room,p.location].filter(Boolean).join(" · ")||"—")}</td><td>${p.id}</td></tr>`).join("");
      const circuitHeads=[["assignment","Breaker"],["name","Friendly name"],["voltage","Voltage"],["amps","Amps"],["gauge","Wire"]].map(([key,label])=>printHead("circuits",key,label)).join("");
      const pointHeads=[["circuitId","Circuit"],["name","Friendly name"],["location","Location / description"],["id","No."]].map(([key,label])=>printHead("points",key,label)).join("");
      const feeder=panel.kind==="sub"?home().panels.find(p=>p.id===panel.parentPanelId):null;
      const feederCircuit=feeder?.circuits.find(c=>c.id===panel.parentCircuitId);
      let feedValid=false;
      if(feeder)try{validateFeeder(feeder.id,panel.parentCircuitId,panel.id,panel);feedValid=true;}catch{}
      const source=feeder?`<div class="paper-source${feedValid?"":" print-warning"}">${feedValid?"Fed from":"Feeder needs correction · source"} ${escapeHTML(feeder.name||"Untitled panel")}${feedValid?` · breaker ${escapeHTML(feederCircuit.assignment)}`:""}</div>`:"";
      return `<article class="print-panel${state.spaces>32?" compact":""}"><div class="paper-sheet"><div class="paper-title"><div><span class="paper-kicker">ELECTRICAL PANEL · ${escapeHTML(home().name)}</span><h1>${escapeHTML(state.name||"Untitled panel")}</h1>${source}</div><div class="paper-title-meta">DIRECTORY<br>${state.spaces} SPACES<br>${new Date().toLocaleDateString()}</div></div><table class="paper-panel"><colgroup><col class="paper-no-col"><col><col class="paper-no-col"><col></colgroup><thead><tr><th>No.</th><th>Circuit / destination</th><th>No.</th><th>Circuit / destination</th></tr></thead><tbody>${grid}</tbody></table></div>${state.circuits.length||state.points.length?`<div class="paper-detail"><div class="paper-detail-header"><span>PANELBOOK · ${escapeHTML(home().name)}</span><h2>${escapeHTML(state.name||"Untitled panel")} · Breaker &amp; point details</h2></div>${state.circuits.length?`<h3>Circuits ${printSortNote("circuits")}</h3><table class="paper-index"><thead><tr>${circuitHeads}</tr></thead><tbody>${records}</tbody></table>`:""}${state.points.length?`<h3>Points of consumption ${printSortNote("points")}</h3><table class="paper-index points-index"><thead><tr>${pointHeads}</tr></thead><tbody>${pointRecords}</tbody></table>`:""}</div>`:""}</article>`;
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
    if(!confirm(`Are you sure you want to delete ${name}? Its circuits and points will be deleted.${extra?` This also deletes ${extra} subpanel${extra===1?"":"s"} beneath it, with all their circuits and points.`:""} This cannot be undone; export a backup first if needed.`))return;
    const parentId=state.parentPanelId;
    home().panels=home().panels.filter(p=>!doomed.has(p.id));
    const next=home().panels.find(p=>p.id===parentId)??home().panels.find(p=>p.kind==="main");
    choosePanel(next.id);notify("Panel deleted.",true);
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
      el("importImpact").textContent=children?`The ${children} directly linked subpanel feeder${children===1?"":"s"} will be cleared.`:"The selected panel’s circuits and points will be replaced.";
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
  function finishPanelImport() {
    const imported=pendingPanelImport;
    if(!imported)return;
    const mode=el("panelImportChoices").querySelector('input[name="panelImportMode"]:checked')?.value;
    if(mode==="overwrite"){
      const target=panelById(Number(el("importTargetPanel").value));if(!target)throw Error("Choose a panel to replace.");
      if(!confirm(`Replace ${target.name||"Untitled panel"} and all its circuits and points with ${imported.name||"Untitled panel"}? Directly linked subpanel feeders will be cleared. This cannot be undone.`))return;
      Object.assign(target,imported);
      for(const child of home().panels.filter(p=>p.parentPanelId===target.id))child.parentCircuitId=null;
      choosePanel(target.id);notify("Panel replaced. Child feeder links were cleared.",true);
    } else if(mode==="main"){
      const panel={...makePanel(allocatePanelId(),imported.name),...imported};
      home().panels.push(panel);choosePanel(panel.id);notify("Panel added as a main panel.",true);
    } else if(mode==="sub"){
      const parent=panelById(Number(el("importParent").value));if(!parent)throw Error("Choose a source panel.");
      const feeder=chosenFeeder("importParent","importFeeder",null,imported);
      const panel={...makePanel(allocatePanelId(),imported.name,"sub",parent.id),...imported,parentCircuitId:feeder};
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
    const result=await api("/api/import","POST",data);
    workbook.selectedHomeId=result.homes[0].id;workbook.selectedPanelId=result.homes[0].panels[0].id;
    await loadWorkspace();selected=1;renderAll();notify(`${count} home${count===1?"":"s"} imported.`,true);
  }
  function showAccountControls(status) {
    csrfToken=status.csrf;currentUser=status.user;currentVersion=status.version;requireSetupCode=!!status.requireSetupCode;
    el("brandSubtitle").textContent=`Residential panel directory · v${status.version}`;
    el("signedInAs").textContent=currentUser.isLocal?"Local only":currentUser.username;
    el("autoCloseControl").hidden=!currentUser.isLocal;
    el("autoCloseCheckbox").checked=!!status.autoClose;
    if(!currentUser.isLocal && localPresenceTimer){clearInterval(localPresenceTimer);localPresenceTimer=null;localTabId=null;}
    el("convertLoginBtn").hidden=!currentUser.isLocal;
    el("manageUsersBtn").hidden=!currentUser.isAdmin || currentUser.isLocal;
    el("changePasswordBtn").hidden=currentUser.isLocal;
    el("logoutBtn").hidden=currentUser.isLocal;
    el("updateActions").hidden=!status.canUpdate;
  }
  async function enterApp(status) {
    showAccountControls(status);
    setSaveStatus("Saved");
    load();await loadWorkspace();
    if(!appEventsWired){wireEvents();appEventsWired=true;}
    document.body.classList.remove("locked");
    renderAll();
    if(currentUser.isLocal)startLocalPresence();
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
    const [users,members]=await Promise.all([api("/api/users"),api(`/api/homes/${id}/members`)]);
    const owner=members.members.find(item=>item.role==="owner");
    el("shareTitle").textContent=`Share ${home().name}`;
    el("shareUser").innerHTML=users.users.filter(user=>user.id!==owner?.id).map(user=>`<option value="${user.id}">${escapeHTML(user.username)}</option>`).join("");
    el("shareMembers").innerHTML=members.members.map(member=>`<div><span>${escapeHTML(member.username)} · ${member.role}</span>${member.role==="owner"?"":`<button class="button" type="button" data-remove-user="${member.id}">Remove</button>`}</div>`).join("");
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
      await saveQueue.catch(()=>{});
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
        if(mode==="true")data.setupToken=el("setupToken").value.trim();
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
    el("logoutBtn").addEventListener("click",async()=>{try{await api("/api/logout","POST",{});location.reload();}catch(error){notify(error.message);}});
    el("changePasswordBtn").addEventListener("click",()=>{el("currentPassword").value="";el("newPassword").value="";el("passwordDialog").showModal();});
    el("convertLoginBtn").addEventListener("click",()=>{el("convertUsername").value="";el("convertPassword").value="";el("convertLoginDialog").showModal();el("convertUsername").focus();});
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
    el("manageUsersBtn").addEventListener("click",async()=>{try{el("newUsername").value="";el("newUserPassword").value="";el("newSetupCode").hidden=true;el("newSetupCodeMessage").hidden=true;const [status]=await Promise.all([api("/api/status"),refreshUsersDialog(),refreshSetupCodes()]);requireSetupCode=!!status.requireSetupCode;el("registrationSettings").hidden=!currentUser.isSuperAdmin;el("requireSetupCode").checked=requireSetupCode;el("usersDialog").showModal();}catch(error){notify(error.message);}});
    el("requireSetupCode").addEventListener("change",async()=>{const checkbox=el("requireSetupCode");checkbox.disabled=true;try{const result=await api("/api/admin/registration","POST",{requireSetupCode:checkbox.checked});requireSetupCode=result.requireSetupCode;notify(requireSetupCode?"New accounts now require a setup code.":"New accounts can now register without a code.",true);}catch(error){checkbox.checked=requireSetupCode;alert(error.message);}finally{checkbox.disabled=false;}});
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
        await saveQueue.catch(()=>{});await loadWorkspace();renderAll();
        notify(`${name} deleted.`,true);
      }catch(error){alert(error.message);}
    });
    el("resetPasswordCloseBtn").addEventListener("click",()=>el("resetPasswordDialog").close());
    el("resetPasswordSaveBtn").addEventListener("click",async()=>{try{await api(`/api/users/${resetUserId}/password`,"POST",{password:el("resetPassword").value});el("resetPasswordDialog").close();notify("Password reset.",true);}catch(error){alert(error.message);}});
    el("shareHomeBtn").addEventListener("click",async()=>{try{await refreshShareDialog();el("shareDialog").showModal();}catch(error){notify(error.message);}});
    el("shareCloseBtn").addEventListener("click",()=>el("shareDialog").close());
    el("removeHomeBtn").addEventListener("click",removeHome);
    el("shareSaveBtn").addEventListener("click",async()=>{try{const userId=Number(el("shareUser").value);if(!userId)throw Error("Choose a user.");await api(`/api/homes/${home().id}/members/${userId}`,"PUT",{role:el("shareRole").value});await refreshShareDialog();notify("Home access updated.",true);}catch(error){alert(error.message);}});
    el("shareMembers").addEventListener("click",async event=>{const button=event.target.closest("[data-remove-user]");if(!button)return;try{await api(`/api/homes/${home().id}/members/${button.dataset.removeUser}`,"DELETE",{});await refreshShareDialog();notify("Home access removed.",true);}catch(error){alert(error.message);}});
  }

  function setMobileView(view,scroll=true) {
    if(!MOBILE_VIEWS.includes(view))view="layout";
    document.body.dataset.mobileView=view;
    if(view==="points")renderBoard();
    if(view==="circuits")renderCircuitCards();
    for(const tab of document.querySelectorAll("[data-mobile-tab]")){
      const active=tab.dataset.mobileTab===view;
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
  }
  function wireMobileEvents() {
    el("mobileTabs").addEventListener("click",e=>{const tab=e.target.closest("[data-mobile-tab]");if(tab)setMobileView(tab.dataset.mobileTab);});
    el("mobileMenuBtn").addEventListener("click",()=>setMobileMenu(!document.body.classList.contains("menu-open")));
    el("mobileBackdrop").addEventListener("click",()=>setMobileMenu(false));
    el("documentActions").addEventListener("click",e=>{if(e.target.closest("button"))setMobileMenu(false);});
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
      if (go) {setMobileView("layout");jumpTo(go.dataset.go);rowFor(go.dataset.go).querySelector(".slot-amps").focus();}
    });
    for (const id of ["panelsDialog","settingsDialog"]) {
      el(id).addEventListener("click",e=>{
        if (e.target.closest("button")) el(id).close();
      },true);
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
    if (!options.length) { closeChoices(input); return; }
    list.id = "choices-"+key;
    list.innerHTML = options.join("");
    list.hidden = false;
    const rect = input.getBoundingClientRect();
    const bottom = window.matchMedia("(max-width:860px)").matches ? Math.min(window.innerHeight,document.querySelector(".inspector").getBoundingClientRect().top) : window.innerHeight;
    list.classList.toggle("above",rect.bottom>bottom-220 && rect.top>bottom-rect.bottom);
    [...list.children].forEach((item,i)=>item.id=list.id+"-"+i);
    input.setAttribute("aria-controls",list.id);
    input.setAttribute("aria-expanded","true");
    input.removeAttribute("aria-activedescendant");
  }
  function commitName(input, id) {
    const key = input.closest("[data-key]").dataset.key;
    const name = input.value.trim(), current = circuitAt(key);
    closeChoices(input);
    input.value = current?.name || "";
    if (!id && (!name || name===current?.name?.trim())) return;
    if (id==="rename" && current && name && home().role!=="viewer") {
      current.name = name;
      renderAll();
      return;
    }
    const matches = state.circuits.filter(c=>normalizeSearch(c.name)===normalizeSearch(name));
    if (!id && matches.length>1) {notify("Choose a matching circuit from the list.");return;}
    const choice = id ? circuitFor(Number(id)) : matches[0];
    if (choice) assignCircuit(choice,key);
    else if (name) assignCircuit(newCircuit(name,key),key,true);
  }
  function moveTo(key, target, mode) {
    if (!target || key===target) return;
    if (mode==="breaker") swapBreakers(owner(breakerNumber(key)),owner(breakerNumber(target)));
    else if (circuitAt(key)) assignCircuit(circuitAt(key),target);
    else notify("Assign a circuit first or switch to dragging breakers.");
  }
  function fillDestinations() {
    const whole = el("moveKind").value==="breaker";
    el("moveTarget").innerHTML = assignments().filter(key=>{
      const n = owner(breakerNumber(key));
      return whole ? n!==selected && keysAt(n)[0]===key : key!==selectedKey && isCompatible(circuitAt(selectedKey)?.voltage,key);
    }).map(key=>{
      const n = owner(breakerNumber(key));
      const labels = (whole?keysAt(n):[key]).map(k=>[k,circuitAt(k)?.name||"—",state.ratings[k]?state.ratings[k]+" A":""].join(" "));
      return `<option value="${key}">${escapeHTML(labels.join(" · "))}</option>`;
    }).join("");
    el("moveDialog").querySelector('[value="move"]').disabled = !el("moveTarget").value;
  }
  function openMove() {
    if (home().role==="viewer") return;
    el("moveTitle").textContent = "Move from "+selectedKey;
    el("moveKind").options[0].disabled = !circuitAt(selectedKey);
    el("moveKind").value = circuitAt(selectedKey)?el("dragMode").value:"breaker";
    fillDestinations();
    el("moveDialog").returnValue = "";
    el("moveDialog").showModal();
  }
  function wireDrag(grid) {
    let drag, frame, holdTimer;
    function updateTarget() {
      const {x,y} = drag;
      const target = document.elementFromPoint(x,y)?.closest("[data-key]");
      drag.target?.classList.remove("drop-target");
      drag.target = target;
      if (target && target!==drag.source) target.classList.add("drop-target");
      const inspector = document.querySelector(".inspector");
      const docked = window.matchMedia("(max-width:860px)").matches && getComputedStyle(inspector).position==="sticky";
      const bottom = docked ? Math.min(window.innerHeight,inspector.getBoundingClientRect().top) : window.innerHeight;
      // A horizontal swap near an edge should keep both handles under the pointer.
      const dy = y<40 && y<drag.startY-8 ? -12 : y>bottom-40 && y>drag.startY+8 ? 12 : 0;
      if (dy) window.scrollBy(0,dy);
      frame = requestAnimationFrame(updateTarget);
    }
    function cancel() {
      if (!drag) return;
      clearTimeout(holdTimer);
      cancelAnimationFrame(frame);
      drag.target?.classList.remove("drop-target");
      drag.source.classList.remove("dragging", "drag-ready");
      drag.ghost?.remove();
      drag = null;
    }
    grid.addEventListener("pointerdown",e=>{
      if (e.button || !e.isPrimary || home().role==="viewer" || !e.target.closest(".grip,.num,.hardware")) return;
      // Once editing, dragging within the number should select text.
      if (e.target.matches(".slot-amps:focus")) return;
      cancel();
      const source = e.target.closest("[data-key]");
      drag = {source,x:e.clientX,y:e.clientY,startY:e.clientY,id:e.pointerId};
      e.target.setPointerCapture(e.pointerId);
      holdTimer = setTimeout(()=>{
        drag.ready = true;
        selectKey(source.dataset.key);
        drag.source.classList.add("drag-ready");
      },400);
    });
    // Keep native scrolling until the hold completes. Changing touch-action
    // mid-gesture cannot claim a swipe, so cancel only held touch moves here.
    grid.addEventListener("touchmove",e=>{
      if (e.touches.length!==1) { cancel(); return; }
      if (drag?.ready && e.cancelable) e.preventDefault();
    },{passive:false});
    grid.addEventListener("touchstart",e=>{
      if (e.touches.length!==1) cancel();
    },{passive:true});
    grid.addEventListener("dragstart",e=>{if(drag)e.preventDefault();});
    grid.addEventListener("pointermove",e=>{
      if (!drag || drag.id!==e.pointerId) return;
      // A swipe before the hold completes cancels this gesture entirely.
      if (!drag.ready) {
        if (Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>8) cancel();
        return;
      }
      if (!drag.ghost) {
        if (Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<5) return;
        drag.source.querySelector(".slot-amps:focus")?.blur();
        const key = drag.source.dataset.key;
        drag.ghost = document.createElement("div");
        drag.ghost.className = "drag-ghost";
        drag.ghost.textContent = el("dragMode").value==="breaker" ? "Breaker "+designation(selected) : circuitAt(key)?.name || "No circuit";
        document.body.append(drag.ghost);
        drag.source.classList.add("dragging");
        updateTarget();
      }
      drag.x=e.clientX; drag.y=e.clientY;
      drag.ghost.style.transform = `translate(${drag.x+10}px,${drag.y+8}px)`;
    });
    grid.addEventListener("pointerup",e=>{
      if (!drag || e.pointerId!==drag.id) return;
      const {source,ghost} = drag;
      const target = document.elementFromPoint(e.clientX,e.clientY)?.closest("[data-key]");
      cancel();
      if (ghost) {
        grid.addEventListener("click",stopClick,{capture:true,once:true});
        function stopClick(event) { event.preventDefault();event.stopImmediatePropagation(); }
        setTimeout(()=>grid.removeEventListener("click",stopClick,true),0);
        moveTo(source.dataset.key,target?.dataset.key,el("dragMode").value);
      }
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
      editOnTap=!!row && row.dataset.key===selectedKey;
      holdFocus(e);
    });
    grid.addEventListener("mousedown",holdFocus);
    grid.addEventListener("click",e=>{
      const row=e.target.closest("[data-key]");
      if(!row || !e.target.closest(".hardware,.label-wrap,.slot-icon") || e.target.closest(".matches"))return;
      const key=row.dataset.key;
      const canEdit=editOnTap && key===selectedKey;
      editOnTap=false;
      if(key!==selectedKey) {
        // Commit an open edit in the previous row before the selection moves.
        if(document.activeElement?.matches?.(fields))document.activeElement.blur();
        selectKey(key);
      }
      const field=e.target.matches(fields) ? e.target :
        e.target.closest(".slot-icon") && !circuitAt(key) ? row.querySelector(".slot-name") : null;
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
      jumpTo(key);
      rowFor(key).querySelector(".num").focus({preventScroll:true});
    };
    const hint = ()=>el("dragHint").textContent = el("dragMode").value==="breaker" ?
      "Tap to select, then tap the amp number or circuit name to edit. Hold briefly, then drag to move the entire breaker with its circuits." :
      "Tap to select, then tap the amp number or circuit name to edit. Hold briefly, then drag to swap circuits while ratings stay in place.";
    hint();
    el("dragMode").addEventListener("change",hint);
    el("undoMove").addEventListener("click",undoMove);
    el("moveBtn").addEventListener("click",openMove);
    el("moveKind").addEventListener("change",fillDestinations);
    el("moveDialog").addEventListener("close",()=>{
      if (el("moveDialog").returnValue==="move") moveTo(selectedKey,el("moveTarget").value,el("moveKind").value);
    });
    el("unassignBtn").addEventListener("click",()=>assignCircuit(circuitAt(selectedKey),""));
    el("selectionInfo").addEventListener("click",e=>{
      if (e.target.id==="focusName") {jumpTo(selectedKey);rowFor(selectedKey).querySelector(".slot-name").focus();}

    });
    for (const [id,delta] of [["previousSlot",-1],["nextSlot",1]]) {
      el(id).addEventListener("click",()=>{const keys=assignments();jumpTo(keys[keys.indexOf(selectedKey)+delta]);});
    }
    el("wireAlerts").addEventListener("click",e=>{if(e.target.dataset.alert)jumpTo(e.target.dataset.alert);});
    el("selectedGauge").addEventListener("change",e=>{
      const c = circuitAt(selectedKey);
      if (!c || home().role==="viewer") return;
      c.gauge = e.target.value;
      renderAll();
      if (danger(c)) notify(wireAlert(c,c.amps));
    });
    function changeAmps(e) {
      const input = e.target;
      if (!input.matches(".slot-amps,#selectedAmps")) return;
      const key = input.closest("[data-key]")?.dataset.key || selectedKey;
      setRating(key,input.value);
      input.value = state.ratings[key] ?? "";
      if(input.matches(".slot-amps"))syncHandle(input);
    }
    el("selectedAmps").addEventListener("change",changeAmps);
    el("selectedAmps").addEventListener("keydown",e=>{if(e.key==="Enter")e.target.blur();});
    grid.addEventListener("change",changeAmps);
    grid.addEventListener("focusin",e=>{
      const key=e.target.closest("[data-key]")?.dataset.key;
      if (!key) return;
      if (key!==selectedKey) selectKey(key);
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
      if(row.dataset.key!==selectedKey) selectKey(row.dataset.key);
      const option=e.target.closest("[role=option]");
      if(option) {
        const field=row.querySelector(".slot-name");
        commitName(field,option.dataset.id);
        field.blur();
      } else if (e.target.closest(".grip")) openMove();
      else if (e.target===document.activeElement && e.target.matches(".slot-name") && !e.target.value && e.target.getAttribute("aria-expanded")==="false") showChoices(e.target,true);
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
    document.addEventListener("click",event=>{
      const button=event.target.closest("[data-detail-circuit]");
      if(button)openCircuitDetail(Number(button.dataset.detailCircuit),Number(button.dataset.detailPanel||state.id));
    });
    el("circuitDetailCloseBtn").addEventListener("click",()=>el("circuitDetailDialog").close());
    el("circuitDetailDialog").addEventListener("close",()=>{detailCircuitId=null;});
    el("circuitDetailBody").addEventListener("change",event=>updateDetail(event.target));
    el("circuitDetailBody").addEventListener("click",event=>{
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
      el("addSubDialog").returnValue="";el("addSubDialog").showModal();el("newSubName").focus();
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
    el("breakerType").addEventListener("change",e=>convert(selected,e.target.value));
    el("spaceCount").addEventListener("change",e=>setSpaces(Number(e.target.value)));
    el("panelName").addEventListener("input",e=>{state.name=e.target.value;save();el("panelCaption").textContent=state.name.trim()||"Untitled panel";renderNavigation();});
    el("addCircuitBtn").addEventListener("click",addCircuit);
    el("circuitRows").addEventListener("input",e=>{if(e.target.matches('[data-field="name"]'))updateCircuit(e.target,false);});
    el("circuitRows").addEventListener("change",e=>{if(e.target.matches('[data-field="assignment"],[data-field="voltage"],[data-field="gauge"],[data-field="labelMode"],[data-field="name"]'))updateCircuit(e.target,true);});
    el("circuitRows").addEventListener("click",e=>{const btn=e.target.closest("[data-delete]");if(!btn)return;const id=Number(btn.dataset.delete),c=circuitFor(id);if(!c)return;const linked=pointsFor(id).length,subpanels=feederChildren(state.id,id).length;if(!confirm(`Delete ${c.name||"this circuit"}${c.assignment?` at breaker ${c.assignment}`:""}?${linked?` ${linked} linked point${linked===1?"":"s"} will become unassigned.`:""}${subpanels?` ${subpanels} subpanel feeder link${subpanels===1?"":"s"} will be cleared.`:""}`))return;deleteCircuitRecord(c);renderAll();});
    el("addPointBtn").addEventListener("click",()=>editPoint());
    for(const [table,body] of [["circuits","circuitRows"],["points","pointRows"]]) el(body).addEventListener("click",e=>{
      const row=e.target.closest("tr");if(!row)return;
      if(e.target.closest("[data-edit-row]"))toggleRowEditing(table,row);
      else if(table==="points" && e.target.closest(".compact-cell"))toggleLocation(row);
    });
    for(const [table,prefix] of [["circuits","circuit"],["points","point"]]){
      el(`${prefix}Search`).addEventListener("input",()=>applyTableSearch(table));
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
    el("pointRows").addEventListener("click",e=>{const btn=e.target.closest("[data-delete-point]");if(!btn)return;const id=Number(btn.dataset.deletePoint);const p=state.points.find(x=>x.id===id);if(!p)return;if(!confirm(`Delete point ${id}${p.name?` (${p.name})`:""}? Its number will not be reused.`))return;deletePointRecord(p);renderAll();});
    for (const [table,id] of [["circuits","circuitTable"],["points","pointTable"]]) el(id).addEventListener("click",e=>{const button=e.target.closest("[data-sort-key]");if(button)changeSort(table,button.dataset.sortKey);});
    el("printDirectoryBtn").addEventListener("click",()=>openScopeDialog("print"));window.addEventListener("afterprint",()=>{delete document.body.dataset.print;});
    el("exportBtn").addEventListener("click",()=>openScopeDialog("export"));
    el("scopeDialog").addEventListener("close",()=>{if(el("scopeDialog").returnValue!=="confirm")return;const scope=el("scopeChoices").querySelector('input[name="scopeOption"]:checked')?.value;if(!scope)return;if(scopeMode==="print")print(scope);else exportJSON(scope);});
    el("importBtn").addEventListener("click",()=>el("importFile").click());
    el("importFile").addEventListener("change",async e=>{const file=e.target.files?.[0];e.target.value="";if(!file)return;if(file.size>20*1024*1024){notify("The JSON file exceeds 20 MB.");return;}try{await importJSON(JSON.parse(await file.text()));}catch(error){notify(`Import failed: ${error.message}`);}});
  }
  async function init() {
    for(let n=12;n<=42;n+=2){const option=document.createElement("option");option.value=n;option.textContent=`${n} spaces`;el("spaceCount").append(option);}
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
        el("setupTokenField").hidden=false;
        const token=/^#setup=(.+)$/.exec(location.hash)?.[1];
        if(token)el("setupToken").value=decodeURIComponent(token);
      }else if(status.user)await enterApp(status);
      else{setAuthMode("login");el("authModeBtn").hidden=false;}
    }catch(error){offerLegacyExport(`Could not reach the Panelbook server: ${error.message}. Run Panelbook.exe.`);}
  }
  init();
})();
