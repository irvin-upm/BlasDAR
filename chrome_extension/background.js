'use strict';
importScripts('config.js','scraper.js');
const CALENDAR='https://putrablastdk.upm.edu.my/calendar/view.php?view=upcoming';
const BASE='https://putrablastdk.upm.edu.my';
const SSO='https://upm-id-hdc.upm.edu.my';
const ESMP='https://esmp.upm.edu.my';
const ESMP_START=ESMP+'/smp/';
const jobsKey='jobs-v10';
const bindingsKey='bindings-v10';
const locks=new Set();
// Serialize changes to session storage; do not hold the lock during network scraping.
let serial=Promise.resolve();
function atomic(fn){const next=serial.then(async()=>{const stored=await chrome.storage.session.get([jobsKey,bindingsKey]);const jobs=stored[jobsKey]||{},bindings=stored[bindingsKey]||{};const result=await fn(jobs,bindings);await chrome.storage.session.set({[jobsKey]:jobs,[bindingsKey]:bindings});return result;});serial=next.catch(()=>{});return next;}
async function removeTab(id){try{await chrome.tabs.remove(id);}catch{}}
// When the connector tab closes, Chrome would show whichever tab it picks next. If the student was
// looking at the connector tab, bring the BlasDAR tab (and its window) to the front instead.
async function closeAndReturn(id,ownerTab){
  let wasActive=false;try{wasActive=(await chrome.tabs.get(id)).active;}catch{}
  await removeTab(id);
  if(!wasActive||!Number.isInteger(ownerTab))return;
  try{const tab=await chrome.tabs.update(ownerTab,{active:true});if(tab?.windowId!==undefined)await chrome.windows.update(tab.windowId,{focused:true});}catch{}
}
function owner(sender){return `${sender.tab?.id}:${sender.documentId||''}`;}
function allowed(sender){try{return sender.id===chrome.runtime.id&&sender.frameId===0&&Number.isInteger(sender.tab?.id)&&STUDYSYNC_ORIGINS.includes(new URL(sender.url).origin);}catch{return false;}}
async function takeJob(id,who){return atomic(jobs=>{const j=jobs[id];return j&&j.owner===who?{...j}:null;});}
async function finish(id,who,result){const j=await atomic(jobs=>{const v=jobs[id];if(!v||v.owner!==who)return null;delete jobs[id];return v;});if(j)await closeAndReturn(j.tab,j.ownerTab);return j?result:{status:'error',message:'Connection cancelled.'};}
async function start(m,sender){
  const who=owner(sender);
  return atomic(async (jobs,bindings)=>{
    const binding=bindings[who];
    if(m.kind!=='timetable'&&(m.background||m.refresh===true)&&(!binding||!binding.account||Date.now()-binding.created>86400000))return {status:'error',message:'Reconnect to verify your UPM account.'};
    // Only one import per website tab; refresh/reopen starts a separate connection.
    for(const [id,j] of Object.entries(jobs))if(j.ownerTab===sender.tab.id&&(j.kind||'calendar')===(m.kind==='timetable'?'timetable':'calendar')){delete jobs[id];await removeTab(j.tab);}
    if(Object.keys(jobs).length>=4)return {status:'error',message:'Too many active connections. Close unused BlasDAR tabs.'};
    const timetable=m.kind==='timetable';
    const tab=await chrome.tabs.create({url:timetable?ESMP_START:CALENDAR,active:timetable||!m.background});
    const job=crypto.randomUUID();jobs[job]={owner:who,ownerTab:sender.tab.id,tab:tab.id,created:Date.now(),background:!timetable&&m.background===true,account:!timetable&&(m.background||m.refresh===true)?binding.account:null,redirects:0,kind:timetable?'timetable':'calendar',clicks:0};
    if(timetable)return {status:'waiting',job,message:'Sign in on the official e-SMP tab. BlasDAR will open My Timetable.'};
    return {status:'waiting',job,message:m.background?'Checking saved UPM session…':'Complete sign-in on the official UPM tab, if prompted.'};
  });
}
async function poll(m,sender){
  const id=m.job,who=owner(sender);if(typeof id!=='string')return {status:'error',message:'Invalid connection.'};
  const j=await takeJob(id,who);if(!j)return {status:'error',message:'Connection expired. Try again.'};
  if(locks.has(id))return {status:'waiting',job:id,message:'Reading six months of calendar events…'};
  locks.add(id);
  try{
    if(Date.now()-j.created>(j.background?90000:300000))return finish(id,who,{status:'error',message:'Connection timed out. Sign in again.'});
    if(j.kind==='timetable')return await pollTimetable(id,who,j);
    let tab;try{tab=await chrome.tabs.get(j.tab);}catch{return finish(id,who,{status:'error',message:'PutraBLAST tab was closed.'});}
    if(tab.status!=='complete')return {status:'waiting',job:id,message:'Opening PutraBLAST…'};
    let u;try{u=new URL(tab.url);}catch{return {status:'waiting',job:id,message:'Opening PutraBLAST…'};}
    if(u.origin===SSO||(u.origin===BASE&&u.pathname.startsWith('/login/'))){
      if(j.background)return finish(id,who,{status:'error',message:'UPM session expired. Click Sync now to sign in again.'});
      return {status:'waiting',job:id,message:'Sign in on the official UPM tab.'};
    }
    if(u.origin!==BASE)return finish(id,who,{status:'error',message:'Unexpected sign-in destination. Open PutraBLAST directly and try again.'});
    if(u.pathname!=='/calendar/view.php'||u.searchParams.get('view')!=='upcoming'){
      if(j.redirects>=2)return finish(id,who,{status:'error',message:'Unable to open the academic calendar.'});
      await atomic(jobs=>{if(jobs[id]?.owner===who)jobs[id].redirects++;});
      await chrome.tabs.update(j.tab,{url:CALENDAR});return {status:'waiting',job:id,message:'Opening academic calendar…'};
    }
    const [injected]=await chrome.scripting.executeScript({target:{tabId:j.tab},world:'MAIN',func:scrapeCalendar,args:[j.account]});
    const r=injected?.result;
    if(!r||r.status!=='done')return finish(id,who,{status:'error',message:r?.message||'Calendar extraction failed.'});
    if(r.account)await atomic((jobs,bindings)=>{if(jobs[id]?.owner===who)bindings[who]={account:r.account,created:Date.now(),tab:sender.tab.id};});
    return finish(id,who,{status:'done',events:r.events,canRefresh:Boolean(r.account)});
  }catch{return finish(id,who,{status:'error',message:'Unable to read PutraBLAST. Reconnect and try again.'});}finally{locks.delete(id);}
}
// e-SMP: the student signs in on the official tab; only the My Timetable table is returned.
async function pollTimetable(id,who,j){
  if(Date.now()-j.created>300000)return finish(id,who,{status:'error',message:'My Timetable was not opened within 5 minutes. Try again, or save the My Timetable page and import it.'});
  let tab;try{tab=await chrome.tabs.get(j.tab);}catch{return finish(id,who,{status:'error',message:'e-SMP tab was closed.'});}
  if(tab.status!=='complete')return {status:'waiting',job:id,message:'Opening e-SMP…'};
  let u;try{u=new URL(tab.url);}catch{return {status:'waiting',job:id,message:'Opening e-SMP…'};}
  if(u.origin!==ESMP)return {status:'waiting',job:id,message:'Open e-SMP and My Timetable in the BlasDAR tab.'};
  let frames=[];
  try{frames=await chrome.scripting.executeScript({target:{tabId:j.tab,allFrames:true},func:scrapeTimetable,args:[j.clicks<3]});}catch{return {status:'waiting',job:id,message:'Waiting for e-SMP…'};}
  const results=frames.map(f=>f?.result).filter(Boolean);
  const found=results.find(r=>typeof r.table==='string');
  if(found)return finish(id,who,{status:'done',html:found.table});
  if(results.some(r=>r.clicked)){await atomic(jobs=>{if(jobs[id]?.owner===who)jobs[id].clicks++;});return {status:'waiting',job:id,message:'Opening My Timetable…'};}
  if(results.some(r=>r.login))return {status:'waiting',job:id,message:'Sign in on the official e-SMP tab.'};
  return {status:'waiting',job:id,message:'Open My Timetable in the e-SMP tab if it does not open by itself.'};
}
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(!allowed(sender))return false;
  (async()=>{switch(m?.action){case 'ping':return {status:'ready',version:chrome.runtime.getManifest().version};case 'start':return start(m,sender);case 'timetable':return start({kind:'timetable'},sender);case 'poll':return poll(m,sender);case 'cancel':return finish(m.job,owner(sender),{status:'cancelled'});default:return {status:'error',message:'Unknown connector action.'};}})().then(reply,()=>reply({status:'error',message:'Connector failed. Try again.'}));return true;
});
// Clean up tabs from abandoned workspace requests; no calendar records stored in extension storage.
chrome.alarms.create('studysync-cleanup',{periodInMinutes:1});
chrome.alarms.onAlarm.addListener(a=>{if(a.name==='studysync-cleanup')atomic(async (jobs,bindings)=>{for(const [id,j] of Object.entries(jobs))if(Date.now()-j.created>360000){delete jobs[id];await removeTab(j.tab);}for(const [id,b] of Object.entries(bindings))if(Date.now()-b.created>86400000)delete bindings[id];});});
chrome.tabs.onRemoved.addListener(tabId=>{atomic(async (jobs,bindings)=>{for(const [id,j] of Object.entries(jobs))if(j.ownerTab===tabId){delete jobs[id];await removeTab(j.tab);}for(const [id,b] of Object.entries(bindings))if(b.tab===tabId)delete bindings[id];});});
