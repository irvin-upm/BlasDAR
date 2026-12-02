'use strict';
// Injected only into the official calendar page, in its own main world.
// Read the same visible event IDs and Moodle event-detail method as the V8 Python connector.
async function scrapeCalendar(expectedAccount) {
  const BASE='https://putrablastdk.upm.edu.my';
  if(location.origin!==BASE || location.pathname!=='/calendar/view.php')return {status:'error',message:'Unexpected calendar page.'};
  const wait = ms=>new Promise(r=>setTimeout(r,ms));
  for(let i=0;i<20&&!document.querySelector('.calendarwrapper');i++)await wait(250);
  if(!document.querySelector('.calendarwrapper'))return {status:'error',message:'Calendar layout not recognized. Reconnect or use file import.'};
  const txt=(node,n=300)=>node?.textContent?.trim().replace(/\s+/g,' ').slice(0,n)||null;
  // Local account check: never send the account identifier to the server.
  let uid=String(window.M?.cfg?.userid||'');
  if(!/^\d+$/.test(uid)||uid==='0'){
    const p=document.querySelector('.usermenu a[href*="/user/profile.php?id="], .usermenu a[href*="/user/view.php?id="], #user-menu a[href*="/user/profile.php?id="]');
    try{uid=new URL(p.href).searchParams.get('id')||'';}catch{uid='';}
  }
  if(!/^\d+$/.test(uid)||uid==='0')uid='';
  if(expectedAccount && uid!==expectedAccount)return {status:'error',message:'UPM account changed or could not be verified. Disconnect and connect again.'};
  function date(v){
    if(v===undefined||v===null||v==='')return null;
    if(typeof v==='number'||/^\d+$/.test(v)){
      const n=Number(v);if(!Number.isFinite(n)||n<=0)return null;
      const d=new Date(n*1000);return Number.isFinite(+d)?d.toISOString():null;
    }
    if(/^\d{4}-\d{2}-\d{2}$/.test(v))return v;
    // A timezone-free local time from Moodle is treated as Malaysian time, like the Python connector.
    if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v))return null;
    const d=new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(v)?v:v+'+08:00');
    return Number.isFinite(+d)?d.toISOString():null;
  }
  function day(v){const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(v)).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;}
  function phase(title,kind){kind=(kind||'').toLowerCase();if(kind==='cutoff')return 'cutoff';if(['due','close','closing'].includes(kind))return 'deadline';if(['open','opening','start','available'].includes(kind))return 'opening';if(/\b(is due|due date|deadline|closes|closing date|tarikh akhir|tutup)\b/i.test(title))return 'deadline';if(/\b(opens|opening date|available from|dibuka)\b/i.test(title))return 'opening';return 'unknown';}
  function classify(title,component,url){const t=`${title} ${component||''} ${url||''}`;for(const [label,pattern] of [['Quiz',/\b(quiz|kuiz)\b|mod_quiz/i],['Test',/\b(test|exam|midterm|ujian|peperiksaan)\b/i],['Presentation',/\b(presentation|pembentangan)\b/i],['Lab',/\b(lab|practical|amali|laboratory)\b/i],['Project',/\b(project|projek)\b/i],['Assignment',/\b(assignment|tugasan|homework|assign|submission)\b|mod_assign/i]])if(pattern.test(t))return label;return 'Other';}
  function activity(node){try{const u=new URL(node.getAttribute('href'),BASE);const id=u.searchParams.get('id');if(u.origin===BASE&&/^\/mod\/[a-z_]+\/view\.php$/.test(u.pathname)&&/^\d+$/.test(id||''))return `${BASE}${u.pathname}?id=${id}`;}catch{}return null;}
  const events=[],seen=new Set();
  for(const card of document.querySelectorAll('[data-type="event"][data-event-id]')){
    const id=card.dataset.eventId;if(!/^\d+$/.test(id)||seen.has(id))continue;seen.add(id);
    const title=(card.dataset.eventTitle||txt(card.querySelector('.eventname,.card-title,h3,h4'))||'Untitled event').slice(0,300);
    const type=card.dataset.eventEventtype||'', component=card.dataset.eventComponent||'';
    const p=phase(title,type), url=activity(card.querySelector('a[href*="/mod/"]'));
    const d=date(card.dataset.eventTimestart)||date(card.querySelector('time[datetime]')?.getAttribute('datetime'));
    events.push({id,title,course_id:card.dataset.courseId||null,course:txt(card.querySelector('a[href*="/course/view.php"]')),assessment_type:classify(title,component,url),phase:p,event_date:d,due_date:p==='deadline'?d:null,activity_url:url,date_source:d?'calendar timestamp':null});
    if(events.length>=1000)break;
  }
  // Do not clear previously imported data if selectors stop matching.
  if(!events.length)return {status:'error',message:'No matching calendar events. The calendar may be empty or the layout may have changed. Existing data is retained.'};
  const missing=events.filter(e=>!e.event_date).slice(0,60);
  if(missing.length && typeof window.require==='function'){
    const details=await new Promise(resolve=>{
      let done=false;const finish=v=>{if(!done){done=true;clearTimeout(timer);resolve(v);}};const timer=setTimeout(()=>finish([]),10000);
      try{window.require(['core/ajax'],ajax=>{try{const calls=ajax.call(missing.map(e=>({methodname:'core_calendar_get_calendar_event_by_id',args:{eventid:Number(e.id)}})));Promise.all(calls.map(c=>Promise.resolve(c).then(r=>r?.event?{id:String(r.event.id),timestart:r.event.timestart}:null,()=>null))).then(r=>finish(r.filter(Boolean)),()=>finish([]));}catch{finish([]);}},()=>finish([]));}catch{finish([]);}
    });
    for(const e of events){const d=date(details.find(x=>x.id===e.id)?.timestart);if(d&&!e.event_date){e.event_date=d;e.due_date=e.phase==='deadline'?d:null;e.date_source='Moodle event details';}}
  }
  // Exact day-cell fallback. A conflict remains unverified; no fake time is generated.
  const dates=new Map(), conflicts=new Set();
  const now=day(new Date());const [year,month]=now.split('-').map(Number);
  for(let i=0;i<3&&events.some(e=>!e.event_date);i++){
    const t=Math.floor(Date.UTC(year,month-1+i,1,4)/1000);
    try{const r=await fetch(`${BASE}/calendar/view.php?view=month&time=${t}`,{credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(4000)});if(!r.ok)continue;const doc=new DOMParser().parseFromString(await r.text(),'text/html');
      for(const cell of doc.querySelectorAll('td[data-day-timestamp]')){const d=date(cell.dataset.dayTimestamp);if(!d)continue;const k=day(d);for(const link of cell.querySelectorAll('a[data-action="view-event"][data-event-id]')){const id=link.dataset.eventId;if(dates.has(id)&&dates.get(id)!==k)conflicts.add(id);dates.set(id,k);}}
    }catch{}
  }
  for(const e of events)if(!e.event_date&&dates.has(e.id)&&!conflicts.has(e.id)){e.event_date=dates.get(e.id);e.due_date=e.phase==='deadline'?e.event_date:null;e.date_source='Moodle monthly calendar (date only)';}
  return {status:'done',events,account:uid||null};
}
