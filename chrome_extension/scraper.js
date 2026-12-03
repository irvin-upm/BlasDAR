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
  function classify(title,component,url){const t=`${title} ${component||''} ${url||''}`;for(const [label,pattern] of [['Quiz',/\b(quiz|kuiz)\b|mod_quiz/i],['Test',/\b(test|exam|midterm|ujian|peperiksaan)\b/i],['Presentation',/\b(presentation|pembentangan)\b/i],['Lab',/\b(lab|practical|amali|laboratory)\b/i],['Project',/\b(project|projek)\b/i],['Assignment',/\b(assignment|tugasan|homework|assign|submission)\b|mod_assign/i],['Attendance',/\b(attendance|kehadiran)\b|mod_attendance/i]])if(pattern.test(t))return label;return 'Attendance';}
  function activity(node){try{const u=new URL(typeof node==='string'?node:node.getAttribute('href'),BASE);const id=u.searchParams.get('id');if(u.origin===BASE&&/^\/mod\/[a-z_]+\/view\.php$/.test(u.pathname)&&/^\d+$/.test(id||''))return `${BASE}${u.pathname}?id=${id}`;}catch{}return null;}
  const events=[],seen=new Set();
  for(const card of document.querySelectorAll('[data-type="event"][data-event-id]')){
    const id=card.dataset.eventId;if(!/^\d+$/.test(id)||seen.has(id))continue;seen.add(id);
    const title=(card.dataset.eventTitle||txt(card.querySelector('.eventname,.card-title,h3,h4'))||'Untitled event').slice(0,300);
    const type=card.dataset.eventEventtype||'', component=card.dataset.eventComponent||'';
    const p=phase(title,type), url=activity(card.querySelector('a[href*="/mod/"]'));
    const d=date(card.dataset.eventTimestart)||date(card.querySelector('time[datetime]')?.getAttribute('datetime'));
    events.push({id,title,course_id:card.dataset.courseId||null,course:txt(card.querySelector('a[href*="/course/view.php"]')),assessment_type:classify(title,component,url),phase:p,event_date:d,due_date:p==='deadline'?d:null,activity_url:url,date_source:d?'calendar timestamp':null});
    if(events.length>1000)return {status:'error',message:'Calendar exceeds the 1,000-event safety limit. Existing data retained.'};
  }
  // Rolling horizon: beginning of current Malaysian month through today + six months.
  // Clamp the end day for shorter months (e.g. August 31 -> February 28/29).
  const now=day(new Date()),[year,month,dom]=now.split('-').map(Number);
  const endMonth=new Date(Date.UTC(year,month-1+6,1));
  const endDay=Math.min(dom,new Date(Date.UTC(endMonth.getUTCFullYear(),endMonth.getUTCMonth()+1,0)).getUTCDate());
  const end=new Date(Date.UTC(endMonth.getUTCFullYear(),endMonth.getUTCMonth(),endDay)).toISOString().slice(0,10);
  const begin=now.slice(0,7)+'-01';
  const within=k=>k>=begin&&k<=end;
  const eventKey=d=>d.length===10?d:day(d);
  const byId=new Map(events.map(e=>[e.id,e]));
  const dates=new Map(), conflicts=new Set();
  const stop=message=>({status:'error',message});
  // Scan all seven intersecting monthly pages, not just existing upcoming IDs.
  // The last month is clipped to the exact six-month horizon.
  for(let i=0;i<=6;i++){
    const target=new Date(Date.UTC(year,month-1+i,1,4));
    const y=target.getUTCFullYear(),m=target.getUTCMonth()+1;
    try{
      const r=await fetch(`${BASE}/calendar/view.php?view=month&time=${Math.floor(+target/1000)}`,{credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(4000)});
      if(!r.ok)throw Error('month unavailable');
      const doc=new DOMParser().parseFromString(await r.text(),'text/html');
      const wrapper=doc.querySelector('.calendarwrapper[data-month][data-year]');
      if(!wrapper||Number(wrapper.dataset.month)!==m||Number(wrapper.dataset.year)!==y)throw Error('month not verified');
      const cells=wrapper.querySelectorAll('td[data-day-timestamp]');
      if(!cells.length)throw Error('month missing cells');
      for(const cell of cells){
        const d=date(cell.dataset.dayTimestamp);if(!d)continue;
        const k=day(d);if(k.slice(0,7)!==target.toISOString().slice(0,7))continue;
        for(const link of cell.querySelectorAll('a[data-action="view-event"][data-event-id]')){
          const id=link.dataset.eventId;if(!/^\d+$/.test(id))continue;
          if(dates.has(id)&&dates.get(id)!==k)conflicts.add(id);dates.set(id,k);
          if(!within(k)||byId.has(id))continue;
          const meta=link.closest('[data-region="event-item"]')?.dataset||{};
          const title=(txt(link.querySelector('.eventname'))||link.getAttribute('title')||txt(link)||'Untitled event').slice(0,300);
          const p=phase(title,meta.eventEventtype),url=activity(link);
          const e={id,title,course_id:null,course:null,assessment_type:classify(title,meta.eventComponent,url),phase:p,event_date:null,due_date:null,activity_url:url,date_source:null};
          events.push(e);byId.set(id,e);
          if(events.length>1000)return stop('Calendar exceeds the 1,000-event safety limit. Existing data retained.');
        }
      }
    }catch{return stop(`Unable to verify calendar for ${y}-${String(m).padStart(2,'0')}. Six-month scan incomplete; existing data retained. Reconnect and retry.`);}
  }
  if(!events.length)return stop('No matching calendar events found in the six-month scan. Existing data retained.');
  // Enrich in bounded batches. Month cells still give verified date-only records
  // if event details are unavailable. Never transmit account IDs or raw responses.
  const detailQueue=events.filter(e=>!e.event_date||!e.course||!e.activity_url);
  const detailDeadline=Date.now()+14000;
  if(typeof window.require==='function'){
    for(let i=0;i<Math.min(detailQueue.length,240)&&Date.now()<detailDeadline;i+=30){
      const batch=detailQueue.slice(i,Math.min(i+30,240));
      const details=await new Promise(resolve=>{
        let done=false;const finish=v=>{if(!done){done=true;clearTimeout(timer);resolve(v);}};
        const timer=setTimeout(()=>finish([]),Math.max(1,Math.min(5000,detailDeadline-Date.now())));
        try{window.require(['core/ajax'],ajax=>{if(done)return;try{const calls=ajax.call(batch.map(e=>({methodname:'core_calendar_get_calendar_event_by_id',args:{eventid:Number(e.id)}})));Promise.all(calls.map(c=>Promise.resolve(c).then(r=>r?.event||null,()=>null))).then(r=>finish(r.filter(Boolean)),()=>finish([]));}catch{finish([]);}},()=>finish([]));}catch{finish([]);}
      });
      for(const raw of details){
        const e=byId.get(String(raw.id));if(!e)continue;
        const title=typeof raw.name==='string'?raw.name.slice(0,300):e.title;
        e.title=title;const verifiedPhase=phase(title,raw.eventtype);
        if(verifiedPhase!=='unknown'||raw.eventtype)e.phase=verifiedPhase;
        const url=activity(raw.url)||activity(raw.action?.url)||e.activity_url;
        e.activity_url=url;const verifiedType=classify(title,raw.component||raw.modulename,url);
        if(verifiedType!=='Attendance')e.assessment_type=verifiedType;
        if(raw.course&&typeof raw.course==='object'){
          if(/^\d+$/.test(String(raw.course.id||'')))e.course_id=String(raw.course.id);
          const name=raw.course.fullname||raw.course.shortname;if(typeof name==='string')e.course=name.slice(0,300);
        }
        const d=date(raw.timestart);if(d){e.event_date=d;e.date_source='Moodle event details';}
        e.due_date=e.phase==='deadline'?e.event_date:null;
      }
    }
  }
  for(const e of events)if(!e.event_date&&dates.has(e.id)&&!conflicts.has(e.id)){e.event_date=dates.get(e.id);e.due_date=e.phase==='deadline'?e.event_date:null;e.date_source='Moodle monthly calendar (date only)';}
  const result=events.filter(e=>e.event_date?within(eventKey(e.event_date)):!dates.has(e.id)||within(dates.get(e.id)));
  if(!result.length)return stop('No events within the six-month window. Existing data retained.');
  // Submission status comes from each assignment's own page (the student's own view only).
  function submissionStatus(doc){
    for(const cell of doc.querySelectorAll('td[class*="submissionstatus"]')){
      const c=cell.className;
      if(/submissionstatussubmitted/.test(c))return 'submitted';
      if(/submissionstatus(new|draft|reopened)/.test(c))return 'not_submitted';
    }
    for(const h of doc.querySelectorAll('th,td')){
      if(h.textContent.trim().replace(/\s+/g,' ').toLowerCase()!=='submission status')continue;
      const t=(h.nextElementSibling?.textContent||'').toLowerCase();
      if(/no attempt|not submitted|no submission|draft|tiada|belum/.test(t))return 'not_submitted';
      if(/submitted|dihantar/.test(t))return 'submitted';
      return null;
    }
    return null;
  }
  const assignUrls=[...new Set(result.map(e=>e.activity_url).filter(u=>u&&new URL(u).pathname==='/mod/assign/view.php'))].slice(0,80);
  const statuses=new Map(), statusDeadline=Date.now()+20000, queue=[...assignUrls];
  await Promise.all(Array.from({length:6},async()=>{
    while(queue.length&&Date.now()<statusDeadline){
      const u=queue.shift();
      try{
        const r=await fetch(u,{credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(5000)});
        if(r.ok)statuses.set(u,submissionStatus(new DOMParser().parseFromString(await r.text(),'text/html')));
      }catch{}
    }
  }));
  for(const e of result)e.submission_status=statuses.get(e.activity_url)||null;
  if(String(window.M?.cfg?.userid||uid)!==uid&&uid)return stop('UPM account changed during the scan. Reconnect.');
  return {status:'done',events:result,account:uid||null};
}

