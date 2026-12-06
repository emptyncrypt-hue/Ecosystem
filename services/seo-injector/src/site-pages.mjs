import {
  CANONICAL_HOME, PLATFORM_CSS, SOCIAL_IMAGE, SOCIAL_IMAGE_PATH,
} from './platform.mjs';

const pages = {
  '/': {
    title: 'DuneSub Ecosystem | Live Stream Telemetry & Automation',
    description: 'DuneSub Ecosystem: observable automation, Axiom-backed stream telemetry, and controlled integrations.',
    eyebrow: 'OBSERVABILITY · AUTOMATION · TRUST',
    heading: 'See the signal.<br><em>Operate with confidence.</em>',
    intro: 'A practical control surface for DuneSub services: live operational telemetry, clear integration boundaries, and evidence-led automation.',
  },
  '/about': {
    title: 'About | DuneSub Ecosystem',
    description: 'How DuneSub uses Axiom for event ingestion, query-backed observability, and telemetry operations.',
    eyebrow: 'ABOUT THE ECOSYSTEM',
    heading: 'Observability built<br><em>around real signals.</em>',
    intro: 'Axiom is the observability backend for DuneSub operational events. Ingest and query credentials stay server-side; public views receive only a bounded, sanitized telemetry projection.',
  },
  '/services': {
    title: 'Services | DuneSub Live Telemetry',
    description: 'Live Axiom-backed DuneSub telemetry with source timestamps, freshness, and explicit unavailable states.',
    eyebrow: 'LIVE TELEMETRY',
    heading: 'Operational signals.<br><em>As they arrive.</em>',
    intro: 'This dashboard streams the latest events returned by the configured Axiom dataset. It never substitutes sample values for missing telemetry.',
  },
  '/gallery': {
    title: 'Gallery | DuneSub Telemetry Graphs',
    description: 'Configuration-driven DuneSub telemetry graphs based only on real Axiom measurements.',
    eyebrow: 'TELEMETRY GALLERY',
    heading: 'Graphs from data.<br><em>Nothing decorative.</em>',
    intro: 'A focused gallery of operational graphs. Charts appear only when the telemetry stream contains timestamped numeric measurements.',
  },
  '/donate': {
    title: 'Donate | DuneSub Ecosystem',
    description: 'DuneSub donation integration information. PayPal Sandbox only; Live payments are not enabled.',
    eyebrow: 'SUPPORT THE PROJECT',
    heading: 'Support independent<br><em>ecosystem work.</em>',
    intro: 'The donation integration is being prepared and verified in PayPal Sandbox. Live payments remain disabled pending separate approval and acceptance checks.',
  },
};

const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

function nav(path) {
  return [['About','/about'],['Services','/services'],['Gallery','/gallery'],['Donate','/donate']]
    .map(([label, href]) => `<a href="${href}"${path === href ? ' aria-current="page"' : ''}>${label}</a>`).join('');
}

function telemetryMarkup(path) {
  if (path === '/services') return `<section class="panel" aria-labelledby="stream-title"><div class="panel-head"><div><p class="eyebrow">AXIOM EVENT STREAM</p><h2 id="stream-title">Latest events</h2></div><span id="stream-state" class="state" role="status">Connecting to telemetry stream…</span></div><p id="freshness" class="muted">Waiting for the first source observation.</p><div class="table-wrap"><table><thead><tr><th>Time (UTC)</th><th>Service</th><th>Source</th><th>Event</th><th>Route</th><th>Status</th><th>Duration</th></tr></thead><tbody id="events"><tr><td colspan="7">No telemetry has been received yet.</td></tr></tbody></table></div></section>`;
  if (path === '/gallery') return `<section class="panel" aria-labelledby="graphs-title"><div class="panel-head"><div><p class="eyebrow">CONFIGURATION-DRIVEN GRAPHS</p><h2 id="graphs-title">Request duration</h2></div><span id="stream-state" class="state" role="status">Waiting for data</span></div><p id="freshness" class="muted">A graph is rendered only when real duration_ms samples are available.</p><svg id="duration-chart" viewBox="0 0 720 220" role="img" aria-label="Request duration measurements from Axiom" hidden><line x1="30" y1="180" x2="690" y2="180" stroke="currentColor" opacity=".3"/><polyline id="duration-line" fill="none" stroke="#eccca1" stroke-width="3" points=""/></svg><p id="graph-empty" class="empty">No numeric telemetry samples have been received yet.</p></section>`;
  if (path === '/') return `<section class="panel home-stream"><div class="panel-head"><div><p class="eyebrow">LIVE STREAM</p><h2>Operational pulse</h2></div><span id="stream-state" class="state" role="status">Connecting…</span></div><p id="freshness" class="muted">Live values appear when the configured Axiom stream returns events.</p><div id="home-events" class="event-grid"><p class="empty">Awaiting the first telemetry observation.</p></div><a class="button secondary" href="/services">Open live telemetry →</a></section>`;
  return '';
}

