const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function app(runtime = {}) {
  const elements = new Map();
  const document = {
    activeElement: null,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, {
        textContent: "", innerHTML: "", fields: [],
        querySelectorAll(selector) { return selector === "input,select,textarea" ? this.fields : []; },
        focus() {}, close() {},
      });
      return elements.get(id);
    },
  };
  const prompts = [];
  const context = vm.createContext({ document, confirm(message) { prompts.push(message); return true; }, window: { matchMedia: () => ({ matches: false }) }, ...runtime });
  const source = fs.readFileSync(path.join(__dirname, "../program/app.js"), "utf8");
  assert.ok(source.includes("  init();"));
  vm.runInContext(source.replace("  init();", `
    globalThis.app = {assertPanel, assertVerification, assertProtection, protectionOf, setVerification,
      updateCircuit, updatePoint, convert, renderCircuitDetail, updateDetail, searchFields,
      resolvedProtection, deletePointRecord, deleteCircuitRecord,
      assignCircuit, swapBreakers, undoMove, setRating, setSpaces, totals, newCircuit, commitName,
      applyBatch, groupRooms, makePoints, matchingPoints, reviewItems, finishMove,
      buildGrid, buildSlot, compareRow, halfSpace,
      testTapSelection(grid,onSelect) {
        selectKey=key=>{selectedKey=key;onSelect(key);};
        wireTapSelection(grid);
      },
      testDrag(grid,onMove,onSelect=()=>{}) { selectKey=onSelect; moveTo=onMove; wireDrag(grid); },
      configure(panel,otherPanels=[],role="owner") {
        state=normalizeRatings(panel);otherPanels.forEach(normalizeRatings);workbook.homes[0].panels=[panel,...otherPanels];workbook.homes[0].role=role;
        workbook.selectedPanelId=panel.id;currentUser={username:"tester",isLocal:false};detailCircuitId=panel.circuits[0]?.id;
      },
      stubRendering() {
        reviewAssignment=(warnings,apply)=>{if(confirm(warnings.join(" ")))apply();};
        save=renderPanel=renderTotals=renderNavigation=renderPointRows=renderRows=applyTableSearch=applyRole=renderAll=notify=()=>{};
      }
    };`), context);
  return { ...context.app, document, prompts, cancel:()=>context.confirm=()=>false };
}

function panel() {
  return { id: 1, name: "Main panel", kind: "main", parentPanelId: null, parentCircuitId: null,
    spaces: 24, types: {}, nextCircuitId: 3, nextPointId: 2,
    circuits: [{ id: 1, name: "Kitchen", assignment: "5", voltage: 120, amps: 20, gauge: "12", labelMode: "circuits" },
      { id: 2, name: "Lights", assignment: "6", voltage: 120, amps: 15, gauge: "14", labelMode: "circuits" }],
    points: [{ id: 1, circuitId: 1, name: "Counter outlet", location: "Left of sink" }] };
}

const plain = value => JSON.parse(JSON.stringify(value));
const confirmed = () => ({ status: "confirmed", verifiedAt: "2026-10-01T12:30:00.000Z", verifiedBy: "owner" });
const target = (id, field, value, point = false) => ({
  value, dataset: point ? { pointField: field } : { field },
  closest: () => ({ dataset: point ? { pointId: id } : { circuitId: id },
    classList: { toggle() {} }, querySelector: () => ({ textContent: "" }) }),
});

