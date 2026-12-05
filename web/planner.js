'use strict';
// AI Planner pop-out chat. Stays on the same page; the chat history lives only in this tab.
// The page sends the chat text; StudySync's server adds the work list and calls the ILMU model.
(() => {
  const FIRST = 'Plan my work: which tasks should I complete first, and which are the most important?';
  const KEEP = 12; // messages sent back for context (the server also limits this)
  const $p = id => document.getElementById(id);
  let history = [], busy = false;

  function node(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }

  // Small, safe Markdown: headings, bullet/numbered lists, paragraphs, **bold**, *italic*, `code`.
  // Built with DOM nodes and textContent only, never innerHTML.
  function inline(parent, text) {
    const re = /\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_|`([^`]+)`/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.append(text.slice(last, m.index));
      parent.append(node(m[1] ? 'strong' : m[4] ? 'code' : 'em', '', m[1] || m[2] || m[3] || m[4]));
      last = re.lastIndex;
    }
    if (last < text.length) parent.append(text.slice(last));
  }
  function markdown(text) {
    const box = node('div', 'ai-md');
    let list = null, para = null;
    for (const raw of String(text).split('\n')) {
      const line = raw.trimEnd();
      const h = line.match(/^#{1,6}\s+(.*)/), ul = line.match(/^\s*[-*•]\s+(.*)/), ol = line.match(/^\s*\d+[.)]\s+(.*)/);
      if (!line.trim() || /^\s*(-{3,}|\*{3,})\s*$/.test(line)) { list = para = null; continue; }
      if (h) { list = para = null; const t = node('h4'); inline(t, h[1].replace(/\*\*/g, '')); box.append(t); continue; }
      if (ul || ol) {
        const tag = ul ? 'ul' : 'ol';
        if (!list || list.tagName.toLowerCase() !== tag) { list = node(tag); box.append(list); }
        const li = node('li'); inline(li, (ul || ol)[1]); list.append(li); para = null; continue;
      }
      if (list && /^\s{2,}/.test(raw)) { const li = list.lastElementChild; li.append(' '); inline(li, line.trim()); continue; }
      list = null;
      if (!para) { para = node('p'); box.append(para); } else para.append(node('br'));
      inline(para, line);
    }
    return box;
  }

  function bubble(role, content) {
    const b = node('div', 'ai-msg ' + role);
    if (role === 'assistant') b.append(markdown(content)); else b.textContent = content;
    $p('ai-log').append(b);
    $p('ai-log').scrollTop = $p('ai-log').scrollHeight;
    return b;
  }
  function setBusy(on) {
    busy = on;
    $p('ai-send').disabled = on; $p('ai-reset').disabled = on;
    $p('ai-send').textContent = on ? '…' : 'Send';
  }

  async function ask(text) {
    text = String(text || '').trim();
    if (busy || !text) return;
    history.push({ role: 'user', content: text });
    bubble('user', text);
    const wait = bubble('thinking', '');
    wait.append(node('span', 'ai-dots'), ' Planning with your calendar…');
    setBusy(true);
    try {
      let send = history.slice(-KEEP);
      if (send[0].role !== 'user') send = send.slice(1);
      const r = await fetch('/api/planner', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-StudySync': '1', 'X-StudySync-View': typeof viewToken === 'string' ? viewToken : '' },
        body: JSON.stringify({ messages: send, schedule: window.StudySyncTodo?.startDates() || [] }) });
      let data = {};
      try { data = await r.json(); } catch {}
      if (!r.ok || typeof data.reply !== 'string') throw new Error(data.error || 'The AI Planner could not answer. Try again.');
      history.push({ role: 'assistant', content: data.reply });
      wait.remove();
      bubble('assistant', data.reply);
    } catch (err) {
      history.pop(); // keep the history valid: the unanswered question is not sent again
      wait.remove();
      const e = bubble('error', err.message || 'The AI Planner could not answer. Try again.');
      const retry = node('button', 'ai-retry', 'Try again'); retry.type = 'button';
      retry.addEventListener('click', () => { e.remove(); [...$p('ai-log').querySelectorAll('.ai-msg.user')].pop()?.remove(); ask(text); });
      e.append(' ', retry);
    } finally {
      setBusy(false);
    }
  }

  function open() {
    $p('ai-chat').hidden = false;
    $p('ai-open').setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => $p('ai-chat').classList.add('open'));
    if (!history.length && !busy) ask(FIRST);
    $p('ai-input').focus();
  }
  function close() {
    $p('ai-chat').classList.remove('open');
    $p('ai-chat').hidden = true;
    $p('ai-open').setAttribute('aria-expanded', 'false');
    $p('ai-open').focus();
  }
  function reset() { if (busy) return; history = []; $p('ai-log').replaceChildren(); ask(FIRST); }

  $p('ai-open').addEventListener('click', () => ($p('ai-chat').hidden ? open() : close()));
  $p('ai-close').addEventListener('click', close);
  $p('ai-reset').addEventListener('click', reset);
  $p('ai-chat').addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  $p('ai-form').addEventListener('submit', e => { e.preventDefault(); const t = $p('ai-input').value; $p('ai-input').value = ''; ask(t); });
  $p('ai-input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $p('ai-form').requestSubmit(); } });
})();
