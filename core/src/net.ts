// Resource signatures. A PerformanceObserver reports (origin, pathname,
// initiatorType) for resources an in-scope rule expects: the declared
// pathname, on the document's own origin or on the origin the rule names. A
// resource from any other origin is never reported, so an origin in an event
// is always a declared one. It reads no method, header, or body, and it wraps
// nothing.

import { INITIATOR_TYPES } from './events.ts';
import type { ResourceSignature } from './events.ts';

export type ResourceObserverOptions = {
  readonly window: any;
  // The resources that rules in scope now expect, each as its origin followed
  // by its pathname.
  readonly expected: () => ReadonlySet<string>;
  readonly report: (signature: ResourceSignature) => void;
  // Called once if the per-document limit is reached; observation then stops.
  readonly onLimit?: () => void;
  readonly limit?: number;
};

export type ResourceObserver = { stop(): void };

const DEFAULT_LIMIT = 256;
const IDLE: ResourceObserver = { stop() {} };

export function observeResources(options: ResourceObserverOptions): ResourceObserver {
  const Observer = options.window.PerformanceObserver;
  if (typeof Observer !== 'function') return IDLE;
  const limit = options.limit ?? DEFAULT_LIMIT;
  let sent = 0;
  let stopped = false;
  let observer: any = null;

  const stop = (): void => {
    stopped = true;
    try {
      if (observer !== null) observer.disconnect();
    } catch {
      // Nothing to release.
    }
  };

  const onEntries = (list: any): void => {
    if (stopped) return;
    let wanted: ReadonlySet<string> | null = null;
    for (const entry of list.getEntries()) {
      if (entry.entryType !== 'resource') continue;
      let url: URL;
      try {
        url = new URL(String(entry.name));
      } catch {
        continue;
      }
      if (wanted === null) wanted = options.expected();
      if (!wanted.has(`${url.origin}${url.pathname}`)) continue;
      if (sent >= limit) {
        stop();
        if (options.onLimit !== undefined) options.onLimit();
        return;
      }
      sent += 1;
      options.report({
        origin: url.origin,
        pathname: url.pathname,
        initiatorType: INITIATOR_TYPES.find((candidate) => candidate === entry.initiatorType) ?? 'other',
      });
    }
  };

  try {
    observer = new Observer(onEntries);
    observer.observe({ type: 'resource', buffered: true });
  } catch {
    return IDLE;
  }
  return { stop };
}
