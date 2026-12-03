const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const stateOf = (c) => (c.up === null ? 'pending' : c.up ? 'up' : 'down');
const pct = (n) => (n === null ? '–' : `${n}%`);
const level = (u) => (u === null ? 'none' : u >= 99.9 ? 'up' : u >= 95 ? 'warn' : 'down');

/** Latency line for the latest checks; red ticks where a check was down. */
function sparkline(latency) {
  const svg = document.createElementNS(SVG, 'svg');
  const n = Math.max(latency.length, 2);
  const max = Math.max(1, ...latency.filter((v) => v !== null));
  svg.setAttribute('viewBox', `0 0 ${n - 1} 24`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('aria-hidden', 'true');
  let d = '';
  let pen = false; // false after a gap, so the line breaks where a check was down
  latency.forEach((v, i) => {
    if (v === null) {
      const tick = document.createElementNS(SVG, 'line');
      for (const [k, val] of Object.entries({ x1: i, x2: i, y1: 0, y2: 24, class: 'spark__down' })) tick.setAttribute(k, val);
      svg.append(tick);
      pen = false;
    } else {
      d += `${pen ? 'L' : 'M'}${i} ${(22 - (v / max) * 20).toFixed(1)}`;
      pen = true;
    }
  });
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d || 'M0 22');
  path.setAttribute('class', 'spark__line');
  svg.append(path);
  return svg;
}

function row(c) {
  const li = el('li', `check check--${stateOf(c)}`);
  const head = el('div', 'check__head');
  head.append(el('span', 'dot'));
  const h3 = el('h3');
  if (c.link) {
    const a = el('a', '', c.name);
    a.href = c.link;
    h3.append(a);
  } else {
    h3.textContent = c.name;
  }
  head.append(h3);
  if (c.version) head.append(el('span', 'version', `v${c.version}`));
  head.append(el('span', 'check__state', { pending: 'Pending', up: 'Up', down: 'Down' }[stateOf(c)]));

  const days = el('div', 'days');
  days.setAttribute('role', 'img');
  days.setAttribute('aria-label', `Uptime by day, last 90 days: ${pct(c.uptime90)}`);
  for (const d of c.daily) {
    const bar = el('span', `day day--${level(d.uptime)}`);
    bar.title = `${d.day}: ${d.uptime === null ? 'no data' : `${d.uptime}% up`}`;
    days.append(bar);
  }
  const scale = el('div', 'days__scale');
  scale.append(el('span', '', '90 days ago'), el('span', '', `${pct(c.uptime90)} uptime`), el('span', '', 'Today'));

  const latency = el('div', 'latency');
  const known = c.latency.filter((v) => v !== null);
  latency.append(sparkline(c.latency), el('span', 'latency__label', known.length ? `${Math.round(known.reduce((a, b) => a + b, 0) / known.length)} ms avg` : ''));

  const meta = el('p', 'check__meta', c.up === null ? 'Waiting for the first check' : `${c.detail} · ${c.ms} ms · ${pct(c.uptime)} over the last 24 h`);
  li.append(head, days, scale, latency, meta);
  return li;
}

function render(data) {
  const groups = new Map();
  for (const c of data.checks) {
    if (!groups.has(c.group)) groups.set(c.group, []);
    groups.get(c.group).push(c);
  }
  $('groups').replaceChildren(
    ...[...groups].map(([group, checks]) => {
      const section = el('section', 'group');
      if (group) {
        const down = checks.filter((c) => c.up === false).length;
        const h2 = el('h2', 'group__title', group);
        h2.append(el('span', `group__count${down ? ' group__count--down' : ''}`, down ? `${down} down` : `${checks.length} up`));
        section.append(h2);
      }
      const list = el('ul', 'checks');
      list.append(...checks.map(row));
      section.append(list);
      return section;
    }),
  );
}

async function load() {
  try {
    const res = await fetch('/api/status', { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    document.title = data.title;
    $('title').textContent = data.title;
    render(data);
    const down = data.checks.filter((c) => c.up === false);
    const overall = $('overall');
    overall.textContent = !data.checks.length
      ? 'Nothing to check yet.'
      : down.length
        ? `${down.length} of ${data.checks.length} down: ${down.map((c) => c.name).join(', ')}`
        : 'All systems up';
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
