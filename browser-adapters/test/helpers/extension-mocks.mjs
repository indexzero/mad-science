// Stand-ins for the extension APIs the service worker and the popup use.
// They are deliberately narrow: touching any API outside the listed ones
// throws, so a test fails if the code under test reaches for more.

import { setImmediate as tick } from 'node:timers/promises';
import vm from 'node:vm';

export const EXTENSION_ID = 'a11yharnessfixerdevelopmentbuild';
export const STATE_KEY = 'fixer.diagnostics';

export const plain = (value) => JSON.parse(JSON.stringify(value));

// An object whose unknown properties throw when read.
export function strict(name, members) {
  return new Proxy(members, {
    get(target, key) {
      if (typeof key === 'symbol' || key === 'then' || key === 'toJSON') return target[key];
      if (!Object.hasOwn(target, key)) throw new Error(`${name}.${String(key)} was read, and it is not an API this extension may use`);
      return target[key];
    },
  });
}

// storage.session backed by a Map. Every call yields to the event loop first,
// so overlapping read-update-write sequences really do interleave.
export function makeSessionStorage() {
  const data = new Map();
  const listeners = [];
  const calls = { get: 0, set: 0, remove: 0 };
  let failing = false;

  function emit(key, oldValue, newValue) {
    const change = {};
    if (oldValue !== undefined) change.oldValue = oldValue;
    if (newValue !== undefined) change.newValue = newValue;
    for (const listener of listeners) listener({ [key]: change }, 'session');
  }

  const area = strict('storage.session', {
    async get(key) {
      calls.get += 1;
      await tick();
      if (failing) throw new Error('storage is unavailable');
      return data.has(key) ? { [key]: plain(data.get(key)) } : {};
    },
    async set(items) {
      calls.set += 1;
      await tick();
      if (failing) throw new Error('storage is unavailable');
      for (const [key, value] of Object.entries(items)) {
        const oldValue = data.get(key);
        data.set(key, plain(value));
        emit(key, oldValue, plain(value));
      }
    },
    async remove(key) {
      calls.remove += 1;
      await tick();
      if (failing) throw new Error('storage is unavailable');
      const oldValue = data.get(key);
      data.delete(key);
      if (oldValue !== undefined) emit(key, oldValue, undefined);
    },
  });

  return {
    area,
    calls,
    data,
    onChanged: strict('storage.onChanged', {
      addListener(listener) {
        listeners.push(listener);
      },
    }),
    state: () => (data.has(STATE_KEY) ? plain(data.get(STATE_KEY)) : undefined),
    fail(value) {
      failing = value;
    },
  };
}

// navigator.locks.request, reduced to what a mutex needs.
export function makeLocks() {
  let tail = Promise.resolve();
  const requests = [];
  return {
    requests,
    request(name, task) {
      requests.push(name);
      const result = tail.then(() => task());
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}

// Evaluates a built service-worker.js in a fresh context, as a browser does
// each time it starts the worker. `namespaces` chooses which of `browser` and
// `chrome` exist.
export function startWorker(code, { storage, namespaces = ['chrome'], locks = makeLocks() } = {}) {
  const listeners = { chrome: [], browser: [] };
  const network = [];
  const trap = (name) =>
    function forbidden() {
      network.push(name);
      throw new Error(`${name} was called; the service worker makes no network request`);
    };

  const sandbox = {
    fetch: trap('fetch'),
    XMLHttpRequest: trap('XMLHttpRequest'),
    WebSocket: trap('WebSocket'),
    EventSource: trap('EventSource'),
    importScripts: trap('importScripts'),
    navigator: locks === null ? {} : { locks, sendBeacon: trap('sendBeacon') },
    // A worker global scope has URL. It parses text and reaches nothing.
    URL,
  };
  for (const namespace of namespaces) {
    sandbox[namespace] = strict(namespace, {
      runtime: strict(`${namespace}.runtime`, {
        id: EXTENSION_ID,
        onMessage: strict(`${namespace}.runtime.onMessage`, {
          addListener(listener) {
            listeners[namespace].push(listener);
          },
        }),
      }),
      storage: strict(`${namespace}.storage`, { session: storage.area }),
    });
  }

  const context = vm.createContext(sandbox);
  new vm.Script(code, { filename: 'service-worker.js' }).runInContext(context);
  const registered = [...listeners.browser, ...listeners.chrome];

  // Delivers one message the way runtime.onMessage does and resolves with
  // what the listener returned and, when it kept the channel, its response.
  // With no second argument the sender is this extension; an explicit
  // `undefined` is delivered as given.
  function deliver(message, ...rest) {
    const sender = rest.length === 0 ? { id: EXTENSION_ID } : rest[0];
    return new Promise((resolve, reject) => {
      if (registered.length !== 1) {
        reject(new Error(`expected exactly one onMessage listener, found ${registered.length}`));
        return;
      }
      const returned = registered[0](message, sender, (response) => {
        resolve({ returned: true, response: plain(response) });
      });
      if (returned !== true) resolve({ returned, response: undefined });
    });
  }

  return { deliver, listeners, network, globals: () => Object.keys(context) };
}
