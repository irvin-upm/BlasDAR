// Node-only tests using a simulated official calendar page and Chrome APIs.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const path=require('node:path'), root=path.join(__dirname,'../chrome_extension');
const load=n=>fs.readFileSync(path.join(root,n),'utf8');
(async()=>{
 const fixture={dataset:{eventId:'123',eventTitle:'Assignment is due',eventEventtype:'due',eventComponent:'mod_assign',courseId:'42'},querySelector:s=>s.includes('/course/')?{textContent:'Database'}:s.includes('/mod/')?{getAttribute:()=>'/mod/assign/view.php?id=123&sesskey=SHOULD_NOT_LEAK'}:null};
 const monthRequests=[],assignRequests=[],assignStatus={'123':'submissionstatussubmitted cell','456':'submissionstatusnew cell'};let failMonth=null;
 class FixedDate extends Date {constructor(...args){super(...(args.length?args:['2026-12-02T10:00:00+08:00']));}static now(){return Date.now();}}
 const ts=s=>Date.parse(s)/1000;
 function link(id,title,kind='due',component='mod_assign') {return {dataset:{eventId:id},querySelector:()=>({textContent:title}),getAttribute:k=>k==='title'?title:'/calendar/view.php?view=day',closest:()=>({dataset:{eventEventtype:kind,eventComponent:component}})};}
 const rows={'2026-12':[[2,link('123','Assignment is due')]],'2027-03':[[15,link('456','Project is due')],[15,link('456','Project is due')]],'2027-06':[[2,link('789','Quiz closes','close','mod_quiz')],[3,link('790','Beyond range is due')]]};
 const details={'123':{id:123,timestart:1796399940},'456':{id:456,name:'Project is due',eventtype:'due',component:'mod_assign',timestart:ts('2027-03-15T23:59:00+08:00'),course:{id:99,fullname:'Software Engineering'},url:'https://putrablastdk.upm.edu.my/mod/assign/view.php?id=456&sesskey=private'}};
 const page={location:{origin:'https://putrablastdk.upm.edu.my',pathname:'/calendar/view.php'},document:{querySelector:s=>s==='.calendarwrapper'?{}:null,querySelectorAll:()=>[fixture]},window:{M:{cfg:{userid:123}},require:(mods,callback)=>callback({call:cs=>cs.map(c=>Promise.resolve({event:details[c.args.eventid]}))})},URL,Intl,Date:FixedDate,Promise,Map,Set,setTimeout,clearTimeout,AbortSignal,console,
 fetch:async url=>{const u=new URL(url);if(u.pathname==='/mod/assign/view.php'){assignRequests.push(u.searchParams.get('id'));return {ok:true,text:async()=>'assign:'+u.searchParams.get('id')};}const t=new Date(Number(new URL(url).searchParams.get('time'))*1000),k=t.toISOString().slice(0,7);monthRequests.push(k);return {ok:k!==failMonth,text:async()=>k};},
 DOMParser:class{parseFromString(k){if(k.startsWith('assign:')){const c=assignStatus[k.slice(7)];return {querySelectorAll:s=>s.includes('submissionstatus')&&c?[{className:c}]:[]};}const [year,month]=k.split('-').map(Number);const cells=(rows[k]||[[1,null]]).map(([d,l])=>({dataset:{dayTimestamp:String(Date.UTC(year,month-1,d,4)/1000)},querySelectorAll:()=>l?[l]:[]}));return {querySelector:()=>({dataset:{month:String(month),year:String(year)},querySelectorAll:()=>cells})};}}
 };
 vm.createContext(page);vm.runInContext(load('scraper.js'),page);
 const result=await page.scrapeCalendar(null);assert.equal(result.status,'done');assert.equal(result.events.length,3);assert.deepEqual(monthRequests,['2026-12','2027-01','2027-02','2027-03','2027-04','2027-05','2027-06']);assert.equal(result.events[0].due_date,'2026-12-04T15:59:00.000Z');assert.equal(result.events[0].activity_url,'https://putrablastdk.upm.edu.my/mod/assign/view.php?id=123');assert.equal(result.events.find(e=>e.id==='456').course,'Software Engineering');assert.equal(result.events.find(e=>e.id==='789').due_date,'2027-06-02');assert.equal(result.events.find(e=>e.id==='790'),undefined);assert.deepEqual([...assignRequests].sort(),['123','456']);assert.equal(result.events.find(e=>e.id==='123').submission_status,'submitted');assert.equal(result.events.find(e=>e.id==='456').submission_status,'not_submitted');assert.equal(result.events.find(e=>e.id==='789').submission_status,null);assert.equal((await page.scrapeCalendar('999')).status,'error');
 failMonth='2027-03';assert.equal((await page.scrapeCalendar(null)).status,'error');failMonth=null;
 console.log('PASS: six-month horizon, exact timestamps, date-only fallback, deduplication, out-of-range exclusion, failed month rejection, submission status, URL minimization, account mismatch');
 let timetableStage='login';const timetableFrames=opts=>{assert.equal(opts.target.allFrames,true);return timetableStage==='login'?[{result:{login:true}}]:timetableStage==='menu'?[{result:null},{result:{clicked:true}}]:[{result:null},{result:{table:'<table><tr><td>MONDAY</td></tr></table>'}}];};
 let handler;let sequence=100;const stored={},tabs=new Map(),activated=[],focused=[];let fixtureAccount='123';
 const chrome={runtime:{id:'test',getManifest:()=>({version:'1.0.0'}),onMessage:{addListener:fn=>handler=fn}},storage:{session:{get:async()=>structuredClone(stored),set:async data=>Object.assign(stored,structuredClone(data))}},tabs:{create:async opts=>{const id=sequence++;tabs.set(id,{id,url:opts.url,status:'complete',active:opts.active!==false,windowId:7});return{id};},get:async id=>{if(!tabs.has(id))throw new Error('No tab');return tabs.get(id);},remove:async id=>tabs.delete(id),update:async(id,opts)=>{if(id===1||id===2){if(opts.active)activated.push(id);return {id,windowId:7};}return Object.assign(tabs.get(id),opts);},onRemoved:{addListener:()=>{}}},scripting:{executeScript:async opts=>opts.func.name==='scrapeTimetable'?timetableFrames(opts):[{result:opts.args[0]&&opts.args[0]!==fixtureAccount?{status:'error',message:'Account changed'}:{status:'done',events:result.events,account:fixtureAccount}}]},alarms:{create:()=>{},onAlarm:{addListener:()=>{}}},windows:{update:async(id,opts)=>focused.push([id,opts.focused])}};
 const worker={chrome,crypto:require('node:crypto').webcrypto,URL,Date,Promise,Map,Set,console};vm.createContext(worker);worker.importScripts=(...files)=>files.forEach(f=>vm.runInContext(load(f),worker));vm.runInContext(load('background.js'),worker);
 const a={id:'test',frameId:0,tab:{id:1},documentId:'a',url:'http://127.0.0.1:8765/'},b={...a,tab:{id:2},documentId:'b'};
 const call=(msg,sender=a)=>new Promise(resolve=>{if(handler(msg,sender,resolve)===false)resolve(null);});
 assert.equal(await call({action:'ping'},{...a,url:'https://evil.example/'}),null);
 const j=await call({action:'start'});assert.equal(j.status,'waiting');assert.equal((await call({action:'poll',job:j.job},b)).status,'error');
 const r=await call({action:'poll',job:j.job});assert.equal(r.status,'done');assert.equal(r.canRefresh,true);assert.equal(r.account,undefined);assert.equal(tabs.size,0);
 assert.deepEqual(activated,[1],'after the PutraBLAST tab closes, the BlasDAR tab comes back to the front');assert.deepEqual(focused,[[7,true]]);
 const refresh=await call({action:'start',refresh:true,background:true});fixtureAccount='456';assert.equal((await call({action:'poll',job:refresh.job})).status,'error');
 const another=await call({action:'start',refresh:true,background:true});for(const tab of tabs.values())tab.url='https://upm-id-hdc.upm.edu.my/sso/login';assert.equal((await call({action:'poll',job:another.job})).status,'error');assert.equal(tabs.size,0);
 assert.deepEqual(activated,[1],'background refreshes never steal focus');
 assert.equal((await call({action:'start',refresh:true},b)).status,'error');
 const cal=await call({action:'start'});const tt=await call({action:'timetable'});assert.equal(tt.status,'waiting');
 assert.ok(stored['jobs-v10'][cal.job],'timetable job must not cancel the calendar job');
 assert.equal([...tabs.values()].find(t=>t.url.startsWith('https://esmp.upm.edu.my/')).url,'https://esmp.upm.edu.my/smp/');
 assert.match((await call({action:'poll',job:tt.job})).message,/Sign in/);
 timetableStage='menu';assert.equal((await call({action:'poll',job:tt.job})).message,'Opening My Timetable…');assert.equal(stored['jobs-v10'][tt.job].clicks,1);
 assert.equal((await call({action:'poll',job:tt.job},b)).status,'error');
 timetableStage='table';const got=await call({action:'poll',job:tt.job});assert.equal(got.status,'done');assert.match(got.html,/MONDAY/);assert.deepEqual(activated,[1,1],'e-SMP tab closes back to BlasDAR');
 await call({action:'cancel',job:cal.job});
 console.log('PASS: origin restriction, job isolation, private account binding, session expiry and tab cleanup, e-SMP timetable job');
})().catch(e=>{console.error(e);process.exitCode=1;});
