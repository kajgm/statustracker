import { connect } from 'node:net';

export interface Check {
  name: string;
  url: URL;
}

export interface Result {
  at: number;
  up: boolean;
  ms: number;
  /** HTTP status, or the error that stopped the check. Never the URL: the page is public. */
  detail: string;
}

/**
 * Parses CHECKS: `Name=URL` entries separated by newlines or commas.
 * URLs are http(s):// (up = any status below 400, redirects not followed) or tcp://host:port (up = connects).
 */
export function parseChecks(raw: string | undefined): Check[] {
  const checks: Check[] = [];
  for (const entry of (raw ?? '').split(/[\n,]/)) {
    const line = entry.trim();
    if (!line) continue;
    const eq = line.indexOf('=');
    const name = line.slice(0, eq).trim();
    let url: URL;
    try {
      url = new URL(line.slice(eq + 1).trim());
    } catch {
      throw new Error(`CHECKS: "${line}" is not Name=URL`);
    }
    if (eq < 1 || !name) throw new Error(`CHECKS: "${line}" has no name`);
    if (!['http:', 'https:', 'tcp:'].includes(url.protocol)) throw new Error(`CHECKS: ${name} must be http://, https:// or tcp://`);
    if (url.protocol === 'tcp:' && !url.port) throw new Error(`CHECKS: ${name} needs a port (tcp://host:port)`);
    if (checks.some((c) => c.name === name)) throw new Error(`CHECKS: ${name} is listed twice`);
    checks.push({ name, url });
  }
  return checks;
}

function tcp(url: URL, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: url.hostname, port: Number(url.port), timeout: timeoutMs });
    socket.once('connect', () => { socket.destroy(); resolve('open'); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('timeout')); });
    socket.once('error', reject);
  });
}

export async function probe(check: Check, timeoutMs: number): Promise<Result> {
  const start = performance.now();
  const at = Date.now();
  const done = (up: boolean, detail: string) => ({ at, up, ms: Math.round(performance.now() - start), detail });
  try {
    if (check.url.protocol === 'tcp:') return done(true, await tcp(check.url, timeoutMs));
    const res = await fetch(check.url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    await res.body?.cancel();
    return done(res.status < 400, `HTTP ${res.status}`);
  } catch (e) {
    // Codes only: messages can name the host.
    const err = e as Error & { code?: string; cause?: { code?: string } };
    return done(false, err.name === 'TimeoutError' || err.message === 'timeout' ? 'timeout' : err.code ?? err.cause?.code ?? 'error');
  }
}

/** Keeps each check's results for `keepMs` and re-probes every `intervalMs`. */
// shortcut: history lives in memory and resets on restart; persist it if a restart-proof uptime figure matters.
export function startChecks(checks: Check[], intervalMs: number, timeoutMs: number, keepMs = 24 * 3600_000) {
  const history = new Map<string, Result[]>(checks.map((c) => [c.name, []]));
  const run = () =>
    Promise.all(
      checks.map(async (c) => {
        const list = history.get(c.name)!;
        list.push(await probe(c, timeoutMs));
        const cutoff = Date.now() - keepMs;
        while (list.length && list[0].at < cutoff) list.shift();
      }),
    );
  const ready = run();
  const timer = setInterval(run, intervalMs);
  return { history, timer, ready };
}

/** Public view: names and results only. */
export function summary(history: Map<string, Result[]>, bars = 90) {
  return [...history].map(([name, list]) => {
    const last = list.at(-1);
    return {
      name,
      up: last?.up ?? null,
      ms: last?.ms ?? null,
      detail: last?.detail ?? 'pending',
      checkedAt: last?.at ?? null,
      uptime: list.length ? Math.round((list.filter((r) => r.up).length / list.length) * 10000) / 100 : null,
      recent: list.slice(-bars).map((r) => (r.up ? 1 : 0)),
    };
  });
}
