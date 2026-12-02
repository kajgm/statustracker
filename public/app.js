const $ = (id) => document.getElementById(id);
const BARS = 90;

function row(c) {
  const li = document.createElement('li');
  li.className = `check check--${c.up === null ? 'pending' : c.up ? 'up' : 'down'}`;
  const state = c.up === null ? 'Pending' : c.up ? 'Up' : 'Down';
  const bars = Array.from({ length: BARS }, (_, i) => c.recent[i - (BARS - c.recent.length)]);
  li.innerHTML = `
    <div class="check__head">
      <span class="dot" aria-hidden="true"></span>
      <h2></h2>
      <span class="check__state">${state}</span>
    </div>
    <div class="bars" role="img"></div>
    <p class="check__meta"></p>`;
  const h2 = li.querySelector('h2');
  if (c.link) {
    const a = document.createElement('a');
    a.href = c.link;
    a.textContent = c.name;
    h2.append(a);
  } else {
    h2.textContent = c.name;
  }
  const strip = li.querySelector('.bars');
  strip.setAttribute('aria-label', `Last ${c.recent.length} checks: ${c.recent.filter(Boolean).length} up`);
  strip.innerHTML = bars.map((b) => `<span class="bar bar--${b === undefined ? 'none' : b ? 'up' : 'down'}"></span>`).join('');
  li.querySelector('.check__meta').textContent = c.up === null ? 'Waiting for the first check' : `${c.detail} · ${c.ms} ms · ${c.uptime}% over the last 24 h`;
  return li;
}

async function load() {
  try {
    const res = await fetch('/api/status', { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    document.title = data.title;
    $('title').textContent = data.title;
    $('checks').replaceChildren(...data.checks.map(row));
    const down = data.checks.filter((c) => c.up === false);
    const overall = $('overall');
    overall.textContent = !data.checks.length ? 'Nothing to check yet.' : down.length ? `${down.length} of ${data.checks.length} down: ${down.map((c) => c.name).join(', ')}` : 'All systems up';
    overall.className = `overall overall--${!data.checks.length ? 'pending' : down.length ? 'down' : 'up'}`;
    $('updated').textContent = `Updated ${new Date().toLocaleTimeString()}, checks every ${data.intervalSeconds} s`;
    $('error').hidden = true;
  } catch {
    $('error').hidden = false;
  }
}

fetch('/version.json').then((r) => r.json()).then((v) => ($('version').textContent = `v${v.version}`)).catch(() => {});
load();
setInterval(load, 30_000);