function dragHarness(mode="breaker", role="owner") {
  const timers=new Map(), handlers={}, options={}, classes=new Set(), ghosts=new Set(), moves=[], selections=[];
  let now=0, timerId=0;
  const a=app({
    setTimeout(fn,delay) { const id=++timerId; timers.set(id,{fn,at:now+delay}); return id; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame() { return 1; }, cancelAnimationFrame() {},
    window:{matchMedia:()=>({matches:false}),innerHeight:900,addEventListener(type,fn){handlers[type]=fn;}},
  });
  a.configure(panel(),[],role);
  const source={dataset:{key:"5"},querySelector:()=>null,
    classList:{add(...names){names.forEach(n=>classes.add(n));},remove(...names){names.forEach(n=>classes.delete(n));}}};
  const destination={dataset:{key:"6"},classList:{add(){},remove(){}}};
  const target={closest:selector=>selector==="[data-key]"?source:target,matches:()=>false,setPointerCapture(){}};
  a.document.elementFromPoint=x=>({closest:()=>x>150?destination:source});
  a.document.querySelector=()=>({});
  a.document.addEventListener=(type,fn)=>handlers[type]=fn;
  a.document.createElement=()=>({style:{},remove(){ghosts.delete(this);}});
  a.document.body={append:ghost=>ghosts.add(ghost)};
  a.document.getElementById("dragMode").value=mode;
  a.testDrag({addEventListener(type,fn,opts){handlers[type]=fn;options[type]=opts;},removeEventListener(){}},(...args)=>moves.push(args),key=>selections.push(key));
  return {classes,ghosts,moves,selections,options,
    fire(type,overrides={}) {
      const event={button:0,isPrimary:true,pointerId:1,clientX:100,clientY:100,target,
        touches:[{}],cancelable:true,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...overrides};
      handlers[type](event);return event;
    },
    advance(ms) { now+=ms; for(const [id,t] of [...timers])if(t.at<=now){timers.delete(id);t.fn();} },
  };
}

test("mouse and touch moves require a stationary hold before dragging in either mode",()=>{
  for(const pointerType of ["mouse","touch"])for(const mode of ["breaker","circuit"]){
    const h=dragHarness(mode);
    h.fire("pointerdown",{pointerType});
    h.advance(399);
    h.fire("pointermove",{clientX:103,pointerType});
    assert.equal(h.ghosts.size,0);
    assert.equal(h.classes.has("drag-ready"),false);
    h.advance(1);
    assert.equal(h.classes.has("drag-ready"),true);
    h.fire("pointermove",{clientX:200,pointerType});
    assert.equal(h.ghosts.size,1);
    h.fire("pointerup",{clientX:200,pointerType});
    assert.deepEqual(h.moves,[["5","6",mode]]);
    assert.equal(h.ghosts.size,0);
    assert.equal(h.classes.size,0);
  }
});

test("quick taps, early swipes, and canceled holds never move a breaker",()=>{
  for(const interruption of ["pointerup","pointermove","pointercancel","lostpointercapture","Escape","blur"]){
    const h=dragHarness();
    h.fire("pointerdown");
    h.advance(100);
    if(interruption==="Escape")h.fire("keydown",{key:"Escape"});
    else h.fire(interruption,{clientX:200});
    h.advance(500);
    h.fire("pointermove",{clientX:200});
    h.fire("pointerup",{clientX:200});
    assert.equal(h.moves.length,0,interruption);
    assert.equal(h.ghosts.size,0,interruption);
    assert.equal(h.classes.size,0,interruption);
  }
  const h=dragHarness();
  h.fire("pointerdown");h.advance(400);h.fire("pointerup");
  assert.equal(h.moves.length,0,"holding without dragging");
  assert.equal(h.classes.size,0);
});

test("viewers and inputs already editing amperage cannot start a held drag",()=>{
  for(const viewer of [true,false]){
    const h=dragHarness("breaker",viewer?"viewer":"owner");
    h.fire("pointerdown",viewer?{}:{target:{closest:()=>true,matches:()=>true}});
    h.advance(500);h.fire("pointermove",{clientX:200});h.fire("pointerup",{clientX:200});
    assert.equal(h.moves.length,0);
    assert.equal(h.classes.size,0);
  }
});

test("touch swipes stay native and do not select; only held single-finger moves block scrolling",()=>{
  const h=dragHarness();
  assert.equal(h.options.touchmove.passive,false);
  h.fire("pointerdown",{pointerType:"touch"});
  assert.deepEqual(h.selections,[]);
  assert.equal(h.fire("touchmove").defaultPrevented,false);
  h.fire("pointermove",{clientY:120,pointerType:"touch"});
  h.advance(500);
  assert.equal(h.fire("touchmove").defaultPrevented,false);
  assert.deepEqual(h.selections,[]);
  h.fire("pointerdown",{pointerType:"touch"});h.advance(400);
  assert.deepEqual(h.selections,["5"]);
  assert.equal(h.fire("touchmove").defaultPrevented,true);
  assert.equal(h.fire("touchmove",{cancelable:false}).defaultPrevented,false);
  h.fire("touchstart",{touches:[{},{}]});
  assert.equal(h.fire("touchmove",{touches:[{},{}]}).defaultPrevented,false);
  h.fire("pointerup");
  assert.equal(h.moves.length,0);
  assert.equal(h.classes.size,0);
});

test("breakers select first and edit only a subsequent tap on the amp number or circuit name",()=>{
  for(const key of ["5","5a","5/7","5b/7a"])for(const cls of [".slot-amps",".slot-name"]){
    const handlers={}, selections=[], frames=[];
    const a=app({requestAnimationFrame:fn=>frames.push(fn)});
    a.configure(panel());
    const row={dataset:{key}};
    const hardware={closest:selector=>selector==="[data-key]"?row:selector.startsWith(".hardware")?hardware:null,matches:()=>false};
    let focuses=0, selects=0;
    const field={value:"20",readOnly:false,
      closest:hardware.closest,matches:selector=>selector.split(",").includes(cls),
      focus(){focuses++;a.document.activeElement=field;},select(){selects++;}};
    a.testTapSelection({addEventListener(type,fn){handlers[type]=fn;}},key=>selections.push(key));
    function fire(type,target){
      const event={target,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;}};
      handlers[type](event);return event;
    }
    assert.equal(fire("pointerdown",field).defaultPrevented,true);
    // Starting a swipe must not select a breaker or open its keyboard.
    assert.deepEqual(selections,[]);
    assert.equal(focuses,0);
    assert.equal(fire("click",field).defaultPrevented,true);
    assert.deepEqual(selections,[key]);
    assert.equal(focuses,0);
    fire("pointerdown",hardware);fire("click",hardware);
    assert.equal(focuses,0,"tapping the casing never focuses a field");
    fire("pointerdown",field);fire("click",field);
    assert.equal(focuses,1);
    assert.equal(selects,1);
    frames.splice(0).forEach(fn=>fn());
    assert.equal(selects,2,"restore full selection after touch caret placement");
    assert.equal(fire("pointerdown",field).defaultPrevented,false);
    fire("click",field);
    assert.equal(selects,2,"an already focused rating keeps normal caret behavior");
    a.document.activeElement=null;field.readOnly=true;
    fire("pointerdown",field);fire("click",field);
    assert.equal(focuses,1,"viewers cannot enter editing");
  }
});

