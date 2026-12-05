import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { parseChecks, probe, readVersion, startChecks, summary } from '../src/checks.ts';
import { alertMessage, alertState, postAlert } from '../src/alerts.ts';
import { dayOf, openStore } from '../src/store.ts';

const listen = (s: Server | ReturnType<typeof httpServer>) =>
  new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as { port: number }).port)));

test('parseChecks reads Name=URL entries split by newlines or commas', () => {
  const checks = parseChecks(' Cards = http://cards.svc/healthz ,\nGame Server=tcp://mc.svc:25565\n\n');
  assert.deepEqual(checks.map((c) => [c.id, c.name, c.group, c.url.href]), [
    ['Cards', 'Cards', undefined, 'http://cards.svc/healthz'],
    ['Game Server', 'Game Server', undefined, 'tcp://mc.svc:25565'],
  ]);
  assert.deepEqual(parseChecks(undefined), []);
});

test('parseChecks reads a group, a link and a version endpoint in any order', () => {
  const [c] = parseChecks('Apps/Cards=http://cards.svc/healthz  version=http://cards.svc/version.json https://cards.example.com/');
  assert.deepEqual([c.id, c.group, c.name], ['Apps/Cards', 'Apps', 'Cards']);
  assert.equal(c.link, 'https://cards.example.com/');
  assert.equal(c.version?.href, 'http://cards.svc/version.json');
  // The same name may appear in two groups.
  assert.equal(parseChecks('A/X=http://a,B/X=http://b').length, 2);
});

test('parseChecks refuses bad entries', () => {
  assert.throws(() => parseChecks('http://no-name'), /no name|Name=URL/);
  assert.throws(() => parseChecks('A=not a url'), /Name=URL/);
  assert.throws(() => parseChecks('A=ftp://x'), /http/);
  assert.throws(() => parseChecks('A=tcp://x'), /port/);
  assert.throws(() => parseChecks('A=http://x,A=http://y'), /twice/);
  assert.throws(() => parseChecks('A=http://x javascript:alert(1)'), /link/);
  assert.throws(() => parseChecks('A=http://x https://y https://z'), /link/);
  assert.throws(() => parseChecks('A=http://x version=tcp://y:1'), /version/);
  assert.throws(() => parseChecks('A=tcp://x:1 alerts=^B'), /alerts/);
  assert.throws(() => parseChecks('A=http://x alerts=('), /regex/);
});

test('probe with alerts=: down while a matching alert fires', async () => {
  const body = (alerts: unknown) => JSON.stringify({ status: 'success', data: { alerts } });
  const http = httpServer((req, res) => {
    const firing = (alertname: string, state = 'firing') => ({ labels: { alertname }, state });
    if (req.url === '/ok') return res.end(body([firing('Watchdog'), firing('BackupJobFailed', 'pending')]));
    if (req.url === '/bad') return res.end(body([firing('Watchdog'), firing('BackupJobFailed'), firing('BackupFileStale')]));
    if (req.url === '/junk') return res.end('{}');
    res.writeHead(302, { location: '/' }).end();
  });
  const port = await listen(http);
  const check = async (path: string) => {
    const [c] = parseChecks(`B=http://127.0.0.1:${port}${path} alerts=^Backup`);
    const r = await probe(c, 1000);
    return [r.up, r.detail];
  };
  assert.deepEqual(await check('/ok'), [true, 'none firing']);
  assert.deepEqual(await check('/bad'), [false, '2 firing']);
  assert.deepEqual(await check('/junk'), [false, 'not an alerts API']);
  assert.deepEqual(await check('/moved'), [false, 'HTTP 302']);
  http.close();
});

test('probe: http status, redirect, closed port, tcp; readVersion', async () => {
  const http = httpServer((req, res) => {
    if (req.url === '/version.json') return res.end('{"version":"1.2.3"}');
    if (req.url === '/evil.json') return res.end('{"version":"<img src=x onerror=alert(1)>"}');
    res.writeHead(req.url === '/down' ? 503 : req.url === '/moved' ? 302 : 200, { location: '/' });
    res.end();
  });
  const hp = await listen(http);
  const tcp = createServer((s) => s.end());
  const tp = await listen(tcp);
  const check = (url: string) => probe({ id: 'x', name: 'x', url: new URL(url) }, 1000);

  assert.equal((await check(`http://127.0.0.1:${hp}/`)).up, true);
  assert.equal((await check(`http://127.0.0.1:${hp}/moved`)).up, true);
  const down = await check(`http://127.0.0.1:${hp}/down`);
  assert.deepEqual([down.up, down.detail], [false, 'HTTP 503']);
  assert.equal((await check(`tcp://127.0.0.1:${tp}`)).up, true);
  assert.equal(await readVersion(new URL(`http://127.0.0.1:${hp}/version.json`), 1000), '1.2.3');
  assert.equal(await readVersion(new URL(`http://127.0.0.1:${hp}/evil.json`), 1000), undefined);
  assert.equal(await readVersion(new URL(`http://127.0.0.1:${hp}/`), 1000), undefined);

  http.closeAllConnections();
  await new Promise((r) => http.close(r));
  await new Promise((r) => tcp.close(r));
  // The tcp test port: fetch has no kept-alive socket there to reuse, so this is a fresh, refused connection.
  const closed = await check(`http://127.0.0.1:${tp}/`);
  assert.deepEqual([closed.up, closed.detail], [false, 'ECONNREFUSED']);
  const tcpClosed = await check(`tcp://127.0.0.1:${tp}`);
  assert.deepEqual([tcpClosed.up, tcpClosed.detail], [false, 'ECONNREFUSED']);
});

