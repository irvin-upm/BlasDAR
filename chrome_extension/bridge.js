'use strict';
// This script runs only on the configured StudySync origin. No UPM credentials are read.
window.addEventListener('message', event => {
  if (event.source !== window || event.origin !== location.origin) return;
  const m = event.data;
  if (!m || m.channel !== 'studysync-request-v10' || typeof m.request !== 'string' || !['ping','start','poll','cancel','timetable'].includes(m.action)) return;
  const request = {action:m.action, job:typeof m.job==='string'?m.job:null, background:m.background===true, refresh:m.refresh===true};
  chrome.runtime.sendMessage(request).then(result => {
    window.postMessage({channel:'studysync-response-v10',request:m.request,result},location.origin);
  }).catch(() => window.postMessage({channel:'studysync-response-v10',request:m.request,result:{status:'error',message:'Connector unavailable. Reload the extension and this page.'}},location.origin));
});