test("legacy imports get defaults and documentation survives frontend normalization", () => {
  const a = app(), original = panel(), clean = a.assertPanel(original);
  assert.deepEqual(plain(clean.circuits[0].verification), { status: "unverified", verifiedAt: "", verifiedBy: "" });
  assert.equal(clean.points[0].protection, null);
  clean.circuits[0].verification = confirmed();
  clean.circuits[0].protection = plain(a.assertProtection({ type: "dual", device: "Kitchen breaker", resetLocation: "Main panel" }));
  clean.points[0].verification = confirmed();
  clean.points[0].protection = plain(a.assertProtection({ type: "gfci", device: "Bathroom GFCI", resetLocation: "Left of mirror" }));
  assert.equal(clean.circuits[0].protection.deviceKind, "custom");
  assert.equal(clean.circuits[0].protection.devicePointId, null);
  assert.deepEqual(plain(a.assertPanel(plain(clean))), plain(clean));
});

test("invalid verification and protection records fail before import", () => {
  const a = app();
  for (const value of [null, [], { status: ["confirmed"] }, { status: "confirmed" },
    { ...confirmed(), verifiedAt: "2026-02-30T12:30:00.000Z" },
    { ...confirmed(), verifiedAt: "0000-01-01T12:30:00.000Z" }, { ...confirmed(), verifiedBy: " " }]) {
    assert.throws(() => a.assertVerification(value, true));
  }
  assert.throws(() => a.assertVerification(confirmed(), false));
  for (const value of [null, [], { type: ["gfci"] }, { type: "invalid" },
    { type: "gfci", device: "x".repeat(161) }, { type: "afci", resetLocation: "x".repeat(501) }]) {
    assert.throws(() => a.assertProtection(value));
  }
});

