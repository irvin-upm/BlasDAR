// Node-only tests using a simulated official calendar page and Chrome APIs.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const path=require('node:path'), root=path.join(__dirname,'../chrome_extension');
const load=n=>fs.readFileSync(path.join(root,n),'utf8');
(async()=>{
 const fixture={dataset:{eventId:'123',eventTitle:'Assignment is due',eventEventtype:'due',eventComponent:'mod_assign',courseId:'42'},querySelector:s=>s.includes('/course/')?{textContent:'Database'}:s.includes('/mod/')?{getAttribute:()=>'/mod/assign/view.php?id=123&sesskey=SHOULD_NOT_LEAK'}:null};
 const monthRequests=[];let failMonth=null;
 class FixedDate extends Date {constructor(...args){super(...(args.length?args:['2026-12-02T10:00:00+08:00']));}static now(){return Date.now();}}
 const ts=s=>Date.parse(s)/1000;
 function link(id,title,kind='due',component='mod_assign') {return {dataset:{eventId:id},querySelector:()=>({textContent:title}),getAttribute:k=>k==='title'?title:'/calendar/view.php?view=day',closest:()=>({dataset:{eventEventtype:kind,eventComponent:component}})};}
 const rows={'2026-12':[[2,link('123','Assignment is due')]],'2027-03':[[15,link('456','Project is due')],[15,link('456','Project is due')]],'2027-06':[[2,link('789','Quiz closes','close','mod_quiz')],[3,link('790','Beyond range is due')]]};
 const details={'123':{id:123,timestart:1796399940},'456':{id:456,name:'Project is due',eventtype:'due',component:'mod_assign',timestart:ts('2027-03-15T23:59:00+08:00'),course:{id:99,fullname:'Software Engineering'},url:'https://putrablastdk.upm.edu.my/mod/assign/view.php?id=456&sesskey=private'}};
 const page={location:{origin:'https://putrablastdk.upm.edu.my',pathname:'/calendar/view.php'},document:{querySelector:s=>s==='.calendarwrapper'?{}:null,querySelectorAll:()=>[fixture]},window:{M:{cfg:{userid:123}},require:(mods,callback)=>callback({call:cs=>cs.map(c=>Promise.resolve({event:details[c.args.eventid]}))})},URL,Intl,Date:FixedDate,Promise,Map,Set,setTimeout,clearTimeout,AbortSignal,console,
 fetch:async url=>{const t=new Date(Number(new URL(url).searchParams.get('time'))*1000),k=t.toISOString().slice(0,7);monthRequests.push(k);return {ok:k!==failMonth,text:async()=>k};},
 DOMParser:class{parseFromString(k){const [year,month]=k.split('-').map(Number);const cells=(rows[k]||[[1,null]]).map(([d,l])=>({dataset:{dayTimestamp:String(Date.UTC(year,month-1,d,4)/1000)},querySelectorAll:()=>l?[l]:[]}));return {querySelector:()=>({dataset:{month:String(month),year:String(year)},querySelectorAll:()=>cells})};}}
 };
 vm.createContext(page);vm.runInContext(load('scraper.js'),page);
 const result=await page.scrapeCalendar(null);assert.equal(result.status,'done');assert.equal(result.events.length,3);assert.deepEqual(monthRequests,['2026-12','2027-01','2027-02','2027-03','2027-04','2027-05','2027-06']);assert.equal(result.events[0].due_date,'2026-12-04T15:59:00.000Z');assert.equal(result.events[0].activity_url,'https://putrablastdk.upm.edu.my/mod/assign/view.php?id=123');assert.equal(result.events.find(e=>e.id==='456').course,'Software Engineering');assert.equal(result.events.find(e=>e.id==='789').due_date,'2027-06-02');assert.equal(result.events.find(e=>e.id==='790'),undefined);assert.equal((await page.scrapeCalendar('999')).status,'error');
 failMonth='2027-03';assert.equal((await page.scrapeCalendar(null)).status,'error');failMonth=null;
 console.log('PASS: six-month horizon, exact timestamps, date-only fallback, deduplication, out-of-range exclusion, failed month rejection, URL minimization, account mismatch');
 let handler;let sequence=100;const stored={},tabs=new Map();let fixtureAccount='123';
 const chrome={runtime:{id:'test',getManifest:()=>({version:'1.0.0'}),onMessage:{addListener:fn=>handler=fn}},storage:{session:{get:async()=>structuredClone(stored),set:async data=>Object.assign(stored,structuredClone(data))}},tabs:{create:async opts=>{const id=sequence++;tabs.set(id,{id,url:opts.url,status:'complete'});return{id};},get:async id=>tabs.get(id),remove:async id=>tabs.delete(id),update:async(id,opts)=>Object.assign(tabs.get(id),opts),onRemoved:{addListener:()=>{}}},scripting:{executeScript:async opts=>[{result:opts.args[0]&&opts.args[0]!==fixtureAccount?{status:'error',message:'Account changed'}:{status:'done',events:result.events,account:fixtureAccount}}]},alarms:{create:()=>{},onAlarm:{addListener:()=>{}}}};
 const worker={chrome,crypto:require('node:crypto').webcrypto,URL,Date,Promise,Map,Set,console};vm.createContext(worker);worker.importScripts=(...files)=>files.forEach(f=>vm.runInContext(load(f),worker));vm.runInContext(load('background.js'),worker);
 const a={id:'test',frameId:0,tab:{id:1},documentId:'a',url:'http://127.0.0.1:8765/'},b={...a,tab:{id:2},documentId:'b'};
 const call=(msg,sender=a)=>new Promise(resolve=>{if(handler(msg,sender,resolve)===false)resolve(null);});
 assert.equal(await call({action:'ping'},{...a,url:'https://evil.example/'}),null);
 const j=await call({action:'start'});assert.equal(j.status,'waiting');assert.equal((await call({action:'poll',job:j.job},b)).status,'error');
 const r=await call({action:'poll',job:j.job});assert.equal(r.status,'done');assert.equal(r.canRefresh,true);assert.equal(r.account,undefined);assert.equal(tabs.size,0);
 const refresh=await call({action:'start',refresh:true,background:true});fixtureAccount='456';assert.equal((await call({action:'poll',job:refresh.job})).status,'error');
 const another=await call({action:'start',refresh:true,background:true});for(const tab of tabs.values())tab.url='https://upm-id-hdc.upm.edu.my/sso/login';assert.equal((await call({action:'poll',job:another.job})).status,'error');assert.equal(tabs.size,0);
 assert.equal((await call({action:'start',refresh:true},b)).status,'error');
 console.log('PASS: origin restriction, job isolation, private account binding, session expiry and tab cleanup');
})().catch(e=>{console.error(e);process.exitCode=1;});
