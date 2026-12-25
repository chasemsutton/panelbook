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
  const context = vm.createContext({ document, confirm(message) { prompts.push(message); return true; }, setTimeout, clearTimeout, window: { matchMedia: () => ({ matches: false }) }, ...runtime });
  const source = fs.readFileSync(path.join(__dirname, "../program/app.js"), "utf8");
  assert.ok(source.includes("  init();"));
  vm.runInContext(source.replace("  init();", `
    globalThis.app = {assertPanel, assertVerification, assertProtection, protectionOf, setVerification,
      updateCircuit, updatePoint, convert, renderCircuitDetail, updateDetail, searchFields,
      resolvedProtection, deletePointRecord, deleteCircuitRecord,
      assignCircuit, swapBreakers, undoMove, setRating, setSpaces, totals, newCircuit, commitName,
      saveConfirm, existingItems, undoAdding, newPoint, wordsOf, setLook, colorOf, symbolFor, autoColor, guessFor, breakerActions, pointAt:key=>{selectedKey=key;selected=owner(breakerNumber(key));}, colorAll:on=>{home().autoColors=on;},
      applyBatch, groupRooms, makePoints, matchingPoints, reviewItems, finishMove,
      buildGrid, buildSlot, compareRow, halfSpace, renderFinder,
      wallLines, freeSpot, crossWall, buildingsOf, frameHouse, tieFor, boxAround, boundsOf, cornersOf, insideOutline, shapeWalls, reshape, moveWall, moveCorner, setWallLength, wallLength, snapSpot, dragSpot, anchorOf, markOf, wallWidth, labelSpot, snapCorner, floorOutline,
      assertRooms, assertFloors, setRoom, ICONS, iconOf, editLabel, pointName, numberPoint, hasWords, pointWords, kindOf, changeCircuit, fitFloor, toFloor, addMatch, joinGap, turnRooms, linkedRooms, placeRoom, settleFloor, mergeHomes, planMarkup, tokenRights, danger, wireAlert, wireWords, gaugeOptions, deviceWords, reportLink, changeWithUndo, canUndo,
      homeRooms:()=>workbook.homes[0].rooms, homePanels:()=>workbook.homes[0].panels,
      plans(rooms,floors=[]) { workbook.homes[0].rooms=rooms;workbook.homes[0].floors=floors; },
      testTapSelection(grid,onSelect) {
        selectKey=key=>{selectedKey=key;picked=true;onSelect(key);};
        wireTapSelection(grid);
      },
      reopen(drafts) {
        savedHomes=new Map(workbook.homes.map(h=>[h.id,homeSnapshot(h)]));
        const now=homeSnapshot(workbook.homes[0]);
        for(const [i,change] of drafts.entries()){const mine=JSON.parse(now);change(mine);localStorage.setItem(draftPrefix()+"old"+i,JSON.stringify([{id:workbook.homes[0].id,base:now,mine:JSON.stringify(mine)}]));}
        const taken=takeDrafts();clearTimeout(draftTimer);
        return {taken,attached:state===workbook.homes[0].panels.find(p=>p.id===state.id),unsaved:unsavedEdits(),left:Object.keys(localStorage).filter(key=>!key.endsWith(draftTab)).length};
      },
      sampleBook, touring, api, stores:()=>[localStorage,sessionStorage], signedIn:()=>{currentUser={username:"tester"};},
      connect, disconnect, linkPoint, linkHalf, entryOf, allEntries, entryAt, setups, setupsOf, setupPick, matesOf, pointsOn, nameOn, freshLinks, joinUp, wiresMarkup, spanOf, ceilingOf, counterTop, seenWith, toggleShown, wiresOf, readShown, onBreaker, thingsOn, bestFloor, countKinds, showOnly, checkOnly,
      hide(...kinds) { mapShows.off=new Set(kinds); }, lines(on) { mapShows.lines=on; }, noRedraw() { renderHouse=renderPlan=()=>{}; },
      whyNotMove, withDots, fillSlots, gather, share, takeOut, joinNear, neighborOf, boxesOf, heightOf, boxmates, shapeOf, cellAt, onSide, wallFrame, wallName, wallOrder, wallChoices, wallRun, wallTop, setWallTop, cutWall, mergeWalls, doorLeaves, planSnapshot, restorePlan, follow, sharedWalls, oddities, wallPairs, pairSides, matchTouching, sideWords, layoutFloor, unlike, prune:()=>pruneFloors(), homeFloors:()=>workbook.homes[0].floors, carryOver, strainOf, wallsOf:name=>roomPlan(name).walls, setUnused, unusedAt, makeBlank, printedLabel, joinPins, panel:()=>state, planSnapshot, restorePlan, roomEntries, typeIn:field=>{typingIn=field;},
      testDrag(grid,onMove,onSelect=()=>{},onPreview=()=>{}) {
        selectKey=onSelect; moveTo=onMove; showMovePreview=onPreview; hideMovePreview=()=>onPreview(); wireDrag(grid);
      },
      configure(panel,otherPanels=[],role="owner") {
        state=normalizeRatings(panel);otherPanels.forEach(normalizeRatings);workbook.homes[0].panels=[panel,...otherPanels];workbook.homes[0].role=role;
        workbook.selectedPanelId=panel.id;currentUser={username:"tester",isLocal:false};detailCircuitId=panel.circuits[0]?.id;
      },
      stubRendering(ask=false) {
        if(!ask)reviewAssignment=(warnings,apply)=>{if(confirm(warnings.join(" ")))apply();};
        save=renderPanel=renderTotals=renderNavigation=renderPointRows=renderRows=applyTableSearch=applyRole=renderAll=notify=()=>{};
      }
    };`), context);
  return { ...context.app, document, prompts, cancel:()=>context.confirm=()=>false };
}

test("crowded outlets shrink to dots, and all do once many have to", () => {
  const a = app(), entry = (key, x, y = 0) => ({ key, p: { kind: "outlet" }, c: { assignment: "7" }, at: { x, y } });
  const dots = (entries, scale, marks, pick) => a.withDots(entries, scale, marks, pick).filter(e => e.dot).map(e => e.key + (e.dot === "lit" ? "*" : "")).join();
  const row = [entry("a", 0), entry("b", 4), ...["c", "d", "e", "f", "g", "h"].map((key, i) => entry(key, 100 + i * 60))];
  // Two in one place, with room around them: only those two, until it is seen from far away.
  assert.equal(dots(row, 1, { small: true }), "a,b");
  assert.equal(dots(row, 1.5, { small: true }), "a,b,c,d,e,f,g,h");
  assert.equal(dots(row.slice(2), 1.5, { small: true }), "");
  // Up close the numbers matter more, so it takes most of them.
  assert.equal(dots(row.slice(0, 4), .5), "a,b");
  assert.equal(dots(row.slice(0, 2), .5), "a,b");
  // What is lit up keeps its number and pushes others aside. The one that was tapped always stays whole.
  const pick = { kind: "spot", id: "a", mates: ["a", "c"] };
  assert.equal(dots(row, 1, { small: true }, pick), "b");
  assert.equal(dots(row, 1.5, { small: true }, { ...pick, mates: ["a", "b", "c"] }), "b*,c*");
  assert.equal(a.withDots(row, 1.5, { small: true }, pick).length, row.length);
  // A dot is still easy to hit, and looks filled in only once its breaker is known.
  const [dot] = a.withDots(row, 1.5, { small: true });
  assert.ok(a.markOf(dot, dot.at, 1.5).w < a.markOf(row[0], row[0].at, 1.5).w);
});

test("a redraw leaves the field someone is typing in alone", () => {
  const a = app(), p = panel(), fields = {};
  a.configure(p);
  const row = { dataset: { key: "5" }, classList: { toggle() {} }, querySelector: name => field(name) };
  const field = name => fields[name] ??= { value: "", textContent: "", style: { setProperty() {} }, classList: { toggle() {} }, setAttribute() {}, parentElement: row, querySelector: field };
  const redraw = () => a.fillSlots({ querySelectorAll: () => [row] });
  redraw();
  assert.deepEqual([fields[".slot-name"].value, fields[".slot-amps"].value], ["Kitchen", 20]);
  for (const [name, typed, other, shown] of [[".slot-name", "Kitchen and d", ".slot-amps", 20], [".slot-amps", "1", ".slot-name", "Kitchen"]]) {
    fields[name].value = typed;
    a.typeIn(fields[name]);
    redraw();
    assert.deepEqual([fields[name].value, fields[other].value], [typed, shown]);
  }
  a.typeIn(null);
  redraw();
  assert.deepEqual([fields[".slot-name"].value, fields[".slot-amps"].value], ["Kitchen", 20]);
});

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