test("confirming records the current user and preserves prior confirmation on reassignment", () => {
  const a = app(), p = panel();
  a.configure(p); a.stubRendering();
  assert.equal(a.setVerification(p.points[0], "confirmed", false), false);
  assert.equal(a.setVerification(p.points[0], "confirmed", true), true);
  assert.equal(p.points[0].verification.verifiedBy, "tester");
  const date = p.points[0].verification.verifiedAt;
  a.updatePoint(target(1, "circuitId", "2", true), true);
  assert.equal(p.points[0].circuitId, 2);
  assert.equal(p.points[0].verification.status, "needs-recheck");
  assert.equal(p.points[0].verification.verifiedAt, date);
});

test("moving a breaker and converting its layout invalidate circuit and linked point confirmations", () => {
  const a = app(), p = panel();
  p.circuits[0].verification = confirmed(); p.points[0].verification = confirmed();
  a.configure(p); a.stubRendering();
  a.updateCircuit(target(1, "assignment", "7"), true);
  assert.equal(p.circuits[0].verification.status, "needs-recheck");
  assert.equal(p.points[0].verification.status, "needs-recheck");
  p.circuits[0].verification = confirmed(); p.points[0].verification = confirmed();
  a.convert(7, "tandem");
  assert.equal(p.circuits[0].assignment, "7a");
  assert.equal(p.circuits[0].verification.status, "needs-recheck");
  assert.equal(p.points[0].verification.status, "needs-recheck");
});

test("point protection inherits the circuit and an explicit override takes precedence", () => {
  const a = app(), p = panel(), c = p.circuits[0], point = p.points[0];
  c.protection = { type: "dual", device: "Main breaker", resetLocation: "Main panel" };
  assert.equal(a.protectionOf(c, point).resetLocation, "Main panel");
  point.protection = { type: "none", device: "", resetLocation: "" };
  assert.equal(a.protectionOf(c, point).type, "none");
  point.protection = null;
  assert.equal(a.protectionOf(c, point).type, "dual");
});

test("details expose reset locations, escape user text, and remain read-only for viewers", () => {
  const a = app(), p = panel();
  p.points[0].name = '<img src=x onerror="alert(1)">';
  p.circuits[0].protection = { type: "gfci", device: "Kitchen GFCI", resetLocation: "Behind toaster" };
  a.configure(p, [], "viewer");
  const body = a.document.getElementById("circuitDetailBody");
  body.fields = [{ disabled: false }, { disabled: false }];
  a.renderCircuitDetail();
  assert.match(body.innerHTML, /Behind toaster/);
  assert.match(body.innerHTML, /&lt;img/);
  assert.doesNotMatch(body.innerHTML, /<img/);
  assert.ok(body.fields.every(field => field.disabled));
  assert.equal(a.document.getElementById("detailSaveStatus").textContent, "View-only access");
  assert.match(a.searchFields("points", p.points[0], p).protection, /Behind toaster/);
  p.points[0].protection = { type: "gfci", device: "Separate GFCI", resetLocation: "Hall bathroom" };
  assert.match(a.searchFields("circuits", p.circuits[0], p).protection, /Hall bathroom/);
});

const protection = (deviceKind, devicePointId = null, resetLocation = "") => ({
  type: "gfci", deviceKind, devicePointId, device: "", resetLocation,
});

