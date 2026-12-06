export const TELEMETRY_CLIENT_JS = `(() => {
  const state = document.getElementById('stream-state');
  const freshness = document.getElementById('freshness');
  if (!state) return;
  const stream = new EventSource('/api/telemetry/stream');
  const label = value => String(value ?? '—');
  const fmtTime = value => {
    const date = new Date(value);
    return Number.isNaN(date.valueOf()) ? '—' : date.toLocaleString(undefined, { timeZone: 'UTC', hour12: false }) + ' UTC';
  };
  const setState = (name, detail) => {
    state.textContent = name;
    if (freshness) freshness.textContent = detail;
  };
  const cell = value => {
    const td = document.createElement('td');
    td.textContent = label(value);
    return td;
  };
  stream.addEventListener('telemetry', event => {
    let payload;
    try { payload = JSON.parse(event.data); }
    catch { setState('Invalid response', 'The telemetry stream returned an unreadable event.'); return; }
    const records = Array.isArray(payload.records) ? payload.records : [];
    const latest = payload.latestTimestamp ? fmtTime(payload.latestTimestamp) : 'No source timestamp';
    const age = Number.isFinite(payload.ageMs) ? Math.round(payload.ageMs / 1000) + 's old' : 'No samples';
    setState(payload.state === 'ok' ? 'Live' : payload.state === 'stale' ? 'Stale data' : payload.state === 'empty' ? 'No events' : 'Unavailable',
      'Latest source time: ' + latest + ' · ' + age);
    const tbody = document.getElementById('events');
    if (tbody) {
      tbody.replaceChildren();
      if (!records.length) {
        const tr = document.createElement('tr');
        const td = cell(payload.message || (payload.state === 'empty' ? 'No events in the selected window.' : 'Telemetry is unavailable.'));
        td.colSpan = 7; tr.append(td); tbody.append(tr);
      }
      for (const row of records) {
        const tr = document.createElement('tr');
        for (const value of [fmtTime(row.timestamp), row.service, row.source, row.event, row.route, row.status,
          row.duration_ms == null ? null : row.duration_ms + ' ms']) tr.append(cell(value));
        tbody.append(tr);
      }
    }
    const home = document.getElementById('home-events');
    if (home) {
      home.replaceChildren();
      for (const row of records.slice(0, 3)) {
        const item = document.createElement('article'); item.className = 'event-card';
        const title = document.createElement('strong'); title.textContent = label(row.event || 'Operational event');
        const meta = document.createElement('span');
        meta.textContent = [row.service, row.source, fmtTime(row.timestamp)].filter(Boolean).join(' · ');
        item.append(title, meta); home.append(item);
      }
      if (!records.length) {
        const empty = document.createElement('p'); empty.className = 'empty';
        empty.textContent = payload.message || 'No telemetry events are currently available.';
        home.append(empty);
      }
    }
    const chart = document.getElementById('duration-chart');
    if (chart) {
      const field = chart.dataset.field;
      const values = records.filter(row => Number.isFinite(row[field])).slice().reverse();
      const line = document.getElementById('duration-line');
      const empty = document.getElementById('graph-empty');
      if (values.length) {
        const max = Math.max(1, ...values.map(row => row[field]));
        line.setAttribute('points', values.map((row, index) => {
          const x = 30 + (660 * (index / Math.max(1, values.length - 1)));
          const y = 180 - (150 * row[field] / max);
          return x.toFixed(1) + ',' + y.toFixed(1);
        }).join(' '));
        chart.hidden = false; empty.hidden = true;
      } else { chart.hidden = true; empty.hidden = false; }
    }
  });
  stream.onerror = () => setState('Reconnecting / unavailable',
    'The live stream is not connected. Check Axiom dataset and query-token configuration; no sample values are shown.');
})();
`;
