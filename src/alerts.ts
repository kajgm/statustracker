// Posts to a Discord webhook when a check goes down and when it comes back.
import type { Check, Result } from './checks.ts';

const DOWN = 0xed4245;
const UP = 0x3ba55d;

export interface Alert {
  check: Check;
  down: boolean;
  detail: string;
  /** When the outage started: the first failed check. */
  since: number;
  at: number;
}

const label = (c: Check) => (c.group ? `${c.group} / ${c.name}` : c.name);
const minutes = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 90 ? `${m} min` : `${Math.round((m / 60) * 10) / 10} h`;
};

/**
 * Turns results into alerts: down after `after` failures in a row (so one blip stays quiet),
 * back up on the first success after that.
 */
// shortcut: state lives in memory, so a restart during an outage forgets it (no "back up" post, and a second "down" post); persist it if that gets noisy.
export function alertState(after = 2) {
  const fails = new Map<Check, { count: number; since: number; alerted: boolean }>();
  return (check: Check, r: Result): Alert | null => {
    const f = fails.get(check);
    if (r.up) {
      fails.delete(check);
      return f?.alerted ? { check, down: false, detail: r.detail, since: f.since, at: r.at } : null;
    }
    const next = { count: (f?.count ?? 0) + 1, since: f?.since ?? r.at, alerted: f?.alerted ?? false };
    fails.set(check, next);
    if (next.alerted || next.count < after) return null;
    next.alerted = true;
    return { check, down: true, detail: r.detail, since: next.since, at: r.at };
  };
}

export function alertMessage(a: Alert) {
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: a.down ? `${label(a.check)} is down` : `${label(a.check)} is back up`,
        url: a.check.link,
        color: a.down ? DOWN : UP,
        description: a.down ? `${a.detail}, since ${minutes(a.at - a.since)} ago` : `Down for ${minutes(a.at - a.since)}`,
        timestamp: new Date(a.at).toISOString(),
      },
    ],
  };
}

/**
 * Retries network errors, 429 and 5xx after each delay (a blip, e.g. a policy change, would lose the alert);
 * a failure is logged and never stops the checks.
 */
export async function postAlert(webhook: string, a: Alert, delays = [5_000, 30_000]) {
  for (let i = 0; ; i++) {
    let why: string;
    try {
      const res = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(alertMessage(a)),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return;
      why = String(res.status);
      if (res.status !== 429 && res.status < 500) i = delays.length; // a bad webhook won't fix itself
    } catch (err) {
      // Never log the webhook URL: it is the credential. The cause code (ENOTFOUND, ECONNRESET...) holds no URL.
      const e = err as Error & { cause?: { code?: string } };
      why = e.cause?.code ?? e.name;
    }
    if (i >= delays.length) return console.error(`alert post failed: ${why}`);
    console.warn(`alert post failed: ${why}, retrying`);
    await new Promise((r) => setTimeout(r, delays[i]));
  }
}