test("protective device choices include only this circuit's endpoints and support override and custom records", () => {
  const a = app(), p = panel(), c = p.circuits[0];
  p.points.push({ id: 2, circuitId: 2, name: "Other circuit endpoint", location: "Hall" });
  p.nextPointId = 3;
  a.configure(p); a.stubRendering();
  const change = (field, value, pointId) => a.updateDetail({ value,
    dataset: { protectionField: field, ...(pointId ? { protectionPoint: String(pointId) } : {}) },
    hasAttribute: () => false });
  change("deviceChoice", "breaker");
  assert.equal(c.protection.deviceKind, "breaker");
  assert.match(a.resolvedProtection(c.protection, c, p).resetLocation, /Main panel.*5/);
  change("deviceChoice", "point:1");
  assert.equal(c.protection.devicePointId, 1);
  change("deviceChoice", "point:2");
  assert.equal(c.protection.devicePointId, 1);
  a.renderCircuitDetail();
  const html = a.document.getElementById("circuitDetailBody").innerHTML;
  assert.match(html, /Breaker itself/);
  assert.match(html, /Custom \/ endpoint group/);
  assert.match(html, /value="point:1" selected/);
  assert.doesNotMatch(html, /value="point:2"/);
  change("deviceChoice", "breaker", 1);
  assert.equal(p.points[0].protection.deviceKind, "breaker");
  change("deviceChoice", "custom", 1);
  change("device", "Kitchen outlet group", 1);
  change("resetLocation", "Pantry", 1);
  assert.equal(a.protectionOf(c, p.points[0]).device, "Kitchen outlet group");
  change("type", "", 1);
  assert.equal(p.points[0].protection, null);
  assert.equal(a.protectionOf(c, p.points[0]).deviceKind, "point");
});

test("selected endpoints follow edits, are searchable across panels, and allow an explicit reset location", () => {
  const a = app(), p = panel(), c = p.circuits[0];
  c.protection = protection("point", 1);
  assert.deepEqual(plain(a.assertPanel(p).circuits[0].protection), c.protection);
  a.configure(panel()); // Searches must use the panel being searched, not the selected panel.
  p.points[0].name = "New GFCI name";
  p.points[0].location = "New reset location";
  const fields = a.searchFields("circuits", c, p);
  assert.match(fields.protection, /New GFCI name.*New reset location/);
  c.protection.resetLocation = "Under the cover";
  assert.equal(a.resolvedProtection(c.protection, c, p).resetLocation, "Under the cover");
  c.protection = protection("breaker");
  c.assignment = "7"; p.name = "Garage panel";
  assert.match(a.resolvedProtection(c.protection, c, p).resetLocation, /Garage panel.*7/);
});

test("moved and deleted protective endpoints preserve custom records and flag mappings for rechecking", () => {
  for (const remove of [false, true]) {
    const a = app(), p = panel(), c = p.circuits[0];
    c.protection = protection("point", 1); c.verification = confirmed();
    p.points.push({ id: 2, circuitId: 1, name: "Downstream", location: "Kitchen",
      verification: confirmed(), protection: protection("point", 1) });
    p.nextPointId = 3;
    p.points[0].protection = protection("breaker");
    a.configure(p); a.stubRendering();
    if (remove) a.deletePointRecord(p.points[0]);
    else a.updatePoint(target(1, "circuitId", "2", true), true);
    for (const record of [c, p.points.find(point => point.id === 2)]) {
      assert.equal(record.protection.deviceKind, "custom");
      assert.equal(record.protection.devicePointId, null);
      assert.match(record.protection.device, /Counter outlet/);
      assert.equal(record.protection.resetLocation, "Left of sink");
      assert.equal(record.verification.status, "needs-recheck");
    }
    if (!remove) {
      assert.equal(p.points[0].protection.deviceKind, "custom");
      assert.match(p.points[0].protection.resetLocation, /Main panel.*5/);
    }
    assert.doesNotThrow(() => a.assertPanel(p));
  }
});

test("self-protection follows a reassigned endpoint and circuit deletion preserves all override locations", () => {
  const a = app(), p = panel(), c = p.circuits[0];
  p.points[0].protection = protection("point", 1);
  a.configure(p); a.stubRendering();
  a.updatePoint(target(1, "circuitId", "2", true), true);
  assert.equal(p.points[0].protection.deviceKind, "point");
  assert.doesNotThrow(() => a.assertPanel(p));
  a.updatePoint(target(1, "circuitId", "1", true), true);
  p.points[0].verification = confirmed();
  p.points.push({ id: 2, circuitId: 1, name: "Downstream", location: "Other wall",
    protection: protection("point", 1), verification: confirmed() });
  p.nextPointId = 3;
  a.deleteCircuitRecord(c);
  for (const point of p.points) {
    assert.equal(point.circuitId, null);
    assert.equal(point.protection.deviceKind, "custom");
    assert.equal(point.protection.resetLocation, "Left of sink");
    assert.equal(point.verification.status, "needs-recheck");
  }
  assert.doesNotThrow(() => a.assertPanel(p));
});