function scriptFor(path) {
  if (!['/', '/services', '/gallery'].includes(path)) return '';
  return `<script>
(() => {
  const state = document.getElementById('stream-state');
  const freshness = document.getElementById('freshness');
  const stream = new EventSource('/api/telemetry/stream');
  const label = value => String(value ?? '—');
  const fmtTime = value => { const date = new Date(value); return Number.isNaN(date.valueOf()) ? '—' : date.toLocaleString(undefined, {timeZone:'UTC',hour12:false}) + ' UTC'; };
  const setState = (name, detail) => { if (state) state.textContent = name; if (freshness) freshness.textContent = detail; };
  const cell = value => { const td = document.createElement('td'); td.textContent = label(value); return td; };
  stream.addEventListener('telemetry', event => {
    let payload;
    try { payload = JSON.parse(event.data); } catch { setState('Invalid response', 'The telemetry stream returned an unreadable event.'); return; }
    const records = Array.isArray(payload.records) ? payload.records : [];
    const latest = payload.latestTimestamp ? fmtTime(payload.latestTimestamp) : 'No source timestamp';
    const age = Number.isFinite(payload.ageMs) ? Math.round(payload.ageMs / 1000) + 's old' : 'No samples';
    setState(payload.state === 'ok' ? 'Live' : payload.state === 'stale' ? 'Stale data' : payload.state === 'empty' ? 'No events' : 'Unavailable', 'Latest source time: ' + latest + ' · ' + age);
    const tbody = document.getElementById('events');
    if (tbody) {
      tbody.replaceChildren();
      if (!records.length) { const tr=document.createElement('tr'); const td=cell(payload.message || (payload.state === 'empty' ? 'No events in the selected window.' : 'Telemetry is unavailable.')); td.colSpan=7; tr.append(td); tbody.append(tr); }
      for (const row of records) {
        const tr=document.createElement('tr');
        for (const value of [fmtTime(row.timestamp),row.service,row.source,row.event,row.route,row.status,row.duration_ms == null ? null : row.duration_ms + ' ms']) tr.append(cell(value));
        tbody.append(tr);
      }
    }
    const home = document.getElementById('home-events');
    if (home) {
      home.replaceChildren();
      for (const row of records.slice(0,3)) {
        const item=document.createElement('article'); item.className='event-card';
        const title=document.createElement('strong'); title.textContent=label(row.event || 'Operational event');
        const meta=document.createElement('span'); meta.textContent=[row.service,row.source,fmtTime(row.timestamp)].filter(Boolean).join(' · ');
        item.append(title,meta); home.append(item);
      }
      if (!records.length) { const empty=document.createElement('p'); empty.className='empty'; empty.textContent=payload.message || 'No telemetry events are currently available.'; home.append(empty); }
    }
    const chart=document.getElementById('duration-chart');
    if (chart) {
      const values=records.filter(row => Number.isFinite(row.duration_ms)).slice().reverse();
      const line=document.getElementById('duration-line');
      const empty=document.getElementById('graph-empty');
      if (values.length) {
        const max=Math.max(1,...values.map(row=>row.duration_ms));
        line.setAttribute('points',values.map((row,index)=>{const x=30+(660*(index/Math.max(1,values.length-1)));const y=180-(150*row.duration_ms/max);return x.toFixed(1)+','+y.toFixed(1)}).join(' '));
        chart.hidden=false; empty.hidden=true;
      } else { chart.hidden=true; empty.hidden=false; }
    }
  });
  stream.onerror = () => setState('Reconnecting / unavailable', 'The live stream is not connected. Check Axiom dataset and query-token configuration; no sample values are shown.');
})();
</script>`;
}

