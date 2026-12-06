const STREAM='/api/telemetry/stream';

export function telemetryBroadcast() {
  return `<aside id="dunesub-telemetry-broadcast" class="dunesub-telemetry-broadcast" role="status" aria-live="polite" data-state="connecting">
    <span class="dunesub-telemetry-pulse" aria-hidden="true"></span>
    <strong>Live ecosystem telemetry</strong>
    <span id="dunesub-telemetry-status">Connecting to the verified event stream…</span>
    <span class="dunesub-telemetry-count">Events <b id="dunesub-telemetry-count">—</b></span>
    <span class="dunesub-telemetry-time">Updated <b id="dunesub-telemetry-time">—</b></span>
  </aside>
  <style>
  .dunesub-telemetry-broadcast{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:24px auto;padding:12px 16px;border:1px solid #304047;border-radius:8px;background:#17272d;color:#a5b3b2;font: .75rem/1.5 Inter,system-ui,sans-serif}
  .dunesub-telemetry-broadcast strong{color:#edf1eb;font-weight:600}
  .dunesub-telemetry-broadcast b{color:#edf1eb;font-variant-numeric:tabular-nums}
  .dunesub-telemetry-pulse{width:7px;height:7px;border-radius:50%;background:#eccca1;flex:none}
  .dunesub-telemetry-broadcast[data-state=ok] .dunesub-telemetry-pulse{background:#99c7ab}
  .dunesub-telemetry-broadcast[data-state=error] .dunesub-telemetry-pulse{background:#d58d83}
  .dunesub-telemetry-count{margin-left:auto}
  @media(max-width:600px){.dunesub-telemetry-count{margin-left:0}}
  </style>`;
}

export function telemetryBroadcastScript() {
  return `<script>
  (() => {
    const root=document.getElementById('dunesub-telemetry-broadcast');
    if(!root || root.dataset.bound==='true') return;
    root.dataset.bound='true';
    const status=document.getElementById('dunesub-telemetry-status');
    const count=document.getElementById('dunesub-telemetry-count');
    const time=document.getElementById('dunesub-telemetry-time');
    const stream=window.__dunesubTelemetryStream || (window.__dunesubTelemetryStream=new EventSource('${STREAM}'));
    stream.addEventListener('ready',()=>{
      root.dataset.state='ok';
      status.textContent='Connected; awaiting the next Axiom snapshot.';
    });
    stream.addEventListener('telemetry',event=>{
      let data;
      try{data=JSON.parse(event.data);}catch{
        root.dataset.state='error';status.textContent='Invalid telemetry frame; reconnecting.';return;
      }
      if(!data || !Array.isArray(data.events)){
        root.dataset.state='error';status.textContent='Telemetry unavailable; retrying automatically.';return;
      }
      if(data.status==='unavailable'){
        root.dataset.state='error';status.textContent='Axiom query unavailable; retrying automatically.';return;
      }
      if(data.status==='unconfigured'){
        root.dataset.state='error';status.textContent='Telemetry source is not configured.';return;
      }
      root.dataset.state=data.status==='ok'&&!data.stale?'ok':'stale';
      count.textContent=String(data.count ?? 0);
      const stamp=data.queriedAt || data.latestEventAt;
      time.textContent=stamp ? new Date(stamp).toLocaleTimeString() : 'No source timestamp';
      status.textContent=data.status==='empty'
        ? 'Axiom query succeeded; no events returned.'
        : data.stale ? 'Snapshot received; latest source data is stale.'
        : 'Broadcasting sanitized Axiom telemetry to this page.';
    });
    stream.onerror=()=>{
      root.dataset.state='error';
      status.textContent='Stream disconnected; browser reconnect is active.';
    };
  })();
  </script>`;
}
