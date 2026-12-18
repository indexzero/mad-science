// Mocked host APIs for adapter tests: the WKWebView message handler, the
// extension runtime under either namespace, the beacon, and resource timing.

import { ALLOWLIST, BUILD } from './dom.ts';

export type Captured = {
  // Messages posted to webkit.messageHandlers.fixer.
  posted: unknown[];
  // Messages passed to runtime.sendMessage.
  sent: unknown[];
  // Beacons: the URL and the Blob handed to navigator.sendBeacon.
  beacons: { url: string; body: Blob }[];
};

export type AdapterName = 'wkwebview' | 'webextension';
export type Namespace = 'browser' | 'chrome';

// Installs the mocked host API for one adapter on a jsdom window.
export function installHost(
  win: any,
  adapter: AdapterName,
  options: { namespace?: Namespace; sendMessage?: (message: unknown) => unknown } = {},
): Captured {
  const captured: Captured = { posted: [], sent: [], beacons: [] };
  if (adapter === 'wkwebview') {
    win.webkit = {
      messageHandlers: {
        fixer: {
          postMessage(message: unknown) {
            captured.posted.push(message);
          },
        },
      },
    };
  } else {
    const sendMessage =
      options.sendMessage ??
      ((message: unknown) => {
        captured.sent.push(message);
        return Promise.resolve();
      });
    win[options.namespace ?? 'browser'] = { runtime: { sendMessage } };
  }
  Object.defineProperty(win.navigator, 'sendBeacon', {
    configurable: true,
    value(url: string, body: Blob) {
      captured.beacons.push({ url: String(url), body });
      return true;
    },
  });
  return captured;
}

// Every event the host received, in order, whichever adapter delivered it.
export function received(captured: Captured): any[] {
  return [...captured.posted, ...captured.sent.map((message: any) => message.event)];
}

export function bootstrap(adapter: AdapterName, rules: unknown[], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { adapter, bundle: { version: 1, rules }, allowlist: ALLOWLIST, build: BUILD, ...overrides };
}

export const BOOTSTRAP_KEY = '__A11Y_FIXER_BOOTSTRAP__';

export type FakeEntry = { name: string; entryType: string; initiatorType: string; [key: string]: unknown };

// A stand-in for PerformanceObserver that the test drives by hand.
export function installResourceTiming(win: any): { emit(entries: FakeEntry[]): void; observers: any[] } {
  const observers: any[] = [];
  win.PerformanceObserver = class {
    callback: (list: { getEntries(): FakeEntry[] }) => void;
    options: unknown = null;
    disconnected = false;

    constructor(callback: (list: { getEntries(): FakeEntry[] }) => void) {
      this.callback = callback;
      observers.push(this);
    }

    observe(options: unknown): void {
      this.options = options;
    }

    disconnect(): void {
      this.disconnected = true;
    }
  };
  return {
    observers,
    emit(entries) {
      for (const observer of observers) {
        if (!observer.disconnected) observer.callback({ getEntries: () => entries });
      }
    },
  };
}