test("import rejects missing, off-circuit, and malformed protective device references", () => {
  const a = app();
  for (const record of [{ deviceKind: "invalid" }, { deviceKind: ["point"] },
    { deviceKind: "point", devicePointId: true }, { deviceKind: "point", devicePointId: 0 },
    { deviceKind: "point", devicePointId: 1.1 }, { deviceKind: "breaker", devicePointId: 1 }]) {
    assert.throws(() => a.assertProtection(record));
  }
  const p = panel();
  p.circuits[1].protection = protection("point", 1);
  assert.throws(() => a.assertPanel(p), /same circuit/);
  p.circuits[1].protection = protection("point", 999);
  assert.throws(() => a.assertPanel(p), /same circuit/);
  delete p.circuits[1].protection;
  p.points[0].circuitId = null; p.points[0].protection = protection("breaker");
  assert.throws(() => a.assertPanel(p), /same circuit/);
});


test("breaker ratings persist independently, including while vacant, through conversion and v4 import", () => {
  const a=app(), p=panel();
  a.configure(p); a.stubRendering();
  assert.deepEqual(plain(p.ratings), {5:20,6:15});
  a.setRating("3","30");
  a.setRating("3","401");
  a.setRating("3","2.4");
  assert.deepEqual(plain(a.totals()), {A:35,B:30});
  a.assignCircuit(p.circuits[0],"");
  assert.equal(p.circuits[0].amps,null);
  assert.equal(p.circuits[0].previousAmps,20);
  a.convert(5,"tandem");
  assert.equal(p.ratings["5a"],20);
  const saved=plain(a.assertPanel(p));
  assert.deepEqual(saved.ratings, {3:30,"5a":20,6:15});
  assert.equal(saved.circuits[0].previousAmps,20);
  for (const ratings of [null,[],{5:20},{"5a":0},{"5b":401},{"6":"15"}]) {
    assert.throws(()=>a.assertPanel({...saved,ratings}));
  }
});

test("swaps check both wires and ratings before mutation, preserve IDs, and undo confirmation changes",()=>{
  const a=app(), p=panel();
  p.points[0].verification=confirmed();
  p.circuits[1].verification=confirmed();
  a.configure(p); a.stubRendering();
  const original=plain(p);
  a.assignCircuit(p.circuits[0],"6");
  assert.match(a.prompts[0],/20 A to 15 A/);
  assert.match(a.prompts[0],/15 A to 20 A/);
  assert.match(a.prompts[0],/14 AWG/);
  assert.deepEqual(p.circuits.map(c=>[c.id,c.assignment,c.amps]),[[1,"6",15],[2,"5",20]]);
  assert.equal(p.points[0].verification.status,"needs-recheck");
  assert.equal(p.circuits[1].verification.status,"needs-recheck");
  a.undoMove();
  assert.deepEqual(plain(p),original);
  a.cancel();
  a.assignCircuit(p.circuits[0],"6");
  a.assignCircuit(a.newCircuit("Another","5"),"5",true);
  assert.deepEqual(plain(p),original);
});