function dragHarness(mode="breaker", role="owner", grip=false) {
  const timers=new Map(), handlers={}, options={}, classes=new Set(), ghosts=new Set(), moves=[], selections=[], previews=[];
  let now=0, timerId=0;
  const a=app({
    setTimeout(fn,delay) { const id=++timerId; timers.set(id,{fn,at:now+delay}); return id; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame() { return 1; }, cancelAnimationFrame() {},
    window:{matchMedia:()=>({matches:false}),innerHeight:900,innerWidth:400,addEventListener(type,fn){handlers[type]=fn;}},
  });
  a.configure(panel(),[],role);
  const source={dataset:{key:"5"},querySelector:()=>null,
    classList:{add(...names){names.forEach(n=>classes.add(n));},remove(...names){names.forEach(n=>classes.delete(n));}}};
  source.classList.toggle=()=>{};
  const destination={dataset:{key:"6"},classList:{add(){},remove(){},toggle(){}}};
  // What is held decides what moves: the breaker itself, or the name beside it.
  const target={closest:selector=>selector==="[data-key]"?source:selector===".matches"||selector===".grip"&&!grip||selector===".hardware"&&mode!=="breaker"?null:target,matches:()=>false,setPointerCapture(){}};
  a.document.elementFromPoint=x=>({closest:()=>x>150?destination:source});
  a.document.querySelector=()=>({});
  a.document.addEventListener=(type,fn)=>handlers[type]=fn;
  a.document.createElement=()=>({style:{},offsetWidth:100,remove(){ghosts.delete(this);}});
  a.document.body={append:ghost=>ghosts.add(ghost),classList:{add(){},remove(){}}};
  a.testDrag({addEventListener(type,fn,opts){handlers[type]=fn;options[type]=opts;},removeEventListener(){}},(...args)=>moves.push(args),key=>selections.push(key),(...args)=>previews.push(args));
  return {classes,ghosts,moves,selections,options,previews,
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
    assert.equal(h.classes.has("dragging"),false);
    h.advance(1);
    assert.equal(h.classes.has("dragging"),true);
    assert.equal(h.ghosts.size,1);
    h.fire("pointermove",{clientX:200,pointerType});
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

test("the drag handle needs a shorter hold on a phone and none with a mouse, and a tap does nothing",()=>{
  let h=dragHarness("circuit","owner",true);
  h.fire("pointerdown",{pointerType:"touch"});h.advance(249);assert.equal(h.ghosts.size,0);
  h.advance(1);assert.equal(h.ghosts.size,1);
  h.fire("pointerup",{clientX:200,pointerType:"touch"});
  assert.deepEqual(h.moves,[["5","6","circuit"]]);
  h=dragHarness("circuit","owner",true);
  h.fire("pointerdown",{pointerType:"mouse"});h.advance(1000);assert.equal(h.ghosts.size,0);
  h.fire("pointermove",{clientX:103,pointerType:"mouse"});assert.equal(h.ghosts.size,0);
  h.fire("pointermove",{clientX:105,pointerType:"mouse"});assert.equal(h.ghosts.size,1);
  h.fire("pointerup",{clientX:200,pointerType:"mouse"});assert.equal(h.moves.length,1);
  h=dragHarness("circuit","owner",true);
  h.fire("pointerdown",{pointerType:"mouse"});h.fire("pointerup",{pointerType:"mouse"});
  assert.deepEqual([h.moves.length,h.selections.length,h.ghosts.size],[0,0,0]);
});

test("a drag explains why something can't go on a position",()=>{
  const a=app(),p=panel();p.types={9:"double"};
  p.circuits.push({id:3,name:"Range",assignment:"9/11",voltage:240,amps:40,gauge:"8",labelMode:"circuits"});
  a.configure(p);
  assert.equal(a.whyNotMove("5","6","circuit"),"");
  assert.equal(a.whyNotMove("5","9/11","circuit"),"Needs a 120 V breaker");
  assert.equal(a.whyNotMove("9/11","6","circuit"),"Needs a 240 V breaker");
  assert.equal(a.whyNotMove("7","6","circuit"),"No circuit here to move");
  assert.equal(a.whyNotMove("9/11","6","breaker"),"");
  assert.equal(a.whyNotMove("9/11","24","breaker"),"Not enough room to swap here");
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
  // Holding lifts it without changing what is selected.
  assert.deepEqual([h.ghosts.size,h.selections.length],[1,0]);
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
    const hardware={closest:selector=>selector==="[data-key]"?row:null,matches:()=>false};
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
    field.readOnly=false;
    const beside={closest:selector=>selector==="[data-key]"?row:selector.includes(".num")?beside:null,matches:()=>false};
    fire("pointerdown",beside);fire("click",beside);
    assert.equal(focuses,1,"the number and the lines never open a field");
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
  assert.match(html, /On the breaker \(5\)/);
  assert.match(html, /Somewhere else/);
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

test("confirming goes by what lost power, and an outlet can have its own reset button", () => {
  const a = app(), p = panel(), c = p.circuits[0];
  p.points.push({ id: 2, circuitId: 1, name: "Island outlet", location: "" });
  p.nextPointId = 3;
  a.configure(p); a.stubRendering();
  const tap = (attribute, dataset, rest) => a.updateDetail({ dataset, hasAttribute: name => name === attribute, ...rest });
  const status = () => [c, ...p.points].map(record => record.verification?.status || "unverified");
  a.saveConfirm(c, new Set([2]));
  assert.deepEqual(status(), ["confirmed", "unverified", "confirmed"], "one that went dark says the breaker is right too");
  a.saveConfirm(c, new Set([1, 2]));
  assert.deepEqual(status(), ["confirmed", "confirmed", "confirmed"]);
  p.points[0].verification.status = "needs-recheck";
  a.saveConfirm(c, new Set([2]));
  assert.deepEqual(status(), ["confirmed", "needs-recheck", "confirmed"], "one that kept its power still needs a look");
  p.points[0].verification = undefined;
  a.saveConfirm(c, new Set());
  assert.deepEqual(status(), ["unverified", "unverified", "unverified"]);
  c.assignment = "";
  a.saveConfirm(c, new Set([1]));
  assert.deepEqual(status(), ["unverified", "unverified", "unverified"], "without a breaker there is nothing to turn off");
  c.assignment = "5";
  tap("data-own-reset", {}, { value: "2" });
  assert.deepEqual([p.points[1].protection.type, p.points[1].protection.deviceKind, p.points[1].protection.devicePointId], ["gfci", "point", 2]);
  a.renderCircuitDetail();
  const html = a.document.getElementById("circuitDetailBody").innerHTML;
  assert.match(html, /1 outlet has its own/);
  assert.match(html, /GFCI · Reset at Island outlet/);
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

// Values made inside the app's own context compare by content only.
const roomOf = (a,id,w,h,shape="box") => ({id,name:"Room "+id,walls:a.shapeWalls(shape,w,h),doors:[],counters:[]});
const cornerList = room => room.walls.map(w=>[w.x1,w.y1]);

test("moving a wall stretches the walls it joins and carries its door and outlets", () => {
  const a = app(), room = roomOf(a,1,144,120);
  room.doors.push({id:1,wall:2,at:60,width:32,flip:0},{id:2,wall:1,at:30,width:30,flip:0});
  const onWall = {spot:{x:144,y:24}}, onTop = {spot:{x:96,y:0}}, inside = {spot:{x:60,y:60}};
  assert.equal(a.reshape(room,[onWall,onTop,inside],()=>a.moveWall(room,room.walls[1],24,18)),true);
  assert.deepEqual(plain(cornerList(room)),[[0,0],[168,0],[168,120],[0,120]],"a joined wall only moves across itself");
  assert.deepEqual(plain([onWall.spot,onTop.spot,inside.spot]),[{x:168,y:24},{x:96,y:0},{x:60,y:60}]);
  assert.deepEqual(plain(room.doors.map(d=>[d.wall,d.at])),[[2,60],[1,30]]);
  const before = plain(room);
  assert.equal(a.reshape(room,[],()=>a.moveWall(room,room.walls[1],-168,0)),false,"a wall cannot collapse the room");
  assert.deepEqual(plain(room),before);
});

test("typing a wall length keeps corners square and moving a corner keeps the room closed", () => {
  const a = app(), room = roomOf(a,1,144,120);
  a.reshape(room,[],()=>a.setWallLength(room,room.walls[0],150));
  assert.deepEqual(plain(cornerList(room)),[[0,0],[150,0],[150,120],[0,120]]);
  a.reshape(room,[],()=>a.moveCorner(room,room.walls[0],1,{x:160,y:-12}));
  assert.deepEqual(plain(cornerList(room)),[[0,-12],[160,-12],[160,120],[0,120]]);
  const ell = roomOf(a,2,200,180,"ell");
  assert.equal(a.floorOutline(ell).length,7);
  assert.equal(a.floorOutline({...ell,walls:ell.walls.slice(1)}).length,0,"an open room has no floor");
});

test("outlets snap to nearby walls and wall ends snap to corners", () => {
  const a = app(), room = roomOf(a,1,144,120);
  assert.deepEqual(plain(a.snapSpot(room,{x:50,y:7},14)),{x:51,y:0});
  assert.deepEqual(plain(a.snapSpot(room,{x:70,y:58},14)),{x:72,y:60});
  assert.deepEqual(plain(a.snapCorner(room,{x:140,y:115},14)),{x:144,y:120});
  assert.deepEqual(plain(a.snapCorner(room,{x:80,y:61},14,{x:0,y:54})),{x:78,y:54},"nearly level walls are drawn level");
});

test("the edge of an outlet stays on its wall at every zoom", () => {
  const a = app(), room = roomOf(a,1,144,120), e = {p:{kind:"outlet"},c:{assignment:"13/15"}};
  for (const scale of [.1,.5,1,3]) for (const [x,y,edge] of [[60,0,m=>m.y-m.h/2*m.size],[60,120,m=>120-m.y-m.h/2*m.size],[0,50,m=>m.x-m.w/2*m.size],[144,50,m=>144-m.x-m.w/2*m.size]])
    assert.ok(Math.abs(edge(a.markOf(e,a.anchorOf(room,{x,y}),scale))-a.wallWidth(scale)/2)<.001,`${x},${y} at ${scale}`);
  const free = a.markOf(e,a.anchorOf(room,{x:70,y:60}),1);
  assert.deepEqual([free.x,free.y],[70,60],"away from walls it is centred on its place");
});

test("an outlet in a wall inside the room keeps the side it is on", () => {
  const a = app(), room = roomOf(a,1,144,120), e = {p:{kind:"outlet"}};
  room.walls.push({id:5,x1:60,y1:0,x2:60,y2:80});
  const west = a.snapSpot(room,{x:52,y:30},14), east = a.snapSpot(room,{x:68,y:30},14);
  assert.deepEqual(plain([west,east]),[{x:60,y:30,face:"west"},{x:60,y:30,face:"east"}]);
  assert.ok(a.markOf(e,a.anchorOf(room,west),1).x<60 && a.markOf(e,a.anchorOf(room,east),1).x>60);
  assert.equal(a.snapSpot(room,{x:4,y:50},14).face,undefined,"inside is the usual side of an outer wall");
  const p = {spot:{...west}};
  a.reshape(room,[p],()=>a.moveWall(room,room.walls[4],12,0));
  assert.deepEqual(plain(p.spot),{x:72,y:30,face:"west"},"it goes along when the wall moves");
  assert.throws(()=>a.assertPanel({...panel(),points:[{...panel().points[0],room:"A",spot:{x:1,y:2,face:"up"}}]}),/position/);
  assert.deepEqual(plain(a.assertPanel({...panel(),points:[{...panel().points[0],room:"A",spot:{x:1,y:2,face:"east"}}]}).points[0].spot),{x:1,y:2,face:"east"});
});

test("dragging an outlet slides it along its wall until it is pulled away", () => {
  const a = app(), room = roomOf(a,1,144,120), e = {p:{kind:"outlet"}}, start = a.anchorOf(room,{x:60,y:0}), mark = a.markOf(e,start,1);
  const by = (x,y) => plain(a.dragSpot(room,mark,start,{x,y},1));
  assert.deepEqual(by(20,6),{x:81,y:0},"a wobble keeps it on the wall");
  assert.deepEqual(by(-54,0),{x:6,y:0},"it can go right up to the corner");
  assert.deepEqual(by(0,45),{x:60,y:60},"pulled away it stands free");
  assert.deepEqual(by(75,40),{x:144,y:57},"and lands on another wall when its edge gets there");
});

test("an outlet can be on the outside of an outer wall", () => {
  const a = app(), room = roomOf(a,1,144,120), e = {p:{kind:"outlet"}};
  const inside = a.snapSpot(room,{x:140,y:60},14), out = a.snapSpot(room,{x:152,y:60},14);
  assert.deepEqual(plain([inside,out]),[{x:144,y:60},{x:144,y:60,face:"east"}]);
  assert.equal(a.anchorOf(room,out).outside,true);
  assert.ok(a.markOf(e,a.anchorOf(room,out),1).x>144 && a.markOf(e,a.anchorOf(room,inside),1).x<144);
  assert.deepEqual(plain([a.crossWall(room,inside),a.crossWall(room,out)]),[out,inside].map(plain),"a button puts it on the other side");
  // Dragging has to go clearly past the wall, and then it keeps that side while it slides.
  const at = spot => { const anchor=a.anchorOf(room,spot);return [a.markOf(e,anchor,1),anchor]; };
  const [mark,anchor] = at(inside), past = 144-mark.x;
  assert.equal(a.dragSpot(room,mark,anchor,{x:past+3,y:0},1).face,undefined);
  assert.equal(a.dragSpot(room,mark,anchor,{x:past+9,y:0},1).face,"east");
  assert.deepEqual(plain(a.dragSpot(room,...at(out),{x:5,y:21},1)),{x:144,y:81,face:"east"});
  const p = {spot:{...out}};
  a.reshape(room,[p],()=>a.moveWall(room,room.walls[1],12,0));
  assert.deepEqual(plain(p.spot),{x:156,y:60,face:"east"},"it goes along when the wall moves");
});

// A home with one 12 by 10 foot room and these devices in it: [kind, x, y, more].
function furnished(a, devices, change = () => {}) {
  const room = { ...roomOf(a, 1, 144, 120), name: "Den", doors: [], counters: [] };
  change(room);
  const points = devices.map(([kind, x, y, more = {}], i) => ({ id: i + 1, circuitId: null, name: "", kind, number: i + 1, room: "Den", location: "", spot: { x, y }, verification: a.assertVerification({}, false), protection: null, ...more }));
  a.configure({ ...panel(), points, nextPointId: points.length + 1 });
  a.plans([room]);
  return { room, entries: () => a.roomEntries("Den"), key: i => a.roomEntries("Den").find(e => e.p.id === i) };
}

test("devices share a gang box in order, or sit one above the other", () => {
  const a = app(), at = { id: 9 };
  const { room, entries } = furnished(a, [["switch", 60, 0, { box: { ...at, place: 1 } }], ["switch", 60, 0, { box: { ...at, place: 0 } }], ["outlet", 60, 0], ["outlet", 100, 0], ["light", 72, 60]]);
  const units = a.gather(room, entries());
  assert.equal(units.length, 3);
  const [pair] = units.filter(e => e.rows);
  assert.deepEqual(plain(pair.rows.map(row => row.map(e => e.p.id))), [[2, 1], [3]], "the box on top, then the outlet below it");
  // Seen from the front, left to right turns around on the walls across from it.
  const order = (x, y) => { const spot = { x, y }, row = [["switch", 1], ["outlet", 2]].map(([kind, id]) => ({ p: { id, kind, spot } })), mark = a.markOf({ rows: [row] }, a.anchorOf(room, spot), 1); return [mark.w > mark.h, mark.cells.map(c => c.e.p.id).join()]; };
  assert.deepEqual(plain([order(60, 0), order(60, 120), order(144, 60), order(0, 60)]), [[true, "1,2"], [true, "2,1"], [false, "1,2"], [false, "2,1"]]);
  // A tap picks the one that was tapped, in the box and in the row below it.
  const mark = a.markOf(pair, pair.at, .5), hit = (dx, dy) => a.cellAt(pair, mark, { x: mark.x + dx * .5, y: mark.y + dy * .5 }).e.p.id;
  assert.deepEqual([hit(-12, -10), hit(12, -10), hit(0, 10)], [2, 1, 3]);
  assert.equal(a.cellAt(pair, mark, { x: mark.x + 100, y: mark.y }).missed > 30, true);
});

test("dropping a device on another one shares its box, or puts it above or below", () => {
  const a = app(), { room, entries, key } = furnished(a, [["switch", 60, 0], ["switch", 30, 0], ["outlet", 100, 0], ["light", 20, 0], ["switch", 60, 120]]);
  const drop = (id, x, y = 0) => { for (const e of a.boxmates(key(id))) e.p.spot = { x, y }; return a.joinNear(room, a.boxmates(key(id)), entries(), .5); };
  assert.equal(drop(2, 72), "", "a foot away it stays on its own");
  assert.equal(drop(2, 57), "Let go to share a box");
  assert.deepEqual(plain(a.boxmates(key(1)).map(e => e.p.id)), [2, 1], "from the left, it goes on the left");
  assert.deepEqual(plain(key(2).p.spot), { x: 60, y: 0 });
  assert.equal(drop(3, 63), "Let go to put it below");
  assert.deepEqual(plain([key(3).p.spot, !!key(3).p.box]), [{ x: 60, y: 0 }, false]);
  assert.equal(drop(4, 60), "Let go to put it above", "a light goes in no box");
  assert.equal(drop(5, 60, 120), "", "the wall across the room is somewhere else");
  // Dragging a box takes all of it along, and undo puts everything back.
  const before = a.planSnapshot("Den");
  assert.equal(drop(1, 20), "");
  assert.deepEqual(plain([key(1).p.spot, key(2).p.spot]), [{ x: 20, y: 0 }, { x: 20, y: 0 }]);
  a.restorePlan(before);
  assert.deepEqual(plain([key(1).p.spot, key(2).p.box]), [{ x: 60, y: 0 }, plain(before.spots.find(([k]) => k === key(2).key)[1].box)]);
  // Out of the box again, clear of the one that stays. That one has no box any more.
  a.takeOut(room, key(2), 20);
  assert.deepEqual([key(2).p.spot.y, !!key(2).p.box, !!key(1).p.box], [0, false, false]);
  assert.ok(key(2).p.spot.x <= 40);
  // Moving to another room leaves the box as well as the place.
  a.share([key(2)], [key(1)], 0);
  a.setRoom(key(2).p, "Hall");
  assert.equal(entries().length, 4);
  assert.equal(a.boxmates(key(1)).length, 1);
});

test("heights are the usual ones until someone enters them", () => {
  const counter = room => room.counters.push({ id: 1, x: 60, y: 0, w: 84, h: 25 });
  const a = app(), { room, entries, key } = furnished(a, [["outlet", 20, 0], ["switch", 40, 0], ["outlet", 100, 0], ["light", 50, 0], ["outlet", 100, 0, { spot: { x: 100, y: 0, face: "north" } }], ["outlet", 20, 0, { height: 40 }]], counter);
  const high = id => a.heightOf(room, a.boxmates(key(id)));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(high), [16, 48, 44, 72, 16, 40], "above a counter it is higher, but not behind that wall");
  // One next to it can share its box, unless both heights are known and differ.
  assert.equal(a.neighborOf(room, [key(1)], entries()).row[0].p.id, 6);
  key(1).p.height = 16;
  assert.equal(a.neighborOf(room, [key(1)], entries()), null);
  delete key(1).p.height;
  a.share([key(1)], [key(6)], 0);
  assert.deepEqual([key(1).p.height, key(6).p.height], [40, 40], "a box has one height");
  for (const bad of [{ height: 0 }, { height: 1.5 }, { height: "16" }, { box: { id: 1 } }, { box: { id: 1, place: 6 } }, { box: 3 }])
    assert.throws(() => a.assertPanel({ ...panel(), points: [{ ...panel().points[0], room: "Den", spot: { x: 1, y: 2 }, ...bad }] }), /height|gang/);
  const kept = a.assertPanel({ ...panel(), points: [{ ...panel().points[0], room: "Den", spot: { x: 1, y: 2 }, height: 44, box: { id: 5, place: 2, junk: 1 } }] }).points[0];
  assert.deepEqual(plain([kept.height, kept.box]), [44, { id: 5, place: 2 }]);
  assert.equal(a.assertPanel({ ...panel(), points: [{ ...panel().points[0], room: "Den", height: 44, box: { id: 5, place: 2 } }] }).points[0].box, undefined, "off the plan there is no box");
});

// Outlet 1 on Kitchen (5), switch 2 without a breaker, light 3 on Lights (6), light 4 without one, switch 5 on Lights, all in one room.
function wired(a) {
  const p = { ...panel(), nextPointId: 6, points: [["outlet", 1], ["switch", null], ["light", 2], ["light", null], ["switch", 2]].map(([kind, circuitId], i) =>
    ({ id: i + 1, kind, circuitId, name: "", number: i + 1, room: "Den", location: "", spot: { x: 20 * i, y: 0 } })) };
  a.configure(p);
  a.stubRendering();
  return { p, e: id => a.entryAt("1:" + id), point: id => p.points.find(o => o.id === id) };
}

test("linking a switch fills in a missing breaker, and points out two that differ", () => {
  const a = app(), { e, point } = wired(a);
  assert.deepEqual([plain(a.setups()), a.setupsOf("1:2").length], [[], 0]);
  assert.match(a.connect(e(2), e(3)).note, /Switch 2 is on breaker 6 now, like Light 3\./);
  assert.equal(point(2).circuitId, 2);
  assert.match(a.connect(e(2), e(4)).note, /Light 4 is on breaker 6 now, like its switch\./);
  assert.equal(point(4).circuitId, 2);
  // Both known but different: nothing changes.
  assert.match(a.connect(e(2), e(1)).note, /Outlet 1 is on breaker 5, but its switch is on breaker 6\. One of them is probably wrong\./);
  assert.equal(point(1).circuitId, 1);
  // A second switch for one light makes that a setup of its own, and either switch belongs to it.
  assert.equal(a.connect(e(5), e(3)).note, "");
  const all = plain(a.setups());
  assert.deepEqual(all.map(s => [s.switches.sort(), s.loads.map(l => l.key)]), [[["1:2"], ["1:1", "1:4"]], [["1:2", "1:5"], ["1:3"]]]);
  assert.deepEqual([a.setupsOf("1:2").length, a.setupsOf("1:5").length, a.setupsOf("1:4").length], [2, 1, 1]);
  // Showing one lights up all of it. While choosing, the other switches step back.
  assert.deepEqual(plain(a.setupPick({ key: "1:5" })).mates, ["1:2", "1:3"]);
  const choosing = a.setupPick({ key: "1:5", choose: true });
  assert.deepEqual([plain(choosing.mates), [...choosing.fade]], [["1:3"], ["1:2"]]);
  a.disconnect(e(5), e(3));
  a.disconnect(e(2), e(3));
  assert.equal(point(3).switches, undefined);
  // A switch that is deleted, or turns into something else, no longer counts.
  a.deletePointRecord(point(2));
  assert.deepEqual(plain(a.setups()), []);
  assert.equal(e(4).by, undefined);
});

test("a switch can turn on one half of an outlet, which then has a breaker of its own", () => {
  const a = app(), { p, e, point } = wired(a);
  const { note, keep } = a.connect(e(5), e(1), "bottom");
  assert.match(note, /The bottom half is on breaker 6 now, like its switch\./);
  assert.deepEqual(plain(keep), { words: "Keep it on 5", id: 1 });
  assert.deepEqual([point(1).circuitId, point(1).switches, point(1).bottom.circuitId, point(1).bottom.switches.length], [1, undefined, 2, 1]);
  assert.deepEqual([e(1).c.id, e(1).half.c.id, e(1).by], [1, 2, undefined]);
  // Both circuits have it, each with the half that is on it.
  assert.deepEqual([a.pointsOn(1).map(o => o.id), a.pointsOn(2).map(o => o.id)], [[1], [1, 3, 5]]);
  assert.match(a.nameOn(point(1), 1), /top half/i);
  assert.match(a.nameOn(point(1), 2), /bottom half/i);
  const { mates, part } = a.matesOf(e(3), "", a.allEntries());
  assert.deepEqual([plain(mates), plain(part)], [["1:1", "1:5"], { "1:1": "bottom" }]);
  // Kept on its own breaker it is still switched. The rest of the outlet moves without it only if they differ.
  a.linkHalf(point(1), "bottom", 1);
  assert.equal(point(1).bottom.circuitId, 1);
  a.linkPoint(point(1), 2);
  assert.deepEqual([point(1).circuitId, point(1).bottom.circuitId], [2, 2]);
  a.linkHalf(point(1), "top", 1);
  assert.deepEqual([point(1).circuitId, point(1).bottom.circuitId], [1, 2]);
  // Two halves alike are one outlet.
  a.connect(e(5), e(1), "top");
  assert.equal(point(1).bottom, undefined, "both switched, and on one breaker");
  a.linkHalf(point(1), "bottom", 1);
  a.disconnect(e(5), e(1));
  assert.deepEqual(plain([point(1).circuitId, point(1).switches ?? null, point(1).bottom]), [2, null, { circuitId: 1 }], "taking the switch off leaves the breakers");
  point(1).verification = confirmed();
  a.deleteCircuitRecord(p.circuits[0]);
  assert.deepEqual([point(1).circuitId, point(1).bottom.circuitId, point(1).verification.status === "confirmed"], [2, null, false]);
  assert.ok(a.reviewItems(p).some(item => /bottom half/i.test(JSON.stringify(plain(item)))));
});

test("switch links are checked, and stay apart when a panel is copied", () => {
  const a = app(), base = panel(), point = more => a.assertPanel({ ...base, points: [{ ...base.points[0], ...more }] }).points[0];
  assert.deepEqual(plain([point({ link: 9, kind: "switch" }).link, point({ switches: [4, 4, 5] }).switches, point({ bottom: { circuitId: 2, switches: [4], junk: 1 } }).bottom]), [9, [4, 5], { circuitId: 2, switches: [4] }]);
  assert.deepEqual(plain([point({ switches: [] }).switches ?? null, point({ bottom: { circuitId: 99 } }).bottom]), [null, { circuitId: null }]);
  for (const bad of [{ link: 0 }, { link: "9" }, { switches: 4 }, { switches: ["4"] }, { switches: Array.from({ length: 13 }, (_, i) => i + 1) }, { bottom: 3 }, { bottom: { circuitId: "1" } }, { bottom: { circuitId: 1, switches: [0] } }])
    assert.throws(() => point(bad), /switch link|lower half/);
  const copy = { points: [{ id: 1, link: 9, box: { id: 3, place: 0 } }, { id: 2, switches: [9], box: { id: 3, place: 1 }, bottom: { circuitId: null, switches: [9, 12] } }] };
  const fresh = plain(a.freshLinks(structuredClone(copy), [{ points: [{ id: 1, link: 9, box: { id: 3, place: 0 } }] }])).points;
  assert.notEqual(fresh[0].link, 9);
  assert.deepEqual([fresh[1].switches, fresh[1].bottom.switches, fresh[0].box.id === fresh[1].box.id, fresh[0].box.id === 3], [[fresh[0].link], [fresh[0].link, 12], true, false]);
  assert.deepEqual(plain(a.freshLinks(structuredClone(copy), [])), copy, "nothing changes when no other panel uses them");
});

test("lights are round, two halves have two numbers, and whatever is hidden stays hidden", () => {
  const a = app(), { e, point } = wired(a), at = { x: 0, y: 0 };
  const lamp = a.markOf(e(3), at, 1), bare = a.markOf(e(4), at, 1);
  assert.ok(lamp.lamp && bare.lamp && bare.h < lamp.h, "the number below a light only takes room once there is one");
  assert.equal(a.markOf(e(1), at, 1).lamp, undefined);
  assert.equal(a.cellAt(e(1), a.markOf(e(1), at, 1), { x: 0, y: -9 }).half, undefined);
  a.linkHalf(point(1), "bottom", 2);
  const split = a.markOf(e(1), at, 1);
  assert.deepEqual([a.cellAt(e(1), split, { x: 0, y: -9 }).half, a.cellAt(e(1), split, { x: 0, y: 9 }).half, split.h], ["top", "bottom", a.markOf(e(3 - 2), at, 1).h]);
  // From the front, a box for two is about as wide as it is high, like a real one.
  const front = a.shapeOf({ rows: [[e(2), e(5)]], front: true });
  assert.ok(Math.abs(front.w / front.h - 1) < .1 && front.cells[0].w < front.h * .6);
  // A kind that is off is left out, except for what was picked, and what belongs to a setup that is shown.
  a.hide("light");
  assert.deepEqual([a.seenWith(null)(e(3)), a.seenWith(null)(e(1)), a.seenWith({ id: "1:3" })(e(3)), a.seenWith({ id: "1:5", mates: ["1:3"] })(e(3)), a.seenWith({ id: "1:5", mates: ["1:3"] }, true)(e(3))], [false, true, true, false, true]);
  a.hide();
  // Lines are off until someone wants them, or shows one setup.
  a.connect(e(5), e(3));
  a.connect(e(2), e(4));
  assert.deepEqual([a.wiresOf({}, "1:5").length, plain(a.wiresOf({ wiring: {} }, "1:5")).map(w => [w.switches, w.on])], [0, [[["1:5"], true]]]);
  a.lines(true);
  assert.deepEqual(plain(a.wiresOf({}, "")).map(w => [!!w.on, !!w.dim]), [[false, false], [false, false]]);
  assert.deepEqual(plain(a.wiresOf({}, "1:5")).map(w => [!!w.on, !!w.dim]).sort(), [[false, true], [true, false]]);
  // One line joins them all, without going back to the switch each time.
  assert.equal(a.joinUp([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }]), "M0 0Q5 1.3 10 0M10 0Q15 1.3 20 0");
});

test("a map can show one breaker only, with the outlets that are half on it", () => {
  const a = app(), { e, point } = wired(a), only = { panel: 1, circuit: 1 }, other = { panel: 1, circuit: 2 };
  const keys = entries => plain(entries.map(entry => entry.p.id));
  a.noRedraw();
  a.linkHalf(point(1), "bottom", 2);
  const all = a.allEntries(), on = one => keys(all.filter(entry => a.onBreaker(entry, one)));
  assert.ok(on(only).includes(1) && on(other).includes(1), "an outlet that is half on a breaker belongs to both");
  assert.deepEqual([keys(a.thingsOn(only)), keys(a.thingsOn(other))], [on(only), on(other)]);
  assert.deepEqual([keys(a.thingsOn({ panel: 99, circuit: 1 })), a.bestFloor(only)], [[], null], "without a plan of the house there is no floor to go to");
  assert.equal(a.countKinds([{ kind: "light" }, { kind: "switch" }, { kind: "light" }, { kind: "outlet" }]), "1 outlet, 1 switch, 2 lights");
  // Kinds that were off come back, so the whole breaker shows. What isn't on it doesn't, also when it is picked.
  a.hide("outlet", "switch", "light", "other");
  const view = { pick: null };
  a.showOnly(view, other);
  assert.deepEqual(keys(all.filter(a.seenWith(null))), on(other));
  const off = all.find(entry => !a.onBreaker(entry, other));
  assert.equal(a.seenWith({ id: off.key })(off), false);
  assert.equal(a.seenWith({ id: off.key, mates: [] }, true)(off), true, "what a switch controls can be on any breaker");
  a.hide();
  a.showOnly(view, null);
  assert.deepEqual(keys(all.filter(a.seenWith(null))), keys(all));
});

test("what is shown on the map lasts for the session", () => {
  const kept = new Map(), sessionStorage = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) }, a = app({ sessionStorage });
  wired(a);
  a.noRedraw();
  const view = { pick: { key: "1:3" } };
  a.toggleShown("light", view);
  a.toggleShown("lines", view);
  assert.equal(view.pick, null, "what was picked goes with its kind");
  const again = app({ sessionStorage }), { e } = wired(again);
  again.readShown();
  assert.deepEqual([again.seenWith(null)(e(3)), again.seenWith(null)(e(1))], [false, true]);
  for (const broken of ["{", "7", '{"off":["walls"],"lines":"yes"}']) {
    kept.set("panelbook.map", broken);
    again.readShown();
    assert.equal(again.seenWith(null)(e(1)), true);
  }
});

test("windows, doors, counters and ceilings have the usual height until someone changes it", () => {
  const a = app(), walls = [{ id: 1, x1: 0, y1: 0, x2: 144, y2: 0 }], door = { id: 1, wall: 1, at: 40, width: 30, flip: 0 }, window = { ...door, kind: "window" };
  assert.deepEqual(plain([a.spanOf(door), a.spanOf(window), a.ceilingOf({}), a.counterTop({})]), [{ bottom: 0, top: 80 }, { bottom: 36, top: 80 }, 96, 36]);
  assert.deepEqual(plain([a.spanOf({ ...door, top: 84 }), a.spanOf({ ...window, bottom: 0, top: 90 }), a.spanOf({ ...window, bottom: 78 })]), [{ bottom: 0, top: 84 }, { bottom: 0, top: 90 }, { bottom: 78, top: 84 }]);
  assert.deepEqual(plain([a.spanOf({ ...door, open: true }), a.spanOf({ ...door, open: true }, 48), a.spanOf({ ...door, open: true, top: 84 })]).map(s => s.top), [96, 48, 84], "an opening goes all the way up");
  const room = { id: 1, name: "Den", walls, doors: [{ ...window, top: 90, bottom: 0 }], counters: [{ id: 1, x: 60, y: 0, w: 84, h: 25, top: 42 }], ceiling: 120 };
  assert.deepEqual(plain(a.assertRooms([{ ...room, junk: 1 }])), [room]);
  for (const bad of [{ ceiling: 0 }, { ceiling: 300 }, { doors: [{ ...window, bottom: -1 }] }, { doors: [{ ...door, top: 1.5 }] }, { counters: [{ ...room.counters[0], top: "36" }] }])
    assert.throws(() => a.assertRooms([{ ...room, ...bad }]), /room plan|height/i, JSON.stringify(bad));
  // An outlet above a counter goes up with it.
  const { room: den, key } = furnished(a, [["outlet", 100, 0]], r => r.counters.push({ id: 1, x: 60, y: 0, w: 84, h: 25, top: 42 }));
  assert.equal(a.heightOf(den, [key(1)]), 50);
});

test("a half wall has a height of its own, and walls in a straight line are one wall in parts", () => {
  const a = app(), line = (id, x1, y1, x2, y2, more) => ({ id, x1, y1, x2, y2, ...more });
  const walls = [line(1, 0, 0, 60, 0), line(2, 144, 0, 60, 0, { top: 42 }), line(3, 144, 0, 144, 120), line(4, 144, 120, 0, 120), line(5, 0, 120, 0, 0), line(6, 72, 120, 72, 60, { top: 36 }), line(7, 72, 60, 72, 30)];
  const room = { id: 1, name: "Den", walls, doors: [], counters: [], ceiling: 108 };
  assert.deepEqual(plain(a.assertRooms([room])), [room]);
  for (const top of [0, 241, 40.5, "42"]) assert.throws(() => a.assertRooms([{ ...room, walls: [{ ...walls[0], top }] }]), /height/i);
  a.plans([room]);
  assert.deepEqual([1, 2, 6, 7].map(id => a.wallTop(room, walls.find(w => w.id === id))), [108, 42, 36, 108]);
  assert.equal(a.wallTop({ ceiling: 40 }, walls[1]), 40, "never above the ceiling");
  const run = id => { const { wall, run } = a.wallRun(room, walls.find(w => w.id === id)); return [run.map(w => w.id), Math.round(a.wallFrame(room, wall, false).length)]; };
  assert.deepEqual(plain([1, 2, 3, 6, 7].map(run)), [[[1, 2], 144], [[2, 1], 144], [[3], 120], [[6, 7], 90], [[6, 7], 90]]);
  assert.deepEqual(plain(a.wallOrder(room).map(w => w.id)), [1, 3, 4, 5, 6], "each straight run once");
  assert.deepEqual([6, 7, 1].map(id => a.wallName(room, walls.find(w => w.id === id))), ["Half wall", "Inside wall", "North wall"]);
  // Without a measured height, things stay below the top.
  const spot = (x, y) => [{ p: { kind: "switch", spot: { x, y } } }];
  assert.deepEqual([a.heightOf(room, spot(30, 0)), a.heightOf(room, spot(100, 0)), a.heightOf(room, spot(72, 90))], [48, 32, 26]);
});

test("a wall can be split and joined again without moving anything on it", () => {
  const a = app(), den = roomOf(a, 1, 144, 120), porch = { ...roomOf(a, 2, 144, 100), name: "Porch", doors: [], counters: [] }, door = (id, at) => ({ id, wall: 1, at, width: 30, flip: 0 });
  Object.assign(den, { name: "Den", doors: [door(1, 30), door(2, 110)], counters: [] });
  const floor = { id: 1, name: "1st floor", rooms: [{ room: 1, x: 0, y: 0, turn: 0 }, { room: 2, x: 0, y: -110, turn: 0 }], joins: [{ id: 1, kind: "wall", a: 1, aw: 1, ae: 0, b: 2, bw: 3, be: 0 }] };
  a.plans([den, porch], [floor]);
  const before = plain([den, porch, floor]), fits = plain([...a.fitFloor(floor)]), north = den.walls[0], south = porch.walls[2];
  const added = a.cutWall(den, north, 60), lower = a.cutWall(porch, south, 84);
  assert.deepEqual(plain(den.walls.map(w => [w.id, w.x1, w.x2])).slice(0, 2), [[1, 0, 60], [5, 60, 144]]);
  assert.deepEqual(plain(den.doors.map(d => [d.wall, d.at])), [[1, 30], [5, 50]]);
  assert.deepEqual([a.floorOutline(den).length, a.wallOrder(den).length], [6, 4], "still one closed room, seen as four walls");
  assert.deepEqual(plain([...a.fitFloor(floor)]), fits, "the rooms stay where they were");
  // Each part has its own height, in both rooms.
  a.setWallTop({ room: porch }, lower, 42);
  assert.deepEqual([lower.top, south.top], [80, undefined], "only as low as the door in that part of the other room");
  delete lower.top;
  // The parts move together, and the place where they meet slides along the wall.
  a.reshape(den, [], () => a.moveWall(den, added, 3, 12));
  assert.deepEqual(plain(den.walls.slice(0, 2).map(w => [w.y1, w.y2])), [[12, 12], [12, 12]]);
  a.reshape(den, [], () => a.moveWall(den, north, 0, -12));
  a.reshape(den, [], () => a.moveCorner(den, north, 1, { x: 72, y: 5 }));
  assert.deepEqual([north.x2, added.x1, north.y2], [72, 72, 0]);
  a.reshape(den, [], () => a.moveCorner(den, added, 0, { x: 60, y: 0 }));
  a.mergeWalls(den, added, north); a.mergeWalls(porch, south, lower);
  const back = plain([den, porch, floor]);
  assert.deepEqual(back[0].walls.map(w => [w.x1, w.x2]).filter(([p, q]) => Math.abs(p - q) === 144)[0], [0, 144]);
  assert.deepEqual(back[0].doors.map(d => d.at), before[0].doors.map(d => d.at));
  assert.deepEqual(back[1].walls, before[1].walls);
  assert.deepEqual(back[2].joins, [{ ...before[2].joins[0], aw: 5 }], "matched as a whole wall again");
});

test("a spare or a blank space is no longer empty, and moves with its breaker", () => {
  const a = app(), circuit = (id, assignment) => ({ ...a.newCircuit("Circuit " + id, assignment), id, assignment }), panel = { id: 1, name: "Main", kind: "main", spaces: 12, types: { 5: "tandem", 9: "double" }, ratings: { 1: 20, "5b": 15, "9/11": 30 }, circuits: [circuit(1, "1"), circuit(2, "5a")], nextCircuitId: 3, points: [], nextPointId: 1 };
  a.configure(panel); a.stubRendering();
  a.setUnused("5b", "spare"); a.setUnused("1", "spare");
  assert.deepEqual(plain(panel.unused), { "5b": "spare" }, "not one with a circuit");
  assert.equal(a.printedLabel("5b"), "Spare · 15 A");
  assert.deepEqual(plain(a.assertPanel(panel).unused), { "5b": "spare" });
  a.setUnused("2", "blank"); a.setRating("2", "20");
  assert.equal(a.unusedAt("2"), "", "amps need a breaker");
  a.swapBreakers(5, 2);
  assert.deepEqual(plain(panel.unused), { "2b": "spare" });
  a.undoMove();
  assert.deepEqual(plain(panel.unused), { "5b": "spare" });
  a.assignCircuit(panel.circuits[0], "5b");
  assert.equal(panel.unused, undefined, "in use");
  a.undoMove();
  assert.deepEqual(plain(panel.unused), { "5b": "spare" });
  // Taking a two-space breaker out leaves two blank spaces.
  a.makeBlank(5);
  assert.equal(a.unusedAt("5"), "", "not with a circuit on it");
  a.makeBlank(9);
  assert.deepEqual(plain([panel.unused, panel.types, Object.keys(panel.ratings)]), [{ "5b": "spare", 9: "blank", 11: "blank" }, { 5: "tandem" }, ["1", "2", "5b"]]);
  a.convert(9, "double");
  assert.deepEqual(plain([panel.unused, panel.types]), [{ "5b": "spare" }, { 5: "tandem", 9: "double" }]);
  // Naming an empty one "Spare" is enough.
  const field = { value: " spare ", closest: () => ({ dataset: { key: "4" } }), setAttribute() {}, removeAttribute() {}, parentElement: { querySelector: () => ({}) } };
  a.commitName(field);
  assert.deepEqual([a.unusedAt("4"), panel.circuits.length], ["spare", 2]);
  for (const unused of [[], "5b", { "5b": "empty" }]) assert.throws(() => a.assertPanel({ ...panel, unused }), /spare/);
  assert.deepEqual(plain(a.assertPanel({ ...panel, unused: { 99: "spare", 1: "spare", "9/11": "blank", 3: "blank" } }).unused), { 3: "blank" });
});

test("a wall that two rooms share has one height, and is never lower than what is in it", () => {
  const a = app(), den = roomOf(a, 1, 144, 120), porch = { ...roomOf(a, 2, 144, 100), name: "Porch", doors: [], counters: [] };
  Object.assign(den, { name: "Den", doors: [], counters: [] });
  a.plans([den, porch], [{ id: 1, name: "1st floor", rooms: [{ room: 1, x: 0, y: 0, turn: 0 }, { room: 2, x: 0, y: -110, turn: 0 }], joins: [{ id: 1, kind: "wall", a: 1, aw: 1, ae: 0, b: 2, bw: 3, be: 0 }] }]);
  const north = () => den.walls[0], south = () => porch.walls[2], set = (room, wall, value) => { const before = a.planSnapshot(room.name); a.setWallTop({ room }, wall(), value); return a.follow(before); };
  assert.equal(set(den, north, 42).say, "Porch changed to match.");
  assert.deepEqual([north().top, south().top], [42, 42]);
  set(porch, south, 200);
  assert.deepEqual([north().top, south().top], [undefined, undefined], "up to the ceiling again");
  porch.doors.push({ id: 1, wall: 3, at: 40, width: 30, flip: 0 });
  assert.match(a.setWallTop({ room: den }, north(), 42, true), /door in this wall/);
  assert.equal(north().top, undefined, "a height that doesn't fit changes nothing");
  assert.match(a.setWallTop({ room: den }, north(), 42), /door in this wall reaches 80/);
  assert.equal(north().top, 80);
  assert.equal(a.setWallTop({ room: den }, den.walls[1], 3), "");
  assert.equal(den.walls[1].top, 12);
  porch.doors[0].open = true;
  assert.equal(a.setWallTop({ room: den }, north(), 42), "", "an opening is only as high as its wall");
});

// A long room on the west with two rooms along its east side, like a living room next to a dining room and a kitchen.
function threeRooms(a) {
  const plan = (id, name, w, h) => ({ ...roomOf(a, id, w, h), name, doors: [], counters: [] }), rooms = [plan(1, "Long", 160, 240), plan(2, "Den", 144, 160), plan(3, "Nook", 120, 80)];
  const join = (id, kind, one, aw, b, bw) => ({ id, kind, a: one, aw, ae: 0, b, bw, be: 0 });
  a.plans(rooms, [{ id: 1, name: "1st floor", rooms: [{ room: 1, x: 80, y: 120, turn: 0 }, { room: 2, x: 232, y: 80, turn: 0 }, { room: 3, x: 220, y: 200, turn: 0 }],
    joins: [join(1, "line", 1, 2, 2, 4), join(2, "line", 1, 2, 3, 4), join(3, "line", 2, 3, 3, 1), join(4, "line", 1, 1, 2, 1)] }]);
  const edit = (name, change, choice) => { const before = a.planSnapshot(name); change(a.homeRooms().find(r => r.name === name)); a.prune(); return { before, ...a.follow(before, choice) }; };
  const [long, den, nook] = rooms, wall = (room, id) => room.walls.find(w => w.id === id);
  return { long, den, nook, wall, edit };
}

test("the two sides of a wall that matched rooms share stay the same", () => {
  const a = app(), { long, den, nook, wall, edit } = threeRooms(a), parts = room => a.wallRun(room, wall(room, room === long ? 2 : 4)).run.map(w => [a.wallLength(w), w.top || 0]);
  const start = plain(a.homeRooms());
  assert.deepEqual(plain(a.sharedWalls(1).map(s => [s.plan.name, s.from, s.to])).map(([name, from, to]) => [name, Math.round(to - from)]), [["Den", 160], ["Nook", 80]]);
  // Lowering one part splits the long wall at the same place, and leaves it full behind the other room.
  const lower = edit("Den", room => { a.cutWall(room, wall(room, 4), 100); a.setWallTop({ room }, room.walls.find(w => w.id === 5), 48); });
  assert.deepEqual([lower.say, plain(parts(long)), plain(parts(nook))], ["Long changed to match.", [[60, 48], [180, 0]], [[80, 0]]]);
  // An opening, a door that is dragged, and one that is taken away again.
  const opened = edit("Long", room => room.doors.push({ id: 1, wall: wall(room, 2).top ? room.walls.find(w => w.x1 === 160 && a.wallLength(w) === 180).id : 2, at: 30, width: 40, flip: 0, open: true }));
  assert.equal(opened.say, "Den changed to match.");
  assert.deepEqual(plain(den.doors.map(d => [d.width, d.open, a.wallLength(wall(den, d.wall)), d.at])), [[40, true, 100, 70]]);
  edit("Den", room => { room.doors[0].at -= 12; room.doors[0].width = 36; room.doors[0].top = 84; });
  assert.deepEqual(plain(long.doors.map(d => [d.at, d.width, d.top])), [[42, 36, 84]], "the other way around on the other side");
  const back = edit("Den", room => { room.doors = []; });
  assert.deepEqual([long.doors.length, back.say], [0, "Long changed to match."]);
  a.restorePlan({ ...back.before, others: back.others });
  assert.deepEqual([long.doors.length, den.doors.length], [1, 1], "one undo takes back both sides");
  // Joining the parts again does that on both sides.
  edit("Long", room => { room.doors = []; });
  edit("Den", room => { const [low, high] = a.wallRun(room, wall(room, 4)).run; a.mergeWalls(room, high.top ? low : high, high.top ? high : low); });
  assert.deepEqual([plain(parts(den)), plain(parts(long))], [[[160, 0]], [[240, 0]]]);
  assert.deepEqual(plain(long.walls.map(w => [w.x1, w.y1, w.x2, w.y2])), start[0].walls.map(w => [w.x1, w.y1, w.x2, w.y2]));
});

test("a door swings the same way when it is seen from the other room", () => {
  const a = app(), { long, den, edit } = threeRooms(a);
  for (const flip of [0, 1, 2, 3]) {
    edit("Den", room => { room.doors = [{ id: 1, wall: 4, at: 60, width: 30, flip }]; });
    const [own, other] = [[den, 160], [long, 0]].map(([room, x]) => { const [{ hinge, tip }] = a.doorLeaves(room, room.doors[0]); return [hinge, tip].map(p => [Math.round(p.x + x), Math.round(p.y)]); });
    assert.deepEqual(own, other, "flip " + flip);
  }
  // Where the other room has something else in the way, it says so and leaves that alone.
  long.doors.push({ id: 9, wall: 2, at: 140, width: 36, flip: 0, kind: "window" });
  const blocked = edit("Den", room => { room.doors = [{ id: 1, wall: 4, at: 20, width: 30, flip: 0 }]; });
  assert.match(blocked.say, /in Long couldn’t be made the same/);
  assert.equal(long.doors.find(d => d.id === 9).width, 36);
  assert.deepEqual(plain(a.unlike(den, [den.walls[3]]).map(r => r.name)), ["Long"]);
  assert.deepEqual(plain(a.unlike(den, [den.walls[0]])), []);
  // What was different before the rooms were matched can be made the same at once.
  long.doors = [{ id: 4, wall: 2, at: 60, width: 30, flip: 0 }];
  assert.equal(a.carryOver(den, null, [], s => s.plan === long).size, 0);
  assert.deepEqual(plain(long.doors.map(d => d.at)), [140]);
  assert.deepEqual(plain(a.unlike(long, [long.walls[1]])), []);
});

test("a new size moves the rooms around it, or asks when that would break a match", () => {
  const a = app(), { long, den, nook, wall, edit } = threeRooms(a), size = room => { const b = a.boundsOf(a.cornersOf(room)); return [b.w, b.h]; }, floor = () => plain(a.fitFloor(a.homeFloors()[0]));
  const strain = () => Math.max(...a.strainOf(a.homeFloors()[0]).values());
  assert.ok(strain() < .01);
  // Nothing is in the way of a wider den, so no other room changes size.
  const wider = edit("Den", room => a.reshape(room, [], () => a.moveWall(room, wall(room, 2), 24, 0)));
  assert.deepEqual([wider.others.length, wider.trouble, size(den)[0]], [0, null, 168]);
  assert.ok(strain() < .01);
  // Both rooms have this whole wall, so it is as long in both.
  a.plans([long, den, nook], [{ ...a.homeFloors()[0], joins: [{ id: 1, kind: "wall", a: 2, aw: 3, ae: 0, b: 3, bw: 1, be: 0 }, { id: 2, kind: "line", a: 1, aw: 2, ae: 0, b: 2, bw: 4, be: 0 }] }]);
  a.reshape(nook, [], () => a.setWallLength(nook, wall(nook, 1), 168));
  a.homeFloors()[0].rooms[2].x = 244;
  assert.ok(strain() < .5);
  const both = edit("Den", room => a.reshape(room, [], () => a.moveWall(room, wall(room, 2), -30, 0)));
  assert.deepEqual([both.say, size(den)[0], size(nook)[0]], ["Nook changed to match.", 138, 138]);
  assert.ok(strain() < .5);
  a.restorePlan({ ...both.before, others: both.others });
  assert.deepEqual([size(den)[0], size(nook)[0]], [168, 168]);
  // Turning a matched wall can't work, whatever the rooms around it do.
  const turn = room => { wall(room, 3).y1 += 30; wall(room, 2).y2 += 30; }, asked = edit("Den", turn);
  assert.deepEqual(plain(asked.trouble), { names: ["Nook"], gone: false, stretch: false });
  assert.deepEqual([asked.others.length, size(nook)[0]], [0, 168], "nothing else has changed yet");
  a.restorePlan(asked.before);
  edit("Den", turn, "unmatch");
  assert.deepEqual(plain(a.homeFloors()[0].joins.map(j => [j.a, j.b])), [[1, 2]], "only the match that no longer fits is gone");
  assert.ok(strain() < .5);
  // The wall on the other side stays when this one is deleted, so that asks too.
  const gone = edit("Den", room => { room.walls = room.walls.filter(w => w.id !== 4); });
  assert.deepEqual(plain(gone.trouble), { names: ["Long"], gone: true });
  assert.equal(edit("Long", room => { room.walls = room.walls.filter(w => w.id !== 3); }).trouble, null, "this one is nobody else's");
});

test("a wall is seen from the side someone stands on", () => {
  const a = app(), { room, entries } = furnished(a, [["outlet", 20, 0], ["outlet", 100, 0, { spot: { x: 100, y: 0, face: "north" } }], ["switch", 20, 120], ["outlet", 144, 30]]);
  const [north, east, south] = room.walls, see = (wall, away) => a.onSide(room, wall, away, entries()).map(b => [b.row[0].p.id, Math.round(b.u)]);
  assert.deepEqual(plain([see(north, false), see(north, true)]), [[[1, 20]], [[2, 44]]], "from outside, left and right trade places");
  assert.deepEqual(plain([see(south, false), see(east, false)]), [[[3, 124]], [[4, 30]]]);
  assert.deepEqual(plain(room.walls.map(w => a.wallName(room, w))), ["North wall", "East wall", "South wall", "West wall"]);
  assert.deepEqual(plain(a.wallOrder(room).map(w => w.id)), [1, 2, 3, 4], "turning right goes clockwise");
  assert.deepEqual(plain(a.wallChoices("Den", north.id).map(s => s.label)), ["Den", "Outside"]);
  // Next to another room, the other side is that room's own wall.
  const rooms = [room, { ...roomOf(a, 2, 144, 100), name: "Porch", doors: [], counters: [] }], floor = { id: 1, name: "1st floor", rooms: [{ room: 1, x: 0, y: 0, turn: 0 }, { room: 2, x: 0, y: -110, turn: 0 }], joins: [{ id: 1, kind: "wall", a: 1, aw: 1, ae: 0, b: 2, bw: 3, be: 0 }] };
  a.plans(rooms, [floor]);
  assert.deepEqual(plain(a.wallChoices("Den", south.id).map(s => s.label)), ["Den", "Outside"]);
  assert.deepEqual(plain(a.wallChoices("Den", north.id).map(s => [s.label, s.wall, s.away])), [["Den", 1, false], ["Porch", 3, false], ["Outside", 1, true]], "outside stays while something is there");
  room.walls.push({ id: 5, x1: 60, y1: 0, x2: 60, y2: 80 });
  assert.deepEqual(plain([a.wallName(room, room.walls[4]), ...a.wallChoices("Den", 5).map(s => s.label)]).sort(), ["East side", "Inside wall", "West side"]);
  assert.equal(a.wallOrder(room).at(-1).id, 5, "a wall inside the room comes last");
});

test("the house comes first and other buildings only count when they are near", () => {
  const a = app(), at = (id,x,y,w,h) => { const r=roomOf(a,id,w,h);for(const wall of r.walls){wall.x1+=x;wall.x2+=x;wall.y1+=y;wall.y2+=y;}return {id,plan:{name:"Room "+id},room:r}; };
  const house = [at(1,0,0,144,120),at(2,144,0,144,120)], barn = at(3,1400,0,600,500), rooms = [barn,...house];
  assert.deepEqual(plain(a.buildingsOf(rooms).map(b=>[b.name,b.ids])),[["House",[1,2]],["Room 3",[3]]],"more rooms make the house, not more floor");
  const alone = a.frameHouse(house,360,500,30);
  assert.deepEqual(plain(a.frameHouse(rooms,360,500,30)),plain(alone),"a barn far off does not change the view");
  assert.ok(a.frameHouse(rooms,360,500,30,true).scale>alone.scale*3);
  // Beside a tall house there is room for a shed anyway.
  const close = a.frameHouse([...house,at(4,40,300,60,60)],360,500,30);
  assert.ok(close.scale===alone.scale&&close.y+close.h>360);
});

test("a separate building is measured corner to corner from the rest", () => {
  const a = app(), rooms = [roomOf(a,1,144,120),roomOf(a,2,144,120),roomOf(a,3,96,72)];
  rooms.forEach((r,i)=>{r.name="Room "+(i+1);r.doors=[];r.counters=[];});
  const floor = {id:1,name:"1st floor",rooms:[{room:1,x:72,y:60,turn:0},{room:2,x:216,y:60,turn:0},{room:3,x:700,y:-200,turn:0}],joins:[{id:1,kind:"wall",a:1,aw:2,ae:0,b:2,bw:4,be:0}]};
  a.plans(rooms,[floor]);
  const at = () => { const fits=a.fitFloor(floor);return floor.rooms.map(r=>({id:r.room,plan:rooms[r.room-1],room:a.placeRoom(rooms[r.room-1],fits.get(r.room))})); };
  const tie = a.tieFor(floor,at(),3);
  const whole = p => ({x:Math.round(p.x)+0,y:Math.round(p.y)+0});
  assert.deepEqual(plain([whole(tie.from),whole(tie.to),tie.by,tie.sign]),[{x:288,y:0},{x:652,y:-164},{x:364,y:-164},{x:1,y:-1}],"from the nearest corner of the house to the nearest one of the shed");
  assert.equal(a.tieFor(floor,at(),1),null,"the house itself is not measured from the shed");
  floor.rooms[2].x += 480-tie.by.x;
  assert.deepEqual([a.tieFor(floor,at(),3).by.x,a.tieFor(floor,at(),3).by.y],[480,-164]);
  floor.rooms.push({room:4,x:1000,y:-200,turn:0});
  rooms.push({...roomOf(a,4,96,72),name:"Room 4",doors:[],counters:[]});
  a.plans(rooms,[floor]);
  floor.joins.push({id:2,kind:"wall",a:3,aw:2,ae:0,b:4,bw:4,be:0});
  assert.deepEqual([...a.tieFor(floor,at(),4).ids].sort(),[3,4],"rooms joined to it go along");
});

test("a new outlet lands near the middle, clear of walls and of the ones already there", () => {
  const a = app(), rooms = [roomOf(a,1,144,120),{...roomOf(a,2,1,1),walls:a.shapeWalls("ell",240,200)},roomOf(a,3,40,200)];
  for (const room of rooms) for (const scale of [.4,1]) {
    const b = a.boundsOf(a.cornersOf(room)), box = {x:b.x-60,y:b.y-60,w:b.w+120,h:b.h+120,scale}, placed = [];
    const many = room.id===3||scale===1 ? 3 : 8;
    for (let i=0;i<many;i++) {
      const e = {p:{kind:["outlet","switch","light"][i%3]},c:i%2?{assignment:"14a"}:undefined}, spot = a.freeSpot(room,placed,e,box);
      const m = a.markOf(e,{...spot},scale);
      assert.ok(Number.isInteger(spot.x)&&Number.isInteger(spot.y)&&a.insideOutline(spot,a.floorOutline(room)));
      assert.equal(a.anchorOf(room,spot).wall,undefined,"it stands free until it is dragged to a wall");
      for (const o of placed) {
        const n = a.markOf(o,a.anchorOf(room,o.p.spot),scale);
        assert.ok(Math.abs(n.x-m.x)>=(n.w+m.w)/2*scale||Math.abs(n.y-m.y)>=(n.h+m.h)/2*scale,`room ${room.id} at ${scale}: ${i} overlaps`);
      }
      placed.push({...e,p:{...e.p,spot}});
    }
    if (room.id!==2) assert.ok(Math.hypot(placed[0].p.spot.x-b.w/2,placed[0].p.spot.y-b.h/2)<2,"the first is in the middle");
  }
  const near = a.freeSpot(rooms[0],[],{p:{kind:"outlet"}},{x:0,y:0,w:60,h:60,scale:.2});
  assert.ok(Math.hypot(near.x-30,near.y-30)<4,"zoomed in, it lands in the middle of the part that is on screen");
  const sliver = {x:-54,y:20,w:60,h:60,scale:.2}, moved = a.freeSpot(rooms[0],[],{p:{kind:"outlet"}},sliver), mark = a.markOf({p:{}},a.anchorOf(rooms[0],moved),.2);
  assert.ok(mark.x+mark.w*.1<=6||moved.x>40,"with only a sliver of floor on screen, it is never half out of view");
  const ell = rooms[1], floor = a.floorOutline(ell), empty = [[2,2],[238,2],[238,198],[2,198]].find(([x,y])=>!a.insideOutline({x,y},floor));
  assert.ok(empty,"an L-shaped room has a corner without floor");
  const away = a.freeSpot(ell,[],{p:{kind:"outlet"}},{x:empty[0]-15,y:empty[1]-15,w:30,h:30,scale:.1});
  assert.ok(a.insideOutline(away,floor),"with no floor on screen it still lands in the room");
});

test("walls that meet are drawn as one line and openings side by side leave nothing between them", () => {
  const a = app(), room = roomOf(a,1,144,120);
  assert.equal(a.wallLines(room).length,1);
  room.walls.push({id:9,x1:72,y1:0,x2:72,y2:60});
  assert.deepEqual(plain(a.wallLines(room)).map(l=>l.length),[5,2],"a wall inside the room is a line of its own");
  const all = room.walls.flatMap(w=>[[w.x1,w.y1],[w.x2,w.y2]].map(String));
  assert.ok(all.every(p=>a.wallLines(room).flat().some(q=>String([q.x,q.y])===p)),"no corner is lost");
  room.walls.pop();
  room.doors = [{id:1,wall:1,at:40,width:40,flip:0,open:true},{id:2,wall:1,at:81,width:41,flip:0,open:true},{id:3,wall:1,at:124,width:40,flip:0,open:true}];
  const gaps = [...a.planMarkup(room,[],{scale:1}).matchAll(/class="gap"[^>]*d="M([\d.]+) 0L([\d.]+) 0"/g)].map(m=>[+m[1],+m[2]]);
  assert.ok(gaps[1][0]<=gaps[0][1],"no sliver of wall between the first two");
  assert.ok(gaps[2][1]<144&&gaps[2][1]>140,"the wall around the corner keeps its full thickness");
});

test("room names sit where there is space for them", () => {
  const a = app(), hall = {...roomOf(a,1,1,1),walls:[[0,0],[40,0],[40,200],[-160,200],[-160,170],[0,170]].map((p,i,all)=>({id:i+1,x1:p[0],y1:p[1],x2:all[(i+1)%all.length][0],y2:all[(i+1)%all.length][1]}))};
  const at = a.labelSpot(hall,48,.5);
  assert.ok(at && (at.x>12&&at.x<28&&at.y<200 || at.y>175&&at.y<195),"inside the hall, clear of its walls");
  assert.equal(a.labelSpot(roomOf(a,2,20,20),80,2),null,"no name when it would not fit");
  const narrow = a.labelSpot(roomOf(a,3,30,200),60,1.5);
  assert.ok(narrow.turn===-90&&narrow.x===15,"along a narrow room when it does not fit across");
  assert.equal(a.labelSpot(roomOf(a,4,200,120),60,1).turn,undefined);
});

test("room plans are validated and outlet positions leave with their room", () => {
  const a = app(), room = roomOf(a,1,144,120);
  assert.deepEqual(plain(a.assertRooms([{...room,junk:1}])),plain([room]));
  assert.throws(()=>a.assertRooms([room,{...room,id:2,name:" room 1 "}]),/duplicate/);
  assert.throws(()=>a.assertRooms([{...room,doors:[{id:1,wall:9,at:5,width:30,flip:0}]}]),/wall/);
  assert.throws(()=>a.assertRooms([{...room,walls:[{id:1,x1:0.5,y1:0,x2:9,y2:0}]}]));
  const p = {room:"Kitchen",spot:{x:1,y:2}};
  a.setRoom(p,"kitchen");
  assert.deepEqual(p,{room:"kitchen",spot:{x:1,y:2}});
  a.setRoom(p,"Hall");
  assert.deepEqual(p,{room:"Hall"});
});

const house = (a,sizes,turns=[]) => {
  const rooms = sizes.map(([w,h],i)=>roomOf(a,i+1,w,h));
  const floor = {id:1,name:"1st floor",joins:[],rooms:rooms.map((r,i)=>({room:r.id,x:i*400,y:i*37,turn:turns[i]||0}))};
  a.configure(panel());
  a.plans(rooms,[floor]);
  return floor;
};
const near = (got,want,by=.6) => assert.ok(Math.abs(got-want)<=by,`${got} is not within ${by} of ${want}`);

test("matching a wall brings two rooms together and splits the difference in size", () => {
  const a = app(), floor = house(a,[[120,144],[160,132]]);
  assert.equal(a.addMatch(floor,{room:1,wall:2},{room:2,wall:4}),"");
  const fits = a.settleFloor(floor), [join] = floor.joins;
  assert.equal(join.kind,"wall");
  assert.ok(a.joinGap(floor,fits,join)<.1);
  const [one,two] = [1,2].map(id=>fits.get(id));
  near(144*one.y.scale,132*two.y.scale,.1);
  assert.ok(one.y.scale<1&&two.y.scale>1);
  near(one.x.scale,1,.001);near(two.x.scale,1,.001);
  near(two.x.at-one.x.at,140);
});

test("a new room turns so the shared wall is between the two rooms", () => {
  const a = app();
  for(const [wall,turn] of [[1,3],[2,2],[3,1],[4,0]]){
    const floor = house(a,[[120,144],[144,144]]);
    assert.equal(a.addMatch(floor,{room:2,wall},{room:1,wall:2}),"");
    const fits = a.settleFloor(floor);
    assert.equal(floor.rooms[1].turn,turn);
    near(fits.get(2).x.at-fits.get(1).x.at,132,1);near(fits.get(2).y.at,fits.get(1).y.at,1);
  }
});

test("adding rooms keeps every earlier match and re-fits the whole floor", () => {
  const a = app(), floor = house(a,[[240,120],[118,100],[128,96],[250,60]]);
  // Two small rooms under a long one, then a hall under both of them.
  assert.equal(a.addMatch(floor,{room:2,wall:1},{room:1,wall:3}),"");
  assert.equal(floor.joins[0].kind,"line","walls of very different length only share a line");
  assert.equal(a.addMatch(floor,{room:2,wall:4,end:1},{room:1,wall:3,end:1}),"");
  assert.equal(a.addMatch(floor,{room:3,wall:4},{room:2,wall:2}),"");
  assert.equal(a.addMatch(floor,{room:3,wall:2,end:0},{room:1,wall:3,end:0}),"");
  let fits = a.settleFloor(floor);
  for(const join of floor.joins)assert.ok(a.joinGap(floor,fits,join)<.6,join.kind);
  near(118*fits.get(2).x.scale+128*fits.get(3).x.scale,240*fits.get(1).x.scale,1);
  assert.equal(a.addMatch(floor,{room:4,wall:1,end:0},{room:2,wall:3,end:1}),"");
  assert.equal(a.addMatch(floor,{room:4,wall:1,end:1},{room:3,wall:3,end:0}),"");
  fits = a.settleFloor(floor);
  for(const join of floor.joins)assert.ok(a.joinGap(floor,fits,join)<.6,join.kind);
  const scales = [...fits.values()].flatMap(f=>[f.x.scale,f.y.scale]);
  assert.ok(scales.every(k=>k>.9&&k<1.1),scales.join());
  near(250*fits.get(4).x.scale,240*fits.get(1).x.scale,1);
  const settled = plain(floor.rooms);
  a.settleFloor(floor);
  assert.deepEqual(plain(floor.rooms),settled,"settling again changes nothing");
});

test("walls that lie on each other are matched right where they are", () => {
  const a = app(), floor = house(a,[[160,168],[200,168],[150,120],[100,100]]), pairs = () => a.wallPairs(floor,a.layoutFloor(floor).rooms), sum = p => [p.a.room,p.b.room,p.matched,Math.round(p.long)];
  // The second room is left of the first, the third above it with a gap of 3 and the fourth nowhere near.
  const put = () => {floor.joins=[];[[80,84],[-100,84],[85,-63],[900,900]].forEach(([x,y],i)=>Object.assign(floor.rooms[i],{x,y}));};
  put();
  assert.deepEqual(plain(pairs().map(sum)),[[1,3,false,150],[1,2,false,168]]);
  floor.rooms[2].y=-69;
  assert.equal(pairs().length,1,"nine inches apart is not touching");
  put();
  assert.equal(a.addMatch(floor,{room:3,wall:3},{room:1,wall:1}),"");
  assert.equal(floor.joins[0].kind,"line","ten inches shorter at one end");
  a.settleFloor(floor);
  assert.deepEqual(plain(floor.rooms.map(r=>[r.x,r.y])),[[80,84],[-100,84],[85,-60],[900,900]],"only the gap closed");
  assert.deepEqual(plain(pairs().map(sum)),[[1,3,true,150],[1,2,false,168]]);
  put();
  assert.equal(a.matchTouching(floor),2);
  assert.deepEqual(plain(floor.joins.map(j=>j.kind)),["wall","line"]);
  assert.ok(pairs().every(p=>p.matched));
  assert.equal(a.matchTouching(floor),0);
});

test("a wall in parts is shared over its whole length", () => {
  const a = app(), floor = house(a,[[160,168],[200,168]]), [one,two] = a.homeRooms();
  Object.assign(floor.rooms[0],{x:80,y:84});Object.assign(floor.rooms[1],{x:-100,y:84});
  a.cutWall(one,one.walls[3],128);
  const part = one.walls.find(w=>w.id===4), low = one.walls.find(w=>w.id===5);
  low.top=42;
  one.doors.push({id:1,wall:4,at:20,width:36,flip:0,open:true});
  floor.joins.push({id:1,kind:"line",a:1,aw:4,ae:0,b:2,bw:2,be:0});
  const [pair,...rest] = a.wallPairs(floor,a.layoutFloor(floor).rooms);
  assert.equal(rest.length,0);
  assert.deepEqual([pair.matched,Math.round(pair.long),pair.a.ids.length,pair.joins.length],[true,168,2,1]);
  assert.deepEqual(plain(a.unlike(one,[low]).map(r=>r.name)),[two.name]);
  assert.equal(a.sideWords([{top:42},{top:0}],one.doors),"42″ half wall, 36″ opening");
  assert.equal(a.sideWords([{top:0}],[]),"full wall");
  // Once the other side has the same parts, the ones that belong together are matched.
  a.carryOver(one,null,[]);
  assert.deepEqual(plain(a.unlike(one,[low])),[]);
  const {rooms} = a.layoutFloor(floor), sides = a.pairSides(rooms,a.wallPairs(floor,rooms)[0]), ends = sides.map(s=>{const w=rooms.find(r=>r.id===s.room).room.walls.find(w=>w.id===s.wall);return [w.y1,w.y2].map(Math.round).sort((p,q)=>p-q).join();});
  assert.equal(ends[0],ends[1]);
  assert.ok(part);
});

test("one side of a wall can become like the other, also with a door that is a little further along", () => {
  for(const from of [0,1]){
    const a = app(), floor = house(a,[[165,168],[238,238]]), rooms = a.homeRooms(), me = rooms[from], it = rooms[1-from];
    // The second room is above the first and starts 50 inches further left.
    Object.assign(floor.rooms[0],{x:83,y:84});Object.assign(floor.rooms[1],{x:69,y:-119});
    floor.joins.push({id:1,kind:"line",a:1,aw:1,ae:0,b:2,bw:3,be:0});
    rooms[0].doors.push({id:1,wall:1,at:21,width:36,flip:0});
    rooms[1].doors.push({id:3,wall:3,at:144,width:36,flip:0});
    const [s] = a.sharedWalls(me.id), odd = a.oddities(me,s);
    assert.deepEqual([odd.mine.length,odd.theirs.length,odd.spans.length],[1,1,0]);
    assert.equal(a.carryOver(me,null,[]).size,0);
    assert.equal(it.doors.length,1,"the door moved");
    assert.equal(it.doors[0].width,36);
    assert.equal(a.oddities(me,a.sharedWalls(me.id)[0]),null,"both sides are the same");
  }
});

test("linked rooms move and turn together, and only slide along a shared line", () => {
  const a = app(), floor = house(a,[[300,120],[100,100],[90,90]]);
  a.addMatch(floor,{room:2,wall:1},{room:1,wall:3});
  a.settleFloor(floor);
  assert.deepEqual([...a.linkedRooms(floor,2,"x")],[2]);
  assert.deepEqual([...a.linkedRooms(floor,2,"y")].sort(),[1,2]);
  assert.equal(floor.joins.length,1);
  a.turnRooms(floor,2,1);
  assert.deepEqual(plain(floor.rooms.map(r=>r.turn)),[1,1,0]);
  const fits = a.settleFloor(floor);
  assert.ok(a.joinGap(floor,fits,floor.joins[0])<.6);
  assert.match(a.addMatch(floor,{room:2,wall:2},{room:1,wall:1}),/different directions/);
});

test("placed rooms scale their doors, counters and outlets with the walls", () => {
  const a = app(), plan = roomOf(a,1,100,100);
  plan.doors.push({id:1,wall:1,at:50,width:48,flip:0});plan.counters.push({id:1,x:0,y:0,w:50,h:20});
  const room = a.placeRoom(plan,{turn:1,x:{at:0,mid:-50,scale:1},y:{at:0,mid:50,scale:.9}});
  assert.deepEqual(plain(room.walls[0]),{id:1,x1:50,y1:-45,x2:50,y2:45});
  near(room.doors[0].width,43.2,.01);
  assert.equal(room.doors[0].kind,"double","a double door stays double when scaled");
  assert.deepEqual(plain(room.counters[0]),{id:1,x:30,y:-45,w:20,h:45});
});

test("floors drop rooms and matches that no longer exist", () => {
  const a = app(), rooms = [roomOf(a,1,100,100),roomOf(a,2,100,100)];
  const join = {id:1,kind:"wall",a:1,aw:2,ae:0,b:2,bw:4,be:0}, place = {room:1,x:0,y:0,turn:0};
  const floor = {id:1,name:"1st floor",rooms:[place,{...place,room:2}],joins:[join]};
  assert.deepEqual(plain(a.assertFloors([floor],rooms)),[floor]);
  rooms[1].walls.pop();
  assert.deepEqual(plain(a.assertFloors([floor],rooms)),[{...floor,joins:[]}]);
  assert.deepEqual(plain(a.assertFloors([floor],rooms.slice(0,1))),[{...floor,rooms:[place],joins:[]}]);
  assert.throws(()=>a.assertFloors([{...floor,rooms:[{...place,turn:4}]}],rooms));
  assert.throws(()=>a.assertFloors([floor,floor],rooms));
});

test("circuits are plain until someone colors them, and their icon goes by the name", () => {
  const a = app(), p = panel(), c = p.circuits[0];
  a.configure(p);a.stubRendering();
  assert.deepEqual(["EV charger","Water heater","Heat (bedrooms)","Master bedroom","High hallway plug","Kitchen plugs 1","Laundry sub panel"].map(name=>a.symbolFor({name})),
    ["ev-charger","water-heater","heater","bed","outlet","kitchen","laundry"]);
  assert.deepEqual(["Heat pump","Heatpump outside","Heat pump water heater","Well pump","Mini split"].map(name=>a.symbolFor({name})),["heat-pump","heat-pump","water-heater","pump","air-conditioner"]);
  assert.deepEqual([a.colorOf(c),a.colorOf(null)],["",""]);
  a.setLook(c,"color","teal");a.setLook(c,"icon","office");
  assert.deepEqual([a.colorOf(c),a.symbolFor(c)],["teal","office"]);
  a.colorAll(true);
  assert.deepEqual([a.colorOf(c),a.colorOf(p.circuits[1])],["teal","yellow"],"a color someone picked stays");
  a.setLook(c,"color","none");
  assert.deepEqual([a.colorOf(c),c.color],["","none"]);
  a.setLook(c,"color","");a.setLook(c,"icon","");
  assert.deepEqual([a.colorOf(c),a.symbolFor(c),"color" in c,"icon" in c],["orange","kitchen",false,false]);
  a.colorAll(false);
  a.setLook(c,"color","red");a.setLook(c,"color","none");
  assert.equal("color" in c,false,"plain is what they are anyway");
  assert.equal(a.autoColor("Cottage 1"),a.autoColor("Cottage 2"));
  assert.equal(a.autoColor(""),"");
  // A name that says nothing still gets a color of its own.
  assert.ok(a.autoColor("Zorbl"));
  a.configure(p,[],"viewer");a.setLook(c,"color","blue");
  assert.equal("color" in c,false);
  const look = {...plain(p),circuits:[{...plain(c),color:"pink",icon:"sofa"},plain(p.circuits[1])]};
  assert.deepEqual([a.assertPanel(look).circuits[0].color,a.assertPanel(look).circuits[0].icon],["pink","sofa"]);
  for(const bad of [{color:"beige"},{icon:"rocket"}])assert.throws(()=>a.assertPanel({...look,circuits:[{...look.circuits[0],...bad},look.circuits[1]]}));
});

test("the icons and colors are the same ones the server and the AI guide know", () => {
  const source = fs.readFileSync(path.join(__dirname, "../program/app.js"), "utf8"), agent = fs.readFileSync(path.join(__dirname, "../program/agent_api.py"), "utf8");
  const words = text => [...text.matchAll(/"([a-z-]+)"/g)].map(m=>m[1]).sort();
  const listed = name => words(agent.match(new RegExp(`^${name} = [({]([^)}]*)`,"m"))[1]);
  const keys = name => [...source.match(new RegExp(`const ${name} = \\{([^}]*)\\}`))[1].matchAll(/(?:^|,)\s*"?([a-z-]+)"?:/g)].map(m=>m[1]).sort();
  assert.deepEqual(keys("COLORS"), listed("COLORS"));
  assert.deepEqual(keys("CIRCUIT_ICONS"), listed("CIRCUIT_ICONS"));
});

test("a breaker offers what makes sense for it", () => {
  const a = app(), p = panel();
  a.configure(p);a.stubRendering();
  const acts = (c,key) => [...a.breakerActions(c,key,true).matchAll(/data-do="(\w+)"/g)].map(m=>m[1]);
  assert.deepEqual(acts(p.circuits[0],"5"),["seeOutlets","confirmBtn","moveBtn","moreBtn"]);
  const shows = () => a.breakerActions(p.circuits[0],"5",true).match(/Show \w+ \w+/)[0], spot = p.points[0];
  assert.equal(shows(), "Show in table");
  Object.assign(spot, { room: "Hall", spot: { x: 10, y: 0 } });
  a.plans([{ id: 1, name: "Hall", walls: [{ id: 1, x1: 0, y1: 0, x2: 96, y2: 0 }], doors: [], counters: [] }], [{ id: 1, name: "Ground floor", rooms: [{ room: 1, x: 0, y: 0, turn: 0 }], joins: [] }]);
  assert.equal(shows(), "Show on map", "once one of them is on the plan of the house");
  assert.deepEqual(acts(p.circuits[1],"6"),["assignOutlets","confirmBtn","moveBtn","moreBtn"]);
  assert.deepEqual(acts(undefined,"7"),["focusName","markSpare","moveBtn","moreBtn"]);
  a.setUnused("8","blank");
  assert.deepEqual(acts(undefined,"8"),["markSpare","moreBtn"]);
  a.configure(p,[],"viewer");
  assert.deepEqual([acts(p.circuits[0],"5"),acts(undefined,"7")],[["seeOutlets","moreBtn"],["moreBtn"]]);
});

test("circuit details edited from the breaker map follow the table's rules", () => {
  const a = app(), p = panel();
  a.configure(p);a.stubRendering();
  const c = p.circuits[0], key = c.assignment;
  assert.ok(key);
  assert.equal(a.changeCircuit(c,"name","Kitchen"),true);
  assert.equal(a.changeCircuit(c,"id",99),false);
  assert.equal(a.changeCircuit(c,"voltage",c.voltage===120?"240":"120"),true);
  assert.equal(c.assignment,"","a voltage that does not fit the breaker unassigns it");
  assert.equal(c.name,"Kitchen");
});

test("outlets without a name go by room, type and number and can be searched for", () => {
  const a = app(), p = panel();
  a.configure(p);
  const add = extra => {const point = {id:p.nextPointId++,circuitId:null,name:"",location:"",...extra};p.points.push(point);a.numberPoint(point);return point;};
  const [first,second,sw] = [add({room:"Kitchen",kind:"outlet"}),add({room:"kitchen",kind:"outlet"}),add({room:"Kitchen",kind:"switch"})];
  assert.equal(a.pointName(first),"Kitchen outlet 1");
  assert.equal(a.pointName(second),"kitchen outlet 2");
  assert.equal(a.pointName(sw),"Kitchen switch 1");
  assert.equal(a.pointName(sw,true),"Switch 1");
  p.points.splice(p.points.indexOf(first),1);
  assert.equal(add({room:"Kitchen"}).number,3,"numbers in use are never given out twice");
  assert.equal(a.pointName(second,true),"Outlet 2","deleting one leaves the others alone");
  assert.ok(a.hasWords(a.pointWords(second),"kitchen outlet"));
  assert.ok(a.hasWords(a.pointWords(second),"outlet 2 kitchen"));
  assert.ok(a.hasWords(a.pointWords({id:9,name:"Counter left",room:"Kitchen"}),"kitchen outlet"),"named outlets are found by type too");
  assert.ok(!a.hasWords(a.pointWords(sw),"kitchen outlet"));
  a.setRoom(second,"Bath");
  assert.equal(a.pointName(second),"Bath outlet 1","a moved outlet is numbered in its new room");
  second.name = "Vanity";a.numberPoint(second);
  assert.equal(second.number,undefined);
  assert.equal(a.pointName(second),"Vanity");
  assert.equal(a.pointName({id:12,name:"",room:"Hall"}),"Hall outlet #12","older unnamed records still get a usable name");
  assert.deepEqual(["Entry switch","Ceiling light","Fridge"].map(name=>a.kindOf({name})),["switch","light","outlet"]);
  const clean = a.assertPanel(plain(p));
  assert.equal(clean.points.find(o=>o.id===sw.id).kind,"switch");
  assert.equal(clean.points.find(o=>o.id===sw.id).number,1);
  assert.throws(()=>a.assertPanel({...plain(p),points:[{...plain(sw),kind:"oven"}]}),/type/);
});

test("devices wired in for good can have an icon and go by it until they are named", () => {
  const a = app(), p = panel();
  a.configure(p);
  const add = extra => {const point = {id:p.nextPointId++,circuitId:null,name:"",location:"",kind:"other",...extra};p.points.push(point);a.numberPoint(point);return point;};
  const plain1 = add({room:"Kitchen"}), dish = add({room:"Kitchen",icon:"dishwasher"}), ev = add({room:"Garage",icon:"ev-charger"}), fans = [1,2].map(()=>add({room:"Kitchen",icon:"fan"}));
  assert.deepEqual([plain1,dish,ev,...fans].map(o=>a.pointName(o)),["Kitchen device 1","Kitchen dishwasher","Garage EV charger","Kitchen fan","Kitchen fan 2"]);
  assert.deepEqual([plain1,dish,ev].map(o=>a.editLabel(o)),["Edit device","Edit dishwasher","Edit EV charger"]);
  assert.equal(a.pointName(fans[1],true),"Fan 2");
  assert.equal(a.pointName({...dish,name:"Bosch"}),"Bosch");
  assert.ok(a.hasWords(a.pointWords({...dish,name:"Bosch"}),"kitchen dishwasher"),"found by what it is, too");
  assert.equal(a.iconOf({kind:"outlet",icon:"fan"}),"","only devices have an icon");
  const clean = a.assertPanel(plain(p)).points;
  assert.equal(clean.find(o=>o.id===dish.id).icon,"dishwasher");
  assert.ok(!Object.hasOwn(a.assertPanel({...plain(p),points:[{...plain(dish),kind:"outlet"}]}).points[0],"icon"));
  for (const icon of ["toaster","constructor",""]) assert.throws(()=>a.assertPanel({...plain(p),points:[{...plain(dish),icon}]}),/type/);
  assert.equal(a.makePoints([""],"Hall","",null,0,"other","smoke-alarm")[0].icon,"smoke-alarm");
  assert.ok(!Object.hasOwn(a.makePoints([""],"Hall","",null,0,"light","smoke-alarm")[0],"icon"));
  // Each has a picture of its own, and the API offers the same ones.
  const room = roomOf(a,1,144,120), drawn = icon => a.planMarkup(room,[{key:"1",p:{...dish,icon,spot:{x:40,y:40}}}],{scale:1}).match(/class="symbol[^>]* d="([^"]+)"/)[1];
  assert.equal(new Set([...Object.keys(a.ICONS),undefined].map(drawn)).size,21);
  // Names on the plan never cover another device.
  const named = spots => (a.planMarkup(room,spots.map(([x,y],i)=>({key:String(i),p:{...dish,id:i,spot:{x,y}}})),{scale:.2}).match(/class="plan-name"/g)||[]).length;
  assert.deepEqual([named([[40,40]]),named([[40,40],[80,40]]),named([[40,40],[46,40]]),named([[40,40],[40,46]])],[1,2,1,1]);
  const api = fs.readFileSync(path.join(__dirname,"../program/agent_api.py"),"utf8").match(/^ICONS = (\{[^}]*\})/m)[1];
  assert.deepEqual(JSON.parse(api),plain(a.ICONS));
});

test("counters stay against the wall they were drawn on, with the outlets on them", () => {
  const a = app(), room = roomOf(a,1,144,120);
  room.counters.push({id:1,x:0,y:0,w:60,h:25},{id:2,x:119,y:40,w:25,h:50},{id:3,x:0,y:95,w:144,h:25},{id:4,x:50,y:50,w:36,h:24});
  const onRight = {spot:{x:130,y:60}}, island = {spot:{x:60,y:60}};
  assert.equal(a.reshape(room,[onRight,island],()=>a.moveWall(room,room.walls[1],24,0)),true);
  assert.deepEqual(plain(room.counters.map(c=>[c.x,c.y,c.w,c.h])),[[0,0,60,25],[143,40,25,50],[0,95,168,25],[50,50,36,24]]);
  assert.deepEqual(plain([onRight.spot,island.spot]),[{x:154,y:60},{x:60,y:60}]);
  a.reshape(room,[onRight],()=>a.moveWall(room,room.walls[0],0,-12));
  assert.deepEqual(plain(room.counters.map(c=>c.y)),[-12,40,95,50]);
});

test("changing a joined room later re-fits the floor around it", () => {
  const a = app(), floor = house(a,[[120,144],[160,144],[120,100]]), [first] = a.homeRooms();
  a.addMatch(floor,{room:2,wall:4},{room:1,wall:2});a.addMatch(floor,{room:3,wall:1},{room:1,wall:3});
  a.settleFloor(floor);
  a.reshape(first,[],()=>a.moveWall(first,first.walls[1],24,0));
  a.reshape(first,[],()=>a.moveWall(first,first.walls[2],0,18));
  const fits = a.settleFloor(floor);
  for(const join of floor.joins)assert.ok(a.joinGap(floor,fits,join)<.6);
  near(fits.get(1).x.scale*144,fits.get(3).x.scale*120,.2);
  near(fits.get(1).y.scale*162,fits.get(2).y.scale*144,.2);
  near(fits.get(2).x.at-fits.get(1).x.at,(fits.get(1).x.scale*144+160)/2,1);
});

test("edits made here are combined with an agent's newer ones", () => {
  const a = app();
  const circuit = (id, name, assignment) => ({ id, name, assignment, amps: null, gauge: "" });
  const base = { name: "Home", floors: [], rooms: [], panels: [{ id: 1, name: "Main", types: {}, ratings: { 5: 20 }, nextPointId: 2, nextCircuitId: 2,
    points: [{ id: 1, name: "Counter", circuitId: 1 }], circuits: [{ ...circuit(1, "Kitchen", "5"), amps: 20 }] }] };
  const merge = (mine, theirs) => plain(a.mergeHomes(structuredClone(base), structuredClone(mine), structuredClone(theirs)));
  const mine = structuredClone(base), theirs = structuredClone(base), [ours, agents] = [mine.panels[0], theirs.panels[0]];
  ours.circuits[0].name = "Kitchen counter";
  ours.circuits.push(circuit(2, "Sump pump", "7"));
  ours.points.push({ id: 2, name: "Pump", circuitId: 2, protection: { deviceKind: "point", devicePointId: 2 } });
  Object.assign(ours, { nextPointId: 3, nextCircuitId: 3 });
  agents.ratings[9] = 15;
  agents.circuits.push({ ...circuit(2, "Doorbell", "9"), amps: 15 });
  agents.points.push({ id: 2, name: "Chime", circuitId: 2 }, { id: 3, name: "Button", circuitId: null });
  Object.assign(agents, { nextPointId: 4, nextCircuitId: 3 });
  theirs.rooms.push({ id: 1, name: "Kitchen", walls: [], doors: [], counters: [] });
  const [panel] = merge(mine, theirs).panels;
  assert.deepEqual(panel.ratings, { 5: 20, 9: 15 });
  assert.deepEqual(panel.circuits.map(c => [c.id, c.name, c.assignment, c.amps]), [[1, "Kitchen counter", "5", 20], [2, "Doorbell", "9", 15], [3, "Sump pump", "7", null]]);
  // The number of a new record may change, but its links follow.
  assert.deepEqual(panel.points.map(p => [p.id, p.name, p.circuitId]), [[1, "Counter", 1], [2, "Chime", 2], [3, "Button", null], [4, "Pump", 3]]);
  assert.equal(panel.points[3].protection.devicePointId, 4);
  assert.deepEqual([panel.nextPointId, panel.nextCircuitId], [5, 4]);
  assert.deepEqual(merge(base, theirs), theirs);
  assert.deepEqual(merge(mine, base), mine);
  // Both on one breaker: the one from here keeps it, and the other is not lost.
  Object.assign(agents.circuits[1], { assignment: "7", amps: null });
  assert.deepEqual(merge(mine, theirs).panels[0].circuits.map(c => c.assignment), ["5", "", "7"]);
  // Removed on one side stays removed, unless the other side changed it.
  const gone = structuredClone(base);
  gone.panels[0].points = [];
  assert.deepEqual(merge(gone, theirs).panels[0].points.map(p => p.name), ["Chime", "Button"]);
  const renamed = structuredClone(base);
  renamed.panels[0].points[0].name = "Island";
  assert.deepEqual(merge(renamed, gone).panels[0].points.map(p => p.name), ["Island"]);
});

test("rooms added on both sides keep their own walls, doors and matches", () => {
  const a = app(), box = (id, name) => ({ id, name, walls: a.shapeWalls("box", 120, 96), doors: [], counters: [] });
  const base = { name: "Home", panels: [], rooms: [box(1, "Hall")], floors: [{ id: 1, name: "1st floor", rooms: [{ room: 1, x: 0, y: 0, turn: 0 }], joins: [] }] };
  const mine = structuredClone(base), theirs = structuredClone(base);
  for (const [home, name] of [[mine, "Den"], [theirs, "Bath"]]) {
    home.rooms.push(box(2, name));
    home.rooms[0].walls.push({ id: 5, x1: 60, y1: 0, x2: 60, y2: name.length * 10 });
    home.rooms[0].doors.push({ id: 1, wall: 5, at: 15, width: 20, flip: 0 });
    home.floors[0].rooms.push({ room: 2, x: name.length * 50, y: 0, turn: 0 });
    home.floors[0].joins.push({ id: 1, kind: "line", a: 1, aw: 5, ae: 0, b: 2, bw: 4, be: 0 });
  }
  const merged = plain(a.mergeHomes(base, mine, theirs)), [floor] = merged.floors;
  assert.deepEqual(merged.rooms.map(r => [r.id, r.name]), [[1, "Hall"], [2, "Bath"], [3, "Den"]]);
  assert.deepEqual(merged.rooms[0].doors.map(d => [d.id, d.wall]), [[1, 5], [2, 6]]);
  assert.deepEqual(floor.rooms.map(r => r.room), [1, 2, 3]);
  assert.deepEqual(floor.joins.map(j => [j.id, j.a, j.aw, j.b]), [[1, 1, 5, 2], [2, 1, 6, 3]]);
  assert.deepEqual(plain(a.assertFloors(merged.floors, merged.rooms)), merged.floors);
});

test("an opening is drawn as a gap without a door", () => {
  const a = app();
  const room = { id: 1, name: "Hall", walls: a.shapeWalls("box", 120, 96), doors: [{ id: 1, wall: 1, at: 60, width: 72, flip: 0, open: true }, { id: 2, wall: 2, at: 48, width: 30, flip: 0 }], counters: [] };
  assert.deepEqual(plain(a.assertRooms([room])[0].doors), room.doors);
  const drawn = a.planMarkup(room, [], { scale: 1 });
  assert.equal(drawn.match(/class="gap"/g).length, 2);
  assert.equal(drawn.match(/A30 30/g).length, 1);
  assert.doesNotMatch(drawn, /A36 36/);
  assert.equal(a.assertRooms([{ ...room, doors: [{ ...room.doors[1], open: "yes" }] }])[0].doors[0].open, undefined);
});

test("windows and doors that slide are drawn without a swing", () => {
  const a = app(), door = (id, more) => ({ id, wall: id, at: 60, width: 60, flip: 0, ...more });
  const room = { id: 1, name: "Den", walls: a.shapeWalls("box", 120, 120), doors: [door(1, { kind: "window" }), door(2, { kind: "sliding" }), door(3, { kind: "single" }), door(4)], counters: [] };
  assert.deepEqual(plain(a.assertRooms([room])[0].doors), room.doors);
  assert.equal(a.assertRooms([{ ...room, doors: [door(1, { kind: "hatch" })] }])[0].doors[0].kind, undefined);
  assert.equal(a.assertRooms([{ ...room, doors: [door(1, { kind: "window", open: true })] }])[0].doors[0].kind, undefined);
  const swings = doors => (a.planMarkup({ ...room, doors }, [], { scale: 1 }).match(/A\d+ \d+/g) || []).join();
  assert.deepEqual(room.doors.map(d => swings([d])), ["", "", "A60 60", "A30 30,A30 30"], "only a chosen single door stays single when it is wide");
  assert.equal(a.planMarkup(room, [], { scale: 1 }).match(/plan-door window/g).length, 1);
  a.reshape(room, [], () => a.moveWall(room, room.walls[1], -80, 0));
  assert.deepEqual(plain(room.doors.map(d => [d.wall, d.width])), [[1, 40], [2, 60], [3, 40], [4, 60]], "a window shrinks with its wall");
});

test("token rights read as a sentence", () => {
  const a = app();
  assert.equal(a.tokenRights([]), "Read only");
  assert.equal(a.tokenRights(["change", "delete"]), "Read only");
  assert.equal(a.tokenRights(["panels"]), "Add breakers");
  assert.equal(a.tokenRights(["panels", "devices", "rooms", "change", "delete"]), "Add, change and delete breakers, outlets, room plans");
});

test("wire limits know copper and aluminum, and copper is assumed", () => {
  const a = app(), p = panel();
  a.configure(p); a.stubRendering();
  const c = p.circuits[0];
  Object.assign(c, { gauge: "6", amps: 55 });
  assert.equal(a.wireWords(c), "6 AWG");
  assert.equal(a.danger(c), false);
  a.changeCircuit(c, "metal", "aluminum");
  assert.equal(c.metal, "aluminum");
  p.ratings["5"] = 55; c.amps = 55;
  assert.equal(a.wireWords(c), "6 AWG aluminum");
  assert.match(a.wireAlert(c, 55), /55 A is above the 40 A reference for 6 AWG aluminum/);
  assert.equal(a.wireAlert(c, 40), "");
  // There is no 14 AWG aluminum, so the size is cleared instead of kept with the wrong limit.
  assert.doesNotMatch(a.gaugeOptions(c), /14 AWG/);
  a.changeCircuit(c, "metal", "");
  assert.equal("metal" in c, false);
  a.changeCircuit(c, "gauge", "14");
  a.changeCircuit(c, "metal", "aluminum");
  assert.equal(c.gauge, "");
  Object.assign(c, { gauge: "250", metal: undefined, amps: 200 });
  delete c.metal;
  assert.equal(a.wireWords(c), "250 kcmil");
  assert.equal(a.danger(c), false);
  assert.ok(a.wireAlert(c, 225));
});

test("a dismissed wire warning only covers the same breaker size and wire", () => {
  const a = app(), p = panel(), c = p.circuits[0];
  Object.assign(c, { amps: 60, gauge: "6", wireOk: { amps: 60, gauge: "6", at: "2026-01-02T03:04:05.006Z", by: "tester" } });
  p.ratings = { 5: 60, 6: 15 };
  const kept = a.assertPanel(JSON.parse(JSON.stringify(p))).circuits[0];
  assert.deepEqual(JSON.parse(JSON.stringify(kept.wireOk)), c.wireOk);
  assert.equal(a.danger(kept), false);
  assert.equal(a.wireAlert(kept, 60), "");
  assert.ok(a.wireAlert(kept, 70));
  assert.equal(a.danger({ ...kept, gauge: "8" }), true);
  assert.equal(a.danger({ ...kept, metal: "aluminum" }), true);
  for (const wrong of [{ amps: 0 }, { gauge: "7" }, { metal: "gold" }, { at: "today" }, { by: 5 }]) {
    const bad = JSON.parse(JSON.stringify(p));
    Object.assign(bad.circuits[0].wireOk, wrong);
    assert.throws(() => a.assertPanel(bad), /Invalid wire warning/);
  }
});

test("panels from 2 to 84 spaces are accepted", () => {
  const a = app();
  for (const spaces of [2, 8, 60, 84]) {
    const p = panel(spaces);
    p.spaces = spaces; p.circuits = []; p.points = []; p.ratings = {};
    assert.equal(a.assertPanel(p).spaces, spaces);
  }
  for (const spaces of [0, 7, 86]) {
    const p = panel(24);
    p.spaces = spaces; p.circuits = []; p.points = []; p.ratings = {};
    assert.throws(() => a.assertPanel(p));
  }
});

test("edits after a reload always go to the home that gets saved", () => {
  const storage = () => Object.defineProperties({}, {
    setItem: { value(key, text) { this[key] = text; } }, getItem: { value(key) { return this[key]; } }, removeItem: { value(key) { delete this[key]; } },
  });
  // The save got through, but the page closed before it cleared its own copy.
  const same = app({ localStorage: storage() });
  same.configure(panel());
  assert.deepEqual(plain(same.reopen([() => {}])), { taken: 0, attached: true, unsaved: false, left: 0 });
  // The save didn't get through.
  const newer = app({ localStorage: storage() });
  newer.configure(panel());
  assert.deepEqual(plain(newer.reopen([home => { home.panels[0].name = "Garage panel"; }])), { taken: 1, attached: true, unsaved: true, left: 0 });
  assert.equal(newer.homePanels()[0].name, "Garage panel");
});

test("what already exists can go on a map, also from another room", () => {
  const a = app(), p = panel(), child = panel();
  p.circuits = [{ ...p.circuits[0], id: 1, name: "Range plug", assignment: "5" }, { ...p.circuits[0], id: 2, name: "Hall lights", assignment: "3" }, { ...p.circuits[0], id: 3, name: "To the garage", assignment: "" }];
  p.points = [{ id: 1, circuitId: 2, name: "", kind: "light", number: 1, room: "Hall", location: "", spot: { x: 10, y: 10 } }, { id: 2, circuitId: null, name: "", kind: "outlet", number: 3, room: "Attic", location: "" },
    { id: 3, circuitId: 1, name: "All of them", room: "Hall", location: "", bottom: { circuitId: 2 } }, { id: 4, circuitId: 1, name: "Old", room: "Shed", location: "", spot: { x: 1, y: 1 } }];
  p.nextPointId = 9;
  Object.assign(child, { id: 9, name: "Garage", kind: "sub", parentPanelId: p.id, parentCircuitId: 3, circuits: [], points: [], ratings: {} });
  a.configure(p, [child]); a.stubRendering();
  a.plans([{ id: 1, name: "Hall", walls: [{ id: 1, x1: 0, y1: 0, x2: 96, y2: 0 }], doors: [], counters: [] }]);
  const list = room => a.existingItems(room).map(({ e, on }) => e.key + (on ? " on" : ""));
  assert.deepEqual([...list("Hall")], ["1:3", "1:4", "1:2", "1:1 on"], "what waits for a place comes first, then this room, and circuits are left out");
  const key = a.newPoint({ kind: "outlet", circuitId: 1 }, "Hall", { x: 5, y: 5 }, p), added = p.points.at(-1);
  assert.deepEqual([key, added.number, added.circuitId, added.verification.status, p.nextPointId], ["1:9", 1, 1, "unverified", 10]);
  assert.ok(list("Hall").includes("1:9 on"));
  added.name = "Renamed";
  a.undoAdding({ name: "Hall", made: key, as: "|1" });
  assert.deepEqual([p.points.length, added.spot], [5, undefined], "one that was named since only leaves the map");
  a.undoAdding({ name: "Hall", made: key, as: a.wordsOf(added) });
  assert.equal(p.points.length, 4);
  const moved = p.points[1];
  a.setRoom(moved, "Hall"); a.numberPoint(moved); moved.spot = { x: 7, y: 7 };
  assert.equal(moved.number, 1);
  a.undoAdding({ name: "Hall", moved: { key: "1:2", room: "Attic", number: 3, place: {} } });
  assert.deepEqual([moved.room, moved.number, moved.spot], ["Attic", 3, undefined], "back in its own room, with its own number");
});

test("something without a breaker that lost power joins the breaker that is confirmed", () => {
  const a = app(), p = panel(), c = p.circuits[0];
  p.points.push({ id: 2, circuitId: null, name: "Island outlet", location: "" }, { id: 3, circuitId: null, name: "Porch", location: "" });
  p.nextPointId = 4;
  a.configure(p); a.stubRendering();
  a.saveConfirm(c, new Set([1, 2]), new Set([2, 3]));
  assert.deepEqual(p.points.map(point => [point.circuitId, point.verification?.status || "unverified"]), [[1, "confirmed"], [1, "confirmed"], [null, "unverified"]]);
  assert.equal(a.canUndo(), true);
  a.undoMove();
  assert.deepEqual([...a.homePanels()[0].points.map(point => point.circuitId)], [1, null, null]);
});

test("a search keeps circuits apart from the outlets on them", () => {
  const a = app(), p = panel(), [c] = p.circuits, field = a.document.getElementById("findText"), results = a.document.getElementById("findResults");
  c.name = "Kitchen outlets"; c.assignment = "1"; c.amps = 20;
  p.points = [{ id: 1, circuitId: c.id, name: "Counter", room: "Kitchen", location: "" }];
  a.configure(p);
  const find = query => { field.value = query; a.renderFinder(); return results.innerHTML.split("<h3>").slice(1); };
  const [rooms, circuits, outlets, ...rest] = find("kitchen");
  assert.deepEqual([rooms, circuits, outlets].map(part => part.split(" <")[0]), ["Rooms", "Circuits", "Outlets, switches and lights"]);
  assert.equal(rest.length, 0);
  assert.match(circuits, /<span class="breaker-tag">1<i>20 A<\/i><\/span><span><strong>Kitchen outlets<\/strong><small>Circuit · 1 outlet<\/small>/);
  assert.doesNotMatch(circuits, /class="glyph/, "a circuit never looks like an outlet");
  assert.match(outlets, /class="glyph outlet".*<strong>Counter<\/strong><small>Kitchen · Breaker 1 · Kitchen outlets<\/small>/s);
  assert.deepEqual(find("circuit").map(part => part.split(" <")[0]), ["Circuits"], "the word finds circuits, not what is on them");
});

test("the sample house of the tour is a home like any other", () => {
  const a = app(), [home] = a.sampleBook().homes, [panel] = home.panels, floors = home.floors;
  a.assertPanel(panel); a.assertRooms(home.rooms); a.assertFloors(floors, home.rooms);
  assert.equal(floors.length, 2);
  assert.deepEqual([...new Set(floors.flatMap(f => f.rooms.map(r => r.room)))].sort((x, y) => x - y), [...home.rooms.map(r => r.id)].sort((x, y) => x - y), "every room is on a floor, once");
  assert.ok(floors.every(f => f.joins.length), "and the rooms are matched");
  const names = new Set(home.rooms.map(r => r.name));
  assert.equal(panel.points.filter(p => !names.has(p.room) || !p.spot).map(p => p.name).join(), "", "everything is on the map");
  // What the steps of the tour point at.
  for (const name of ["TV outlet", "Second kitchen switch", "Counter left"]) assert.ok(panel.points.some(p => p.name === name), name);
  for (const name of ["Living room", "Upstairs lights", "Kitchen lights"]) assert.ok(panel.circuits.some(c => c.name === name && c.assignment), name);
  assert.ok(names.has("Kitchen"));
  const two = panel.points.find(p => p.name === "Second kitchen switch"), links = new Set(panel.points.filter(p => p.link).map(p => p.link));
  assert.equal(panel.points.filter(p => p.switches?.includes(two.link)).map(p => p.room + " · " + p.name).join(), "Kitchen · Ceiling light left,Kitchen · Ceiling light right", "a switch for lights in another room");
  assert.ok(panel.points.filter(p => p.kind === "light").every(p => p.switches.length && p.switches.every(id => links.has(id))), "every light has a switch");
});

test("nothing from the tour reaches the server or stays in the browser", async () => {
  const asked = [], untouchable = new Proxy({}, { get() { throw Error("the tour used the browser's own storage"); } });
  const fetch = path => { asked.push(path); return Promise.resolve({ ok: true, json: async () => ({}) }); };
  const a = app({ location: { search: "?tour" }, localStorage: untouchable, sessionStorage: untouchable, fetch, AbortSignal });
  assert.equal(a.touring, true);
  a.signedIn();
  for (const store of a.stores()) { store.setItem("key", "value"); assert.equal(store.getItem("key"), "value"); store.removeItem("key"); assert.equal(store.getItem("key"), null); }
  for (const [path, method] of [["/api/homes/1", "PUT"], ["/api/homes/1", "DELETE"], ["/api/account/news", "POST"], ["/api/workspace", "GET"]]) await assert.rejects(a.api(path, method, {}), /sample house/);
  assert.deepEqual(asked, []);
  await a.api("/api/status");
  assert.deepEqual(asked, ["/api/status"]);
  assert.equal(app().touring, false);
});

test("a deletion can be undone until something else changes", () => {
  const a = app(), p = panel(), child = panel();
  Object.assign(child, { id: 9, name: "Garage", kind: "sub", parentPanelId: p.id, parentCircuitId: 1, circuits: [], points: [], ratings: {} });
  a.configure(p, [child]); a.stubRendering();
  const before = JSON.stringify([p, child]);
  const names = () => p.circuits.map(c => c.name).join();
  a.changeWithUndo("Deleted.", () => a.deleteCircuitRecord(p.circuits[0]));
  assert.equal(names(), "Lights");
  assert.equal(child.parentCircuitId, null);
  assert.equal(a.canUndo(), true);
  a.undoMove();
  assert.equal(JSON.stringify(a.homePanels()), before);
  assert.equal(a.canUndo(), false);
  a.changeWithUndo("Deleted.", () => a.deleteCircuitRecord(a.homePanels()[0].circuits[0]));
  a.homePanels()[0].name = "Changed since";
  assert.equal(a.canUndo(), false);
  a.undoMove();
  assert.equal(a.homePanels()[0].circuits.length, 1);
});

test("a report of an issue has the version and the device, and nothing about the home", () => {
  const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
  const chrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
  const a = app({ URL, navigator: { userAgent: safari, maxTouchPoints: 5 }, innerWidth: 402, innerHeight: 874 });
  assert.equal(a.deviceWords(mac), "Mac, Safari 26.0");
  assert.equal(a.deviceWords(mac, 5), "iPad, Safari 26.0");
  assert.equal(a.deviceWords(chrome), "Windows, Chrome 143");
  assert.equal(a.deviceWords(chrome + " Edg/143.0.0.0"), "Windows, Edge 143");
  assert.equal(a.deviceWords("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"), "Linux, Firefox 140");
  assert.equal(a.deviceWords("something else"), "");
  const form = "https://github.com/chasemsutton/panelbook/issues/new?template=issue.yml";
  const url = new URL(a.reportLink(a.reportLink(form, false), false));
  assert.deepEqual([...url.searchParams], [["template", "issue.yml"], ["setup", "On a server"], ["device", "iPhone, Safari 26.1, 402 × 874"]]);
  const html = fs.readFileSync(path.join(__dirname, "../program/panelbook.html"), "utf8");
  assert.ok(html.includes(`id="reportBtn" class="button" href="${form}" target="_blank" rel="noopener noreferrer"`));
  const fields = fs.readFileSync(path.join(__dirname, "../.github/ISSUE_TEMPLATE/issue.yml"), "utf8");
  for (const id of ["version", "setup", "device"]) assert.match(fields, new RegExp(`- type: input\\r?\\n    id: ${id}\\b`));
});

test("a new name typed over a circuit can rename it instead of taking it off its breaker", () => {
  const a = app(), p = panel(), dialog = a.document.getElementById("reviewDialog"), [old] = p.circuits;
  const button = id => Object.assign(a.document.getElementById(id), { classList: { toggle() {} } });
  let close;
  Object.assign(dialog, { addEventListener(type, run) { close = run; }, showModal() {} });
  for (const id of ["reviewConfirm", "reviewRename"]) button(id);
  a.configure(p); a.stubRendering(true);
  const key = old.assignment, linked = p.points.filter(q => q.circuitId === old.id).length;
  const type = name => a.commitName({ value: name, closest: () => ({ dataset: { key } }), setAttribute() {}, removeAttribute() {}, parentElement: { querySelector: () => ({}) } });
  const answer = value => { dialog.returnValue = value; close(); };
  const was = old.name, all = p.circuits.length;
  type("Something else");
  assert.equal(a.document.getElementById("reviewTitle").textContent, `Rename “${was}”?`);
  assert.equal(a.document.getElementById("reviewRename").hidden, false);
  answer("cancel");
  assert.deepEqual([old.name, old.assignment, p.circuits.length], [was, key, all]);
  type("Something else");
  answer("rename");
  assert.deepEqual([old.name, old.assignment, p.circuits.length], ["Something else", key, all]);
  assert.equal(p.points.filter(q => q.circuitId === old.id).length, linked);
  type("Another one");
  answer("confirm");
  assert.deepEqual([old.name, old.assignment, p.circuits.length, p.circuits[all].name, p.circuits[all].assignment], ["Something else", "", all + 1, "Another one", key]);
});
