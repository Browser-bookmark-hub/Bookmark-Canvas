const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');const {pathToFileURL}=require('node:url');
require('fake-indexeddb/auto');
const root=path.resolve(__dirname,'../../../Bookmark-Canvas-main/history_html');
let clock=+new Date(2026,11,8,12), hold=null;
const visits=[{visitId:'old',visitTime:clock-10000,transition:'link'}];
const storage={};
const chrome={runtime:{},bookmarks:{getTree:cb=>cb([{id:'0',children:[{id:'1',url:'https://example.test/',title:'Example'}]}])},
 history:{getVisits:async({url},cb)=>{const snapshot=structuredClone(visits);if(hold) await hold;cb(snapshot);},search:(q,cb)=>cb(visits.some(v=>v.visitTime>=q.startTime&&v.visitTime<=(q.endTime||Infinity))?[{url:'https://example.test/',title:'Example',lastVisitTime:clock-10000,visitCount:visits.length}]:[])},
 storage:{local:{get:(keys,cb)=>cb(Object.fromEntries(keys.filter(k=>k in storage).map(k=>[k,storage[k]]))),set:(data,cb)=>{Object.assign(storage,data);cb?.();}}}};
async function page(){
 const {openSearchDb}=await import(pathToFileURL(path.join(root,'search/open_search_db.js')));
 const context=vm.createContext({console,Map,Set,URL,Promise,structuredClone,Date:class extends Date{static now(){return clock;}},chrome,
 setTimeout:(fn,ms)=>{const timer=setTimeout(fn,ms);timer.unref();return timer;},clearTimeout,addEventListener(){},dispatchEvent(){},Event:class{},
 BookmarkCanvasIdb:{openDB(){},openSearchDb},__bookmarkCanvasSearchStateReady:true,
 TimeTrackingClient:{ensure:async()=>new Map([['example.test',{wakeCount:4,activeTimeMs:9000}]]),loadSingle:async()=>new Map([['example.test',{wakeCount:4,activeTimeMs:9000}]]),get:()=>new Map(),release(){}},
 });
 context.window=context; context.globalThis=context;
 for(const file of ['tracking/canonical_url.js','search/search_index_db.js','search/history_stats_service.js']) vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),context);
 return context;
}
test('visit reset persists atomically; old page/tasks and new bookmarks cannot refill old history; time stays separate',async()=>{
 const a=await page(), b=await page();
 await a.HistoryStatsService.ensureMetrics();
 assert.equal((await a.HistoryStatsService.getSingleUrlHistoryStats('https://example.test/')).visitCount,1);
 const old=await a.SearchIndexDb.getBookmarkVisitStats();
 const originalGet=IDBObjectStore.prototype.get;let fullReads=0;
 IDBObjectStore.prototype.get=function(key){if(key==='bookmark_visit_analytics')fullReads++;return originalGet.call(this,key);};
 try {
   for(let i=0;i<10;i++){await a.HistoryStatsService.getSingleUrlHistoryStats('https://example.test/');await a.HistoryStatsService.ensureMetrics();}
   assert.equal(fullReads,0,'warm info and search read only small reset metadata');
 } finally { IDBObjectStore.prototype.get=originalGet; }

 let resume;hold=new Promise(resolve=>resume=resolve);
 clock+=60000;
 const inFlight=a.HistoryStatsService.performIncrementalDeltaSync();
 await new Promise(resolve=>setImmediate(resolve));
 clock+=1000;await b.HistoryStatsService.resetVisitStats();
 assert.equal(await a.SearchIndexDb.saveBookmarkVisitStats(old),false,'transaction rejects a pre-reset snapshot');
 assert.equal(await a.SearchIndexDb.saveBookmarkVisitStats(null),false,'cache clearing cannot erase reset boundary');
 resume();hold=null;await inFlight;
 const metrics=await a.HistoryStatsService.ensureMetrics();
 assert.equal(a.HistoryStatsService.getBookmarkStatsFromIndex({url:'https://example.test/'},metrics).visitCount,0);
 assert.equal(a.HistoryStatsService.getBookmarkStatsFromIndex({url:'https://example.test/'},metrics).wakeCount,4);
 await a.HistoryStatsService.seedNewBookmarks([{url:'https://example.test/',title:'Re-added'}]);
 await a.HistoryStatsService.performIncrementalDeltaSync();
 const cold=await page();
 const single=await cold.HistoryStatsService.getSingleUrlHistoryStats('https://example.test/');
 assert.equal(single.visitCount,0);assert.equal(single.lastVisitTime,0);assert.equal(single.activeTimeMs,9000);
 const saved=await cold.SearchIndexDb.getBookmarkVisitStats();assert.ok(saved.meta.manualResetAt>0);
 const exported=await cold.SearchIndexDb.readVisitLedgerForExport();
 assert.equal(exported.meta.manualResetAt, saved.meta.manualResetAt);
 assert.equal(exported.meta.savedAt, exported.record.meta.savedAt);
 const small=await cold.SearchIndexDb.getBookmarkVisitMeta();
 assert.equal(small.manualResetAt,saved.meta.manualResetAt);assert.equal(small.savedAt,saved.meta.savedAt);
 const {openSearchDb}=await import(pathToFileURL(path.join(root,'search/open_search_db.js')));const db=await openSearchDb();
 await db.delete('meta','bookmark_visit_analytics_meta');
 assert.deepEqual(structuredClone(await cold.SearchIndexDb.getBookmarkVisitMeta()),structuredClone(small),'old v3 snapshots migrate the reset boundary');

 assert.equal(visits.length,1,'browser history is untouched');
 clock+=1000;visits.push({visitId:'new',visitTime:clock,transition:'link'});
 assert.equal((await cold.HistoryStatsService.getSingleUrlHistoryStats('https://example.test/')).visitCount,1);
});