test('store keeps 24 h of results and 90 days of daily totals', () => {
  const store = openStore(':memory:');
  const now = new Date(2026, 11, 3, 15).getTime();
  const H = 3600_000;
  const add = (at: number, up: boolean) => store.add('A', { at, up, ms: 10, detail: up ? 'HTTP 200' : 'HTTP 503' });
  add(now - 100 * 24 * H, true); // pruned
  add(now - 2 * 24 * H, false);
  add(now - 2 * 24 * H + H, true);
  add(now - H, true);
  add(now - 30 * 60_000, false);
  add(now - 60_000, true);
  store.prune(now);

  assert.deepEqual(store.recent('A', 2).map((r) => r.up), [false, true]);
  assert.equal(store.recent('A', 90).length, 3); // older results pruned after 24 h
  assert.equal(store.uptimeSince('A', now - 24 * H), 66.67);
  const { uptime, days } = store.daily('A', 90, now);
  assert.equal(days.length, 90);
  assert.equal(days.at(-1)!.day, dayOf(now));
  assert.equal(days.at(-1)!.uptime, 66.67);
  assert.equal(days.at(-3)!.uptime, 50);
  assert.equal(days[0].uptime, null);
  assert.equal(uptime, 60); // 3 of 5 checks over the kept days
  store.close();
});

test('alerts: one blip stays quiet; down after two failures, once; back up after', () => {
  const [c] = parseChecks('Infra/Vault=tcp://vault:8200 https://vault.example');
  const alert = alertState(2);
  const r = (at: number, up: boolean) => ({ at, up, ms: 1, detail: up ? 'open' : 'ECONNREFUSED' });
  assert.equal(alert(c, r(0, false)), null);
  assert.equal(alert(c, r(60_000, true)), null); // blip
  assert.equal(alert(c, r(120_000, false)), null);
  const down = alert(c, r(180_000, false));
  assert.deepEqual([down?.down, down?.since], [true, 120_000]);
  assert.equal(alert(c, r(240_000, false)), null); // already alerted
  const up = alert(c, r(600_000, true));
  assert.deepEqual([up?.down, up?.since], [false, 120_000]);
  const msg = alertMessage(up!).embeds[0];
  assert.equal(msg.title, 'Infra / Vault is back up');
  assert.equal(msg.description, 'Down for 8 min');
  assert.equal(msg.url, 'https://vault.example');
  assert.deepEqual(alertMessage(down!).allowed_mentions, { parse: [] });
});

test('postAlert retries a failed post, but not a 4xx', async () => {
  let calls = 0;
  const server = httpServer((req, res) => {
    calls++;
    res.writeHead(req.url === '/bad' ? 404 : calls < 3 ? 503 : 204).end();
  });
  const port = await listen(server);
  const [c] = parseChecks('Vault=tcp://vault:8200');
  const a = { check: c, down: true, detail: 'timeout', since: 0, at: 0 };
  await postAlert(`http://127.0.0.1:${port}/ok`, a, [1, 1]);
  assert.equal(calls, 3);
  calls = 0;
  await postAlert(`http://127.0.0.1:${port}/bad`, a, [1, 1]);
  assert.equal(calls, 1);
  server.close();
});

test('summary exposes names, groups, links and results, never URLs', async () => {
  const store = openStore(':memory:');
  const checks = parseChecks('Lab/Secret=http://127.0.0.1:1/hidden-path https://public.example/ version=http://127.0.0.1:1/v');
  const { versions, timer, ready } = startChecks(checks, { store, intervalMs: 60_000, timeoutMs: 500 });
  await ready;
  clearInterval(timer);
  const [s] = summary(checks, store, versions);
  assert.deepEqual([s.name, s.group, s.link, s.up, s.version], ['Secret', 'Lab', 'https://public.example/', false, null]);
  assert.equal(s.uptime, 0);
  assert.deepEqual(s.latency, [null]);
  assert.equal(s.daily.at(-1)!.uptime, 0);
  assert.doesNotMatch(JSON.stringify(summary(checks, store, versions)), /127\.0\.0\.1|hidden-path/);
  store.close();
});