test("editor and full panel keep physical rows aligned with one handle per circuit",()=>{
  const a=app(), p=panel();
  p.types={1:"double",2:"quad",5:"tandem"};
  p.circuits[0].assignment="5a";
  a.configure(p);
  const node=()=>({
    dataset:{},style:{},children:[],setAttribute(name,value){this[name]=value;},
    append(child){this.children.push(child);},replaceChildren(){this.children=[];}
  });
  a.document.createElement=node;
  for(const makeRow of [a.buildSlot,a.compareRow]){
    const grid=node();
    a.buildGrid(grid,makeRow);
    const [double,quad,tandem,single]=grid.children;
    assert.deepEqual(grid.children.slice(0,4).map(slot=>slot.style.gridRow),["1 / span 2","1 / span 2","3 / span 1","3 / span 1"]);
    assert.deepEqual([double,quad,tandem,single].map(slot=>slot.children.length),[1,3,2,1]);
    for(const slot of [double,quad,tandem,single]){
      for(const row of slot.children){
        const key=row.dataset.key||row.dataset.compareKey;
        assert.equal((row.innerHTML.match(/class="pole"/g)||[]).length,key.includes("/")?2:1);
        assert.equal((row.innerHTML.match(/class="handle\b/g)||[]).length,1);
        assert.equal((row.innerHTML.match(/class="slot-amps"/g)||[]).length,makeRow===a.buildSlot?1:0);
        assert.equal(a.halfSpace(key),["2a","4b","5a","5b"].includes(key));
      }
    }
  }
});

test("whole breaker moves transfer tandem and quad ratings without splitting other breakers",()=>{
  const a=app(), p=panel();
  a.configure(p); a.stubRendering();
  a.convert(5,"tandem");
  a.setRating("5b","15");
  a.convert(2,"quad");
  a.setRating("2b/4a","50");
  a.assignCircuit(a.newCircuit("Range","2b/4a"),"2b/4a",true);
  a.setRating("4b","20");
  a.swapBreakers(2,5);
  assert.deepEqual(plain(p.types),{2:"tandem",5:"quad"});
  assert.deepEqual(plain(p.ratings),{"2a":20,"2b":15,"5b/7a":50,"7b":20,6:15});
  assert.deepEqual(p.circuits.map(c=>c.assignment),["2a","6","5b/7a"]);
  assert.doesNotThrow(()=>a.assertPanel(p));
  assert.equal(a.prompts.length,0);
  const after=plain(p);
  a.swapBreakers(5,23);
  a.swapBreakers(5,7);
  a.assignCircuit(p.circuits[0],"5b/7a");
  assert.deepEqual(plain(p),after);
});

test("feeders protect vacant subpanel breakers and viewers cannot move or rerate",()=>{
  const a=app(), p=panel(), child=panel();
  Object.assign(child,{id:2,kind:"sub",parentPanelId:1,parentCircuitId:1,ratings:{7:50}});
  p.types={5:"double",6:"double"};
  Object.assign(p.circuits[0],{assignment:"5/7",voltage:240,amps:60});
  Object.assign(p.circuits[1],{assignment:"6/8",voltage:240,amps:40});
  a.configure(p,[child]); a.stubRendering();
  const original=plain(p);
  a.setRating("5/7","40");
  a.assignCircuit(p.circuits[1],"5/7");
  a.assignCircuit(p.circuits[0],"");
  assert.deepEqual(plain(p),original);
  a.configure(child,[p]);
  a.setRating("3","70");
  assert.equal(child.ratings[3],undefined);
  a.configure(p,[child],"viewer");
  a.setRating("5/7","70");
  a.assignCircuit(p.circuits[1],"");
  a.swapBreakers(5,6);
  assert.deepEqual(plain(p),original);
});


test("inline entry reuses names, infers pole voltage, and renames without replacing the record",()=>{
  const a=app(), p=panel();
  a.configure(p); a.stubRendering();
  const input=(key,value)=>({value,closest:()=>({dataset:{key}}),setAttribute(){},removeAttribute(){},
    parentElement:{querySelector:()=>({})}});
  a.commitName(input("7","  kITChen "));
  assert.equal(p.circuits.length,2);
  assert.equal(p.circuits[0].assignment,"7");
  a.commitName(input("7","Kitchen lights"),"rename");
  assert.equal(p.circuits[0].name,"Kitchen lights");
  assert.equal(p.points[0].circuitId,p.circuits[0].id);
  a.convert(1,"double");
  a.commitName(input("1/3","Dryer"));
  assert.equal(p.circuits[2].voltage,240);
  assert.equal(p.circuits[2].assignment,"1/3");
  a.commitName(input("8","Dryer"));
  assert.equal(p.circuits.length,3);
  assert.equal(p.circuits[2].assignment,"1/3");
  a.setRating("23","20");
  a.setSpaces(20);
  assert.equal(p.spaces,24);
});

test("room labels survive import separately from location and group without case or whitespace differences",()=>{
  const a=app(), p=panel();
  a.configure(p);
  p.points[0].room=" Kitchen ";
  p.points.push(...a.makePoints(["Island"],"kitchen","",null));
  p.nextPointId++;
  p.points.push(...a.makePoints(["Porch"],"","Outside",null));
  p.nextPointId++;
  const clean=a.assertPanel(p);
  assert.equal(clean.points[0].room,"Kitchen");
  assert.equal(clean.points[0].location,"Left of sink");
  assert.equal(a.searchFields("points",clean.points[0]).room,"Kitchen");
  assert.deepEqual(plain(a.groupRooms(clean.points).map(g=>g.items.length)),[2,1]);
  assert.equal(a.matchingPoints(clean.points,"kitchen","free")[0].id,2);
  assert.equal(a.matchingPoints(clean.points,"","missing")[0].id,3);
  for(const invalid of [null,[],42,"A".repeat(81)]){
    p.points[0].room=invalid;
    assert.throws(()=>a.assertPanel(p),/room/);
  }
});

test("bulk outlet changes preserve protective device history, flag moves and support undo",()=>{
  const a=app(),p=panel();
  a.configure(p);a.stubRendering();
  p.points[0].verification=confirmed();
  p.circuits[0].protection={type:"gfci",deviceKind:"point",devicePointId:1,device:"",resetLocation:""};
  p.points.push(...a.makePoints(["Switch","Lamp"],"Hall","",2));
  p.nextPointId+=2;
  const before=JSON.stringify(p);
  a.applyBatch({circuit:p.circuits[1],chosen:new Set([1,3]),added:[],key:"6"},"");
  a.finishMove(before,"6","Updated");
  assert.deepEqual(p.points.map(x=>x.circuitId),[2,null,2]);
  assert.equal(p.points[0].verification.status,"needs-recheck");
  assert.equal(p.circuits[0].protection.deviceKind,"custom");
  assert.equal(p.circuits[0].protection.resetLocation,"Left of sink");
  assert.ok(a.reviewItems(p).some(x=>x.p===p.points[0]));
  a.undoMove();
  assert.equal(JSON.stringify(p),before);
});

test("staged additions create a rated circuit on an empty breaker only when applied",()=>{
  const a=app(),p=panel();
  a.configure(p);a.stubRendering();
  a.setRating("7","20");
  const before=JSON.stringify(p);
  const batch={key:"7",chosen:new Set([3]),added:a.makePoints(["Discard","Keep"],"Office","Desk",null)};
  assert.throws(()=>a.applyBatch(batch,""));
  assert.throws(()=>a.applyBatch(batch,"kitchen"));
  assert.equal(JSON.stringify(p),before);
  a.applyBatch(batch,"Office");
  a.finishMove(before,batch.key,"Added");
  assert.equal(p.circuits[2].assignment,"7");
  assert.equal(p.circuits[2].amps,20);
  assert.equal(p.points[1].circuitId,p.circuits[2].id);
  assert.equal(p.points[1].name,"Keep");
  assert.equal(p.points[1].room,"Office");
  assert.equal(p.points[1].id,2);
  assert.equal(p.nextPointId,3);
});

test("room edits leave mapping verification intact and viewer batches do nothing",()=>{
  const a=app(),p=panel();
  a.configure(p);p.points[0].verification=confirmed();
  const batch={organize:true,chosen:new Set([1])};
  a.applyBatch(batch,"Kitchen");
  assert.equal(p.points[0].room,"Kitchen");
  assert.equal(p.points[0].verification.status,"confirmed");
  a.configure(p,[],"viewer");
  const before=JSON.stringify(p);
  a.applyBatch(batch,"Garage");
  a.applyBatch({key:"6",circuit:p.circuits[1],chosen:batch.chosen,added:[]},"");
  assert.equal(JSON.stringify(p),before);
});
