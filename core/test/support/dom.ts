// Shared test helpers: jsdom documents, a manual clock, an event recorder, and
// rule fixtures. Nothing here opens a real browser or touches the network.

import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';

import type { Clock, Host } from '../../src/core.ts';
import type { FixerEvent } from '../../src/events.ts';
import { validateAllowlist, validateBundle } from '../../src/schema.ts';
import type { Rule } from '../../src/schema.ts';

export const ORIGIN = 'http://127.0.0.1:41731';
export const LIVE_ORIGIN = 'https://sportsbook.example';
export const ALLOWLIST = { version: 1, origins: [ORIGIN, LIVE_ORIGIN] };
export const ALLOWED = validateAllowlist(ALLOWLIST).origins;
export const BUILD = { coreHash: 'c'.repeat(64), rulesHash: 'd'.repeat(64) };

export type PageOptions = {
  url?: string;
  head?: string;
  runScripts?: 'outside-only';
  // Keep errors that jsdom reports for the page (such as a listener the test
  // makes throw on purpose) out of the test output.
  quiet?: boolean;
};

// Builds a fully loaded jsdom document. No script in the markup ever runs.
export async function page(body: string, options: PageOptions = {}): Promise<JSDOM> {
  const dom = new JSDOM(
    `<!doctype html><html lang="en"><head><title>Fixture</title>${options.head ?? ''}</head><body>${body}</body></html>`,
    {
      url: options.url ?? `${ORIGIN}/odds-cell.html`,
      pretendToBeVisual: true,
      ...(options.runScripts !== undefined ? { runScripts: options.runScripts } : {}),
      ...(options.quiet === true ? { virtualConsole: new VirtualConsole() } : {}),
    },
  );
  // Wait for load and the pageshow that follows it, so no test sees a stray
  // history event from the document's own startup.
  if (dom.window.document.readyState !== 'complete') {
    await new Promise((resolve) => dom.window.addEventListener('load', resolve, { once: true }));
  }
  await new Promise((resolve) => setImmediate(resolve));
  return dom;
}

// Lets queued microtasks and immediates run, which is when jsdom delivers
// mutation records and history events.
export function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A clock the test advances by hand.
export class FakeClock implements Clock {
  time = 0;
  private next = 1;
  private timers = new Map<number, { due: number; callback: () => void }>();

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, ms: number): unknown {
    const handle = this.next;
    this.next += 1;
    this.timers.set(handle, { due: this.time + ms, callback });
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  get pending(): number {
    return this.timers.size;
  }

  // Moves time forward, running every timer that comes due, in order.
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      let chosen: number | null = null;
      for (const [handle, timer] of this.timers) {
        if (timer.due > end) continue;
        if (chosen === null || timer.due < (this.timers.get(chosen) as { due: number }).due) chosen = handle;
      }
      if (chosen === null) break;
      const timer = this.timers.get(chosen) as { due: number; callback: () => void };
      this.timers.delete(chosen);
      this.time = Math.max(this.time, timer.due);
      timer.callback();
    }
    this.time = end;
  }
}

export type Recorder = {
  events: FixerEvent[];
  kinds(): string[];
  of(kind: string): FixerEvent[];
  host(rules: Rule[]): Host;
};

export function recorder(): Recorder {
  const events: FixerEvent[] = [];
  return {
    events,
    kinds: () => events.map((event) => event.kind),
    of: (kind) => events.filter((event) => event.kind === kind),
    host: (rules) => ({
      rules: () => rules,
      report: (event) => {
        events.push(event);
      },
      browserMetadata: () => ({ product: 'jsdom', version: '0', engine: 'test' }),
    }),
  };
}

// The dispatch's example rule, as raw rule-file JSON.
export function oddsRule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'fixture-odds-cell',
    scope: { scheme: 'http', host: '127.0.0.1', port: 41731, path: '/odds-cell.html', frame: 'top' },
    selector: "[data-testid='odds-home']",
    expectedMatches: 1,
    patch: { role: 'button', 'aria-label': 'Home win, 2.10', tabindex: '0', keyboardActivation: true },
    ...overrides,
  };
}

// Validates raw rules and returns them compiled; fails the test if any is
// rejected.
export function compile(...raw: Record<string, unknown>[]): Rule[] {
  const result = validateBundle({ version: 1, rules: raw }, ALLOWED);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    result.invalid.map((entry) => entry.errors),
    [],
  );
  return result.rules;
}

// Every attribute of every element, as "tag#index name=value" lines.
export function attributeSnapshot(doc: Document): string[] {
  const lines: string[] = [];
  Array.from(doc.querySelectorAll('*')).forEach((element, index) => {
    for (const attribute of Array.from(element.attributes)) {
      lines.push(`${element.localName}#${index} ${attribute.name}=${attribute.value}`);
    }
  });
  return lines;
}