// Injected into every frame of the official e-SMP tab. Returns only the
// My Timetable timetable table; never reads form fields or passwords.
function scrapeTimetable(mayClick){
  if(location.origin!=='https://esmp.upm.edu.my')return null;
  const slot=/\d{1,2}\s*[.:]\s*\d{2}\s*(?:-|–|—|to)\s*\d{1,2}\s*[.:]\s*\d{2}/i;
  const day=/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|isnin|selasa|rabu|khamis|jumaat|sabtu|ahad)\b/i;
  const norm=n=>n.textContent.replace(/\s+/g,' ').trim();
  for(const t of document.querySelectorAll('table')){
    if(t.querySelector('table'))continue;
    const cells=[...t.querySelectorAll('td,th')];
    // "My Timetable" course list (CODE AND COURSE NAME ... LECTURE TIME ...) or the printed day/time grid.
    const list=cells.some(c=>/lecture\s*time/i.test(norm(c)))&&cells.some(c=>/code\s*and\s*course/i.test(norm(c)));
    const grid=cells.filter(c=>slot.test(c.textContent)).length>=2&&cells.some(c=>day.test(c.textContent.trim()));
    if(list||grid){
      const html=t.outerHTML;
      if(html.length<1500000)return {table:html};
    }
  }
  const login=Boolean(document.querySelector('input[type="password"]'));
  if(mayClick&&!login){
    const target=/^\s*(my\s*timetable|student'?s\s*class\s*timetable|my\s*schedule|jadual\s*(waktu\s*)?saya)\s*$/i;
    const matches=[...document.querySelectorAll('a,button,span,td,div,li')].filter(el=>el.children.length<=2&&target.test(norm(el)));
    const visible=matches.find(el=>el.getClientRects().length);
    if(visible){visible.click();return {clicked:true};}
    // The entry may sit inside the collapsed "Menu": follow its address instead of clicking.
    for(const el of matches){
      const a=el.closest('a[href]');if(!a)continue;
      try{const u=new URL(a.href);if(u.origin===location.origin&&/^https?:$/.test(u.protocol)){location.assign(u.href);return {clicked:true};}}catch{}
    }
  }
  return {login};
}
