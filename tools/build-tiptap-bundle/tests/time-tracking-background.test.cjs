const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { performance } = require('node:perf_hooks');
require('fake-indexeddb/auto');
const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main');
let clock = +new Date(2026, 11, 8, 12);
const realNow = Date.now;
const event = () => ({ handlers: [], addListener(fn) { this.handlers.push(fn); } });
function fixture(count) {
 const reads = [];
 const local = {}, session = {}, alarms = new Map(), counters = { localWrites: 0, sessionWrites: 0, treeReads: 0, tabReads: 0 };
 const tabs = new Map([[1, { id: 1, windowId: 1, active: true, url: 'https://unbookmarked.test/' }]]);
 let tree = [{ id: '0', children: [{ id: '1', title: 'Folder', children: Array.from({length:count},(_,i)=>({ id:String(i+10), title:`Bookmark ${i}`, url:`https://bookmarks.test/${i}` })) }] }];
 const area = (values, key) => ({
   async get(keys) { if(values === local) reads.push(keys); const out = {}; for (const k of Array.isArray(keys) ? keys : [keys]) if (k in values) out[k] = structuredClone(values[k]); return out; },
   async set(entries) { counters[key]++; Object.assign(values, structuredClone(entries)); },
   async remove(keys) { counters[key]++; for (const k of Array.isArray(keys) ? keys : [keys]) delete values[k]; }
 });
 const api = {
 runtime:{ contexts:[{documentId:'page-a'}],async getContexts(){return api.runtime.contexts;},id:'test', onMessage:event(), onStartup:event(), onInstalled:event() },
 storage:{ local:area(local,'localWrites'), session:area(session,'sessionWrites'), onChanged:event() },
 bookmarks:{ async getTree(){ counters.treeReads++;return structuredClone(tree); } },
 tabs:{ async query(){ counters.tabReads++; return [...tabs.values()].map(x=>({...x})); },async get(id){ counters.tabReads++;return {...tabs.get(id)}; },onCreated:event(),onUpdated:event(),onActivated:event(),onRemoved:event(),onDetached:event(),onAttached:event() },
 windows:{ async getLastFocused(){return { id:1, focused:true };},onFocusChanged:event(),onRemoved:event() },
 idle:{ async queryState(){return api.idle.state;},state:'active',setDetectionInterval(){},onStateChanged:event() },
 alarms:{async get(name){return alarms.get(name);},async create(name,value){alarms.set(name,value);},async clear(name){alarms.delete(name);},onAlarm:event() }
 };
 for (const name of ['onCreated','onRemoved','onChanged','onMoved','onChildrenReordered','onImportBegan','onImportEnded']) api.bookmarks[name]=event();
 const message = (command, rest={}) => new Promise((resolve,reject)=>{
   const fn=api.runtime.onMessage.handlers[0];
   fn({ action:'bcs-time-tracking', command,...rest },{ id:'test', documentId:'page-a' },result=>result.success?resolve(result):reject(new Error(result.error)));
 });
 const emit = async (event,...args)=>{ for(const fn of event.handlers) await fn(...args); return message('read'); };
 return {api,local,reads,session,alarms,counters,tabs,message,emit,setTree:v=>{tree=v;}};
}
test('worker event accounting, unified bookmark references, cleanup, recovery and hot-path performance', async t=>{
 Date.now=()=>clock;
 global.BroadcastChannel=class {postMessage(){} addEventListener(){}};
 const f=fixture(10000); global.chrome=f.api;
 const load=()=>import(pathToFileURL(path.join(root,'time_tracker_bg.js')).href+`?test=${Math.random()}`);
 const started=performance.now(); await load(); await f.message('read'); const coldMs=performance.now()-started;
 const initialWrites=f.counters.sessionWrites, initialReads=f.counters.treeReads;
 const elapsed=[];
 for(let i=0;i<200;i++) {const start=performance.now(); await f.emit(f.api.tabs.onActivated,{tabId:1,windowId:1}); elapsed.push(performance.now()-start);}
 assert.equal(f.counters.sessionWrites,initialWrites,'non-bookmark events do not write session storage');
 assert.equal(f.counters.treeReads,initialReads,'hot events do not rescan 10k bookmarks');
 assert.equal(f.alarms.size,0,'no periodic alarm for ordinary browsing');
 assert.equal((await f.message('read')).records.length,0);
 f.tabs.set(1,{id:1,windowId:1,active:true,url:'https://bookmarks.test/0'});
 await f.emit(f.api.tabs.onUpdated,1,{url:'https://bookmarks.test/0'},f.tabs.get(1));
 clock+=5000;
 const first=await f.message('read'); assert.equal(first.pending['bookmarks.test/0'][Object.keys(first.pending['bookmarks.test/0'])[0]][1],5000);
 const subset = { urls:['bookmarks.test/0'], ifGeneration:first.generation, ifRevision:first.revision };
 const hit = await f.message('read',subset);
 assert.equal(hit.mode,'unchanged');
 assert.equal(hit.records,null);
 assert.deepEqual(hit.pending,first.pending);
 await f.emit(f.api.windows.onFocusChanged,-1); clock+=10000; await f.emit(f.api.windows.onFocusChanged,1);
 clock+=5000; await f.emit(f.api.alarms.onAlarm,{name:'bcs-time-tracking-flush'});
 let row=(await f.message('read')).records[0];
 const fresh = await f.message('read',subset);
 assert.equal(fresh.mode,'subset');
 assert.deepEqual(fresh.records,[row]);
 let tuple=Object.values(row.recentDays)[0]; assert.equal(tuple[0],15000);assert.equal(tuple[1],10000);assert.equal(tuple[2],1);
 assert.deepEqual((await f.message('overview')).activeSessions[0].totals, tuple, 'session totals survive the checkpoint that empties pending');
 const oldSession=structuredClone(f.session.bcs_active_tracking_sessions);
 // Restore the pending pre-commit journal: database position prevents double writes.
 oldSession.pending={'bookmarks.test/0':{[Object.keys(row.recentDays)[0]]:[999999,999999,10,clock]}};
 f.session.bcs_active_tracking_sessions=oldSession;
 for(const group of [f.api.runtime,f.api.tabs,f.api.windows,f.api.idle,f.api.alarms,f.api.bookmarks,f.api.storage]) for(const value of Object.values(group)) if(value?.handlers) value.handlers=[];
 await load(); await f.message('read');
 assert.deepEqual((await f.message('read')).records[0].recentDays,row.recentDays);
 assert.deepEqual((await f.message('overview')).activeSessions[0].totals, tuple, 'worker restart restores session totals from the committed position');
 f.api.idle.state='idle';await f.emit(f.api.idle.onStateChanged,'idle');
 clock+=8*3600000;
 f.api.idle.state='active';await f.emit(f.api.idle.onStateChanged,'active');
 const afterAbsence=Object.values((await f.message('read')).records[0].recentDays)[0];
 assert.equal(afterAbsence[0],tuple[0]+30*60000*.8,'idle-to-active event caps the entire 8-hour absence');
 assert.equal(afterAbsence[1],tuple[1],'idle time never becomes pure active time');

 await f.message('references-begin');
 const writesBeforeBurst=f.counters.sessionWrites;
 for(let i=0;i<1000;i++) for(const handler of f.api.bookmarks.onCreated.handlers) handler();
 await f.message('read');
 assert.equal(f.counters.sessionWrites,writesBeforeBurst,'bulk structural events do not rewrite a suspended journal');
 await assert.rejects(f.message('clear',{operationId:'during-import',unbookmarked:true}),/not-ready/);
 await f.message('references-end');
 await f.message('references-begin');
 f.api.runtime.contexts=[];
 await f.emit(f.api.alarms.onAlarm,{name:'bcs-time-tracking-rebuild'});
 assert.equal((await f.message('overview')).referencesReady,true,'closed import page releases its hold');
 f.api.runtime.contexts=[{documentId:'page-a'}];
 const beforeHistorySignals=structuredClone((await f.message('read')).records);
 await f.emit(f.api.storage.onChanged,{canvas_history_purged_at:{newValue:clock},canvas_history_overflow_at:{newValue:clock}},'local');
 assert.deepEqual((await f.message('read')).records,beforeHistorySignals,'browser history signals never clear tracking');
 f.local.bcs_time_tracking_blocked={bookmarks:['bookmarks.test/0']};
 await f.emit(f.api.storage.onChanged,{bcs_time_tracking_blocked:{newValue:f.local.bcs_time_tracking_blocked}},'local');
 clock+=10000;
 await f.message('clear',{operationId:'keep-blocked',unbookmarked:true});
 assert.equal((await f.message('read')).records.length,1,'legacy blocked URL remains tracked');
 assert.equal((await f.message('overview')).lastClearedRange,'unbookmarked');
 assert.equal((await f.message('overview')).activeSessions.length,1,'legacy exclusions are ignored');
 f.local.bcs_time_tracking_settings={enabled:true,trackTempSections:false};
 f.local['bcs:canvas']={nodes:[{id:'temp',type:'file',file:'临时栏目/temp.json'}]};
 f.local['bcs:section:temp']={items:[{type:'bookmark',url:'https://bookmarks.test/0'}]};
 f.setTree([{id:'0',children:[]}]);
 await f.emit(f.api.bookmarks.onRemoved,'1');
 await f.emit(f.api.storage.onChanged,{'bcs:canvas':{newValue:f.local['bcs:canvas']}},'local');
 await f.emit(f.api.alarms.onAlarm,{name:'bcs-time-tracking-rebuild'});
 const beforeLayout = { ...f.counters }, readsBeforeLayout=f.reads.length;
 for(let i=0;i<100;i++) await f.emit(f.api.storage.onChanged, {'bcs:canvas':{oldValue:f.local['bcs:canvas'],newValue:{nodes:[{...f.local['bcs:canvas'].nodes[0],x:i,y:i*2,width:500}]}}}, 'local');
 assert.equal(f.counters.treeReads,beforeLayout.treeReads,'layout does not read the permanent tree');
 assert.equal(f.counters.sessionWrites,beforeLayout.sessionWrites,'layout never pauses or journals tracking');
 assert.equal(f.reads.length,readsBeforeLayout,'layout does not read section storage');
 f.tabs.set(2,{id:2,windowId:1,active:false,url:'https://new.test/'});
 await f.emit(f.api.tabs.onCreated,f.tabs.get(2));
 assert.equal((await f.message('overview')).activeSessions.some(s=>s.canonicalUrl==='new.test'),false,'an unsaved open page is not tracked');
 const oldCanvas=f.local['bcs:canvas'];
 f.local['bcs:canvas']={nodes:[...oldCanvas.nodes,{id:'new',type:'file',file:'临时栏目/new.json'}]};
 f.local['bcs:section:new']={items:[{type:'bookmark',url:'https://new.test/'}]};
 await f.emit(f.api.storage.onChanged,{'bcs:canvas':{oldValue:oldCanvas,newValue:f.local['bcs:canvas']}},'local');
 assert.equal((await f.message('overview')).activeSessions.some(s=>s.canonicalUrl==='new.test'),true,'adding an already open page to a temporary section starts tracking');
 f.tabs.delete(2); await f.emit(f.api.tabs.onRemoved,2);
 assert.deepEqual(f.reads.slice(readsBeforeLayout),[['bcs:section:new']],'only an added shard is read');
 assert.equal(f.counters.treeReads,beforeLayout.treeReads,'adding a section reuses the permanent URL set');
 await f.emit(f.api.storage.onChanged,{'bcs:canvas':{oldValue:f.local['bcs:canvas'],newValue:f.local['bcs:canvas']},'bcs:section:new':{newValue:{items:[]}}},'local');
 assert.equal(f.counters.treeReads,beforeLayout.treeReads,'same-ID layout does not mask a section content event');
 await f.message('clear',{operationId:'keep-temp',unbookmarked:true});
 assert.equal((await f.message('read')).records.length,1,'temporary reference preserves ledger after permanent removal');
 assert.equal((await f.message('overview')).activeSessions.length,1,'legacy trackTempSections=false does not exclude temporary bookmarks');
 await f.message('clear',{operationId:'all',range:{clearAll:true}});
 assert.equal((await f.message('read')).records.length,0);
 assert.equal((await f.message('overview')).lastClearedRange,'all');
 await f.message('clear',{operationId:'all',range:{clearAll:true}});
 assert.equal((await f.message('read')).records.length,0);
 const day=Math.floor(Date.UTC(new Date(clock).getFullYear(),new Date(clock).getMonth(),new Date(clock).getDate())/86400000);
 await f.message('clear',{operationId:'last-seven',range:{startDayNum:day-6,endDayNum:day+1},cleanupRange:'7'});
 const cleared=await f.message('overview');
 assert.equal(cleared.lastClearedRange,'7'); assert.equal(cleared.lastClearedAt,clock);
 await assert.rejects(f.message('clear',{operationId:'bad-range',range:{startDayNum:day,endDayNum:day},cleanupRange:'1'}),/invalid-time-range/);
 assert.equal((await f.message('overview')).lastClearedRange,'7','failed cleanup leaves successful operation information intact');
 assert.equal(f.counters.localWrites,0,'tracking never modifies bookmark structures or chrome.storage.local totals');

 // 1) 15s redirect attribution survives SW cold restart + reference rebuild, then ends on post-15s navigation
 f.setTree([{ id: '0', children: [{ id: '1', title: 'Folder', children: [{ id: '10', title: 'Shortlink', url: 'https://short.test/jump' }] }] }]);
 f.local.bcs_time_tracking_blocked = {};
 await f.emit(f.api.bookmarks.onCreated, '10');
 await f.emit(f.api.alarms.onAlarm, { name: 'bcs-time-tracking-rebuild' });
 f.tabs.set(1, { id: 1, windowId: 1, active: true, url: 'https://short.test/jump' });
 await f.emit(f.api.tabs.onUpdated, 1, { url: 'https://short.test/jump' }, f.tabs.get(1));
 clock += 2000;
 f.tabs.set(1, { id: 1, windowId: 1, active: true, url: 'https://landing.test/article' });
 await f.emit(f.api.tabs.onUpdated, 1, { url: 'https://landing.test/article' }, f.tabs.get(1));
 clock += 180000; // 3 minutes later: simulate MV3 SW restart while still on landing.test/article
 for (const group of [f.api.runtime, f.api.tabs, f.api.windows, f.api.idle, f.api.alarms, f.api.bookmarks, f.api.storage]) for (const value of Object.values(group)) if (value?.handlers) value.handlers = [];
 await load();
 const overviewAfterRestart = await f.message('overview');
 assert.equal(overviewAfterRestart.activeSessions.length, 1, 'redirect-attributed tab stays tracked across SW restart');
 assert.equal(overviewAfterRestart.activeSessions[0].canonicalUrl, 'short.test/jump');
 clock += 5000;
 f.tabs.set(1, { id: 1, windowId: 1, active: true, url: 'https://landing.test/other-page' });
 await f.emit(f.api.tabs.onUpdated, 1, { url: 'https://landing.test/other-page' }, f.tabs.get(1));
 assert.equal((await f.message('overview')).activeSessions.length, 0, 'navigating away after 15s ends redirect attribution');

 // 2) boundSleepGap: 8h ACTIVE sleep woken with idle='active' caps at 60s; 12m BACKGROUND -> idle keeps full 12m
 f.tabs.set(1, { id: 1, windowId: 1, active: true, url: 'https://short.test/jump' });
 await f.emit(f.api.tabs.onUpdated, 1, { url: 'https://short.test/jump' }, f.tabs.get(1));
 clock += 5000;
 await f.emit(f.api.alarms.onAlarm, { name: 'bcs-time-tracking-flush' });
 const beforeSleep = Object.values((await f.message('read')).records.find(r => r.canonicalUrl === 'short.test/jump').recentDays).reduce((s, x) => s + x[1], 0);
 clock += 8 * 3600000; // 8-hour OS sleep while ACTIVE, woken directly with idle === 'active'
 f.api.idle.state = 'active';
 await f.emit(f.api.alarms.onAlarm, { name: 'bcs-time-tracking-flush' });
 const afterSleep = Object.values((await f.message('read')).records.find(r => r.canonicalUrl === 'short.test/jump').recentDays).reduce((s, x) => s + x[1], 0);
 assert.equal(afterSleep - beforeSleep, 60000, '8h ACTIVE sleep gap woken with active user input caps at 1 minute');

 f.tabs.set(2, { id: 2, windowId: 1, active: true, url: 'https://unbookmarked.test/reading' });
 f.tabs.set(1, { id: 1, windowId: 1, active: false, url: 'https://short.test/jump' });
 await f.emit(f.api.tabs.onActivated, { tabId: 2, windowId: 1 });
 const beforeBg = Object.values((await f.message('read')).records.find(r => r.canonicalUrl === 'short.test/jump').recentDays).reduce((s, x) => s + x[0], 0);
 clock += 12 * 60000; // 12 minutes normal background dwell (no 3-min alarm), then idle
 f.api.idle.state = 'idle';
 await f.emit(f.api.idle.onStateChanged, 'idle');
 const afterBg = Object.values((await f.message('read')).records.find(r => r.canonicalUrl === 'short.test/jump').recentDays).reduce((s, x) => s + x[0], 0);
 assert.equal(afterBg - beforeBg, 12 * 60000 * 0.1, 'normal 12m BACKGROUND segment before idle is not truncated to 1m');

 // Moving an existing tracked tab must survive closure of its former window.
 f.api.idle.state='active'; await f.emit(f.api.idle.onStateChanged,'active');
 f.tabs.set(1,{id:1,windowId:1,active:true,url:'https://short.test/jump'});
 await f.emit(f.api.tabs.onActivated,{tabId:1,windowId:1});
 await f.emit(f.api.tabs.onDetached,1,{oldWindowId:1});
 f.tabs.set(1,{id:1,windowId:2,active:true,url:'https://short.test/jump'});
 await f.emit(f.api.windows.onRemoved,1);
 await f.emit(f.api.tabs.onAttached,1,{newWindowId:2});
 await f.emit(f.api.tabs.onActivated,{tabId:1,windowId:2});
 await f.emit(f.api.windows.onFocusChanged,2);
 let moved=(await f.message('overview')).activeSessions[0];
 assert.equal(moved.tabs[0].windowId,2);
 assert.equal(moved.state,'ACTIVE');
 await f.emit(f.api.bookmarks.onChanged,'10',{title:'Renamed'});
 await f.emit(f.api.alarms.onAlarm,{name:'bcs-time-tracking-rebuild'});
 const beforeCosmetic={...f.counters};
 const beforeCosmeticToken=(await f.message('overview')).overviewToken;
 await f.emit(f.api.bookmarks.onMoved,'10',{parentId:'99',oldParentId:'1'});
 await f.emit(f.api.bookmarks.onChildrenReordered,'1',{childIds:['10']});
 assert.deepEqual(f.counters,beforeCosmetic,'moving and sorting never scan, suspend or write tracking');
 assert.equal((await f.message('overview')).overviewToken,beforeCosmeticToken);
 clock+=5000;
 const baseline=await f.message('overview');
 const incremental=await f.message('overview',{overviewToken:baseline.overviewToken});
 assert.equal(incremental.records,null,'unchanged overview does not fetch/transfer the ledger');
 assert.ok(incremental.pending['short.test/jump'],'live deltas are still returned');
 await f.message('clear',{operationId:'invalidate-overview',range:{clearAll:true}});
 assert.ok(Array.isArray((await f.message('overview',{overviewToken:baseline.overviewToken})).records),'clear invalidates the snapshot');

 // Concurrent clients submit intent, not stale snapshots. Different fields/rules survive.
 await Promise.all([
   f.message('settings-update',{update:{enabled:false}}),
   f.message('settings-update',{update:{metricMode:'composite'}})
 ]);
 assert.equal(f.local.bcs_time_tracking_settings.enabled,false);
 assert.equal(f.local.bcs_time_tracking_settings.metricMode,'composite');
 await assert.rejects(f.message('settings-update',{update:{metricMode:'active'}}),/invalid-tracking-setting/);
 await assert.rejects(f.message('settings-update',{update:{enabled:'yes'}}),/invalid-tracking-setting/);

 elapsed.sort((a,b)=>a-b);
 t.diagnostic(JSON.stringify({bookmarks:10000,events:200,coldMs:+coldMs.toFixed(2),hotP50Ms:+elapsed[100].toFixed(3),hotP95Ms:+elapsed[190].toFixed(3),nonBookmarkSessionWrites:initialWrites,treeReads:f.counters.treeReads}));
 Date.now=realNow;
});