export function renderSitePage(path, override = {}) {
  const page = pages[path];
  if (!page) return null;
  const title = override.title ?? page.title;
  const description = override.description ?? page.description;
  const canonical = path === '/' ? CANONICAL_HOME : `https://www.dunesub.de${path}`;
  const image = `https://www.dunesub.de${SOCIAL_IMAGE_PATH}`;
  let content;
  if (path === '/about') content = `<section class="panel prose"><p class="eyebrow">DATA PATH</p><h2>Ingest. Query. Observe.</h2><ol><li>Operational services send events to the configured Axiom datasets using server-side ingest credentials.</li><li>The DuneSub edge queries a fixed, bounded APL window using a separate least-privilege query credential.</li><li>Only an allowlisted event projection is broadcast to browsers over a short-lived server-sent event stream.</li></ol><p class="muted">Authorization headers, raw payloads, and payment data are never sent to the browser or included in telemetry responses.</p></section>`;
  else if (path === '/donate') content = `<section class="panel prose"><span class="sandbox">PAYPAL SANDBOX · TEST MODE ONLY</span><h2>Sandbox verification in progress</h2><p>Webhook signature verification, idempotent event storage, and durable retry processing must pass before any donation flow is enabled.</p><p class="muted">PayPal credentials and webhook payloads remain isolated from Axiom telemetry. PayPal Live is disabled and is not exposed on this page.</p></section>`;
  else content = telemetryMarkup(path);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><meta name="description" content="${esc(description)}"><link rel="canonical" href="${canonical}"><link rel="stylesheet" href="/__dunesub/platform.css"><meta name="robots" content="index, follow, max-image-preview:large"><meta name="theme-color" content="#101d23"><meta property="og:type" content="website"><meta property="og:site_name" content="DuneSub Ecosystem"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${canonical}"><meta property="og:image" content="${image}"><meta name="twitter:card" content="summary_large_image"></head><body><a class="skip" href="#main">Skip to content</a><header class="site-header wrap"><a class="brand" href="/" aria-label="DuneSub Ecosystem home"><span class="brand-symbol" aria-hidden="true">◈</span><span>DuneSub <strong>Ecosystem</strong></span></a><nav aria-label="Main navigation">${nav(path)}</nav></header><main id="main"><section class="hero wrap"><div class="hero-copy"><p class="eyebrow">${esc(page.eyebrow)}</p><h1>${page.heading}</h1><p class="hero-description">${esc(page.intro)}</p>${path === '/' ? '<div class="hero-actions"><a class="button primary" href="/services">View live telemetry</a><a class="text-link" href="https://github.com/emptyncrypt-hue/Ecosystem">Repository ↗</a></div>' : ''}</div><div class="system-panel"><div class="panel-top"><span class="status-dot"></span><span>DUNESUB CONTROL PLANE</span><span class="panel-label">OBSERVABILITY</span></div><div class="flow-node"><span class="node-number">01</span><div><strong>Collect signals</strong><span>Service events and operational measurements</span></div></div><div class="flow-connector"></div><div class="flow-node"><span class="node-number">02</span><div><strong>Query Axiom</strong><span>Bounded server-side query with separate credentials</span></div></div><div class="flow-connector"></div><div class="flow-node highlighted"><span class="node-number">03</span><div><strong>Broadcast safely</strong><span>Sanitized, timestamped telemetry stream</span></div></div></div></section><div class="wrap page-content">${content}</div></main><footer class="site-footer wrap"><a class="brand" href="/">DuneSub <strong>Ecosystem</strong></a><p>Real signals. Clear states. No fabricated telemetry.</p><a href="https://github.com/emptyncrypt-hue/Ecosystem">GitHub ↗</a></footer><style>${siteStyles}</style>${scriptFor(path)}</body></html>`;
}

const siteStyles = `
.page-content{padding-bottom:90px}.page-content .panel{border:1px solid #3d4c50;border-radius:12px;padding:30px;background:#142329}.panel-head{display:flex;align-items:center;justify-content:space-between;gap:20px;margin-bottom:12px}.panel h2{font-size:1.6rem;margin-top:8px}.state{font-size:.72rem;color:#eccca1}.muted{color:#a5b3b2;font-size:.82rem;margin:10px 0 22px}.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:.75rem;text-align:left}th,td{padding:12px 10px;border-bottom:1px solid #304047;white-space:nowrap}th{color:#99c7ab;font-weight:600}.event-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:22px 0}.event-card{padding:18px;border:1px solid #304047;border-radius:7px;background:#192b31}.event-card strong,.event-card span{display:block}.event-card span{font-size:.68rem;color:#a5b3b2;margin-top:8px}.empty{color:#a5b3b2;font-size:.82rem;padding:16px 0}.secondary{border:1px solid #6b8079;color:#edf1eb}.sandbox{display:inline-block;padding:7px 10px;border:1px solid #c99e65;color:#eccca1;font-size:.7rem;letter-spacing:.08em}.prose h2{margin:18px 0}.prose ol{padding-left:22px;color:#d4ddd7;line-height:1.9}.prose li{padding:8px 0}.prose p{margin-top:20px;max-width:780px}.page-content svg{width:100%;height:auto;margin:18px 0}.page-content svg[hidden]{display:none}@media(max-width:740px){.event-grid{grid-template-columns:1fr}.page-content .panel{padding:20px}.panel-head{align-items:flex-start;flex-direction:column}.site-header nav{gap:12px}.site-header nav a{font-size:.65rem}}
`;
