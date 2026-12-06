const STREAM='/api/telemetry/stream';

export function telemetryBroadcast() {
  return `<section class="dunesub-telemetry-broadcast" role="status" aria-live="polite" data-state="connecting">
    <span class="dunesub-telemetry-pulse" aria-hidden="true"></span>
    <strong>Live ecosystem telemetry</strong>
    <span id="dunesub-telemetry-status">Connecting to the verified event stream…</span>
    <span class="dunesub-telemetry-count">Events <b id="dunesub-telemetry-count">—</b></span>
    <span class="dunesub-telemetry-time">Updated <b id="dunesub-telemetry-time">—</b></span>
  </section>`;
}

export const TELEMETRY_BROADCAST_JS = String.raw`(() => {
  const root=document.querySelector('.dunesub-telemetry-broadcast');
  if(!root || root.dataset.bound==='true') return;
  root.dataset.bound='true';
  const status=document.getElementById('dunesub-telemetry-status');
  const count=document.getElementById('dunesub-telemetry-count');
  const time=document.getElementById('dunesub-telemetry-time');
  const stream=window.__dunesubTelemetryStream || (window.__dunesubTelemetryStream=new EventSource('/api/telemetry/stream'));
  stream.addEventListener('ready',()=>{
    root.dataset.state='ok';status.textContent='Connected; awaiting the next Axiom snapshot.';
  });
  stream.addEventListener('telemetry',event=>{
    let data;
    try{data=JSON.parse(event.data);}catch{
      root.dataset.state='error';status.textContent='Invalid telemetry frame; reconnecting.';return;
    }
    if(!data || !Array.isArray(data.events) || data.status==='unavailable'){
      root.dataset.state='error';status.textContent='Axiom query unavailable; retrying automatically.';return;
    }
    root.dataset.state=data.status==='ok'&&!data.stale?'ok':'stale';
    count.textContent=String(data.count ?? 0);
    const stamp=data.queriedAt || data.latestEventAt;
    time.textContent=stamp ? new Date(stamp).toLocaleTimeString() : 'No source timestamp';
    status.textContent=data.status==='empty'?'Axiom query succeeded; no events returned.':
      data.stale?'Snapshot received; latest source data is stale.':
      'Broadcasting sanitized Axiom telemetry to this page.';
  });
  stream.onerror=()=>{
    root.dataset.state='error';status.textContent='Stream disconnected; browser reconnect is active.';
  };
})();`;

export function telemetryBroadcastScript() {
  return '<script src="/__dunesub/telemetry-broadcast.js" defer></script>';
}
