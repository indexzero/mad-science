import { admit, check, LIMITS } from './policy.js';
import { loadArtifact, SandboxSession } from './loader.js';

function attributes(element, names) {
  check([...element.attributes].every((attr) => names.includes(attr.name)),
    'Unsupported attribute on ' + element.localName);
}
function declaration(element) {
  attributes(element, ['src', 'posture', 'id', 'class', 'aria-label']);
  const value = { src: element.getAttribute('src'), posture: element.getAttribute('posture'),
    stores: [], outputs: [] };
  check(value.src, 'A component source is required');
  for (const node of element.childNodes) {
    if (node.nodeType === Node.COMMENT_NODE) continue;
    if (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()) continue;
    check(node instanceof HTMLElement, 'Invalid capability declaration');
    check(node.children.length === 0 && !node.textContent.trim(), 'Capabilities must be empty elements');
    if (node.localName === 'washe-store') {
      attributes(node, ['name', 'access']);
      value.stores.push({ name: node.getAttribute('name'), access: node.getAttribute('access') });
    } else if (node.localName === 'washe-output') {
      attributes(node, ['target']);
      value.outputs.push({ target: node.getAttribute('target') });
    } else throw new Error('Unknown capability: ' + node.localName);
  }
  return value;
}
const snapshot = (element) => JSON.stringify(declaration(element));
const freezeTree = (value) => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freezeTree);
    Object.freeze(value);
  }
  return value;
};

// Host configuration is installed once, before custom elements are upgraded.
// Attribute changes cannot modify this policy or its artifact catalog.
export function registerElements({ catalog, policy = {}, ioDelayMs = 0, limits = LIMITS }) {
  const frozenCatalog = freezeTree(structuredClone(catalog));
  const frozenPolicy = freezeTree(structuredClone(policy));
  class StoreElement extends HTMLElement {}
  class OutputElement extends HTMLElement {}
  class SandboxElement extends HTMLElement {
    #session;
    #ready;
    #attempt = 0;
    #controller;
    #state = 'idle';
    #message = '';
    #plan;
    #observer = new MutationObserver(() => this.#invalidate('Declaration changed; restart to re-admit'));
    get state() { return this.#state; }
    get message() { return this.#message; }
    get grants() { return this.#state === 'active' ? this.#plan : undefined; }
    get handle() {
      check(this.#session?.state === 'active', 'Sandbox is not active');
      return this.#session.handle;
    }
    get ready() { return this.#ready ?? this.start(); }
    connectedCallback() {
      this.#ready = undefined;
      this.#observer.observe(this, { attributes: true, childList: true, subtree: true, characterData: true });
      void this.start().catch(() => {});
    }
    disconnectedCallback() {
      this.#observer.disconnect();
      this.#attempt++;
      this.#controller?.abort();
      this.#session?.close();
      this.#status('disposed', 'Element removed; capabilities revoked');
    }
    #status(state, message) {
      this.#state = state;
      this.#message = message;
      this.dispatchEvent(new CustomEvent('washe-state', { bubbles: true, detail: { state, message } }));
    }
    #invalidate(reason) {
      if (['idle', 'disposed', 'revoked', 'refused', 'failed'].includes(this.#state)) return;
      this.#attempt++;
      this.#controller?.abort();
      this.#session?.close(reason, 'revoked');
      this.#status('revoked', reason);
    }
    start() {
      if (this.#ready) return this.#ready;
      const attempt = ++this.#attempt;
      const controller = new AbortController();
      this.#controller = controller;
      const signal = controller.signal;
      this.#ready = Promise.resolve().then(async () => {
        check(this.isConnected && attempt === this.#attempt, 'Element is no longer connected');
        const raw = declaration(this);
        const original = JSON.stringify(raw);
        const plan = admit(raw, frozenCatalog, document.baseURI, frozenPolicy);
        const isLive = () => {
          try { return this.isConnected && attempt === this.#attempt && snapshot(this) === original; }
          catch { return false; }
        };
        this.#plan = plan;
        const downloadTimer = setTimeout(() =>
          controller.abort(new Error('Artifact download deadline exceeded')), limits.startupMs);
        let artifact;
        try { artifact = await loadArtifact(plan.artifact, signal); }
        finally { clearTimeout(downloadTimer); }
        check(isLive(), 'Admission was revoked');
        const session = new SandboxSession({
          plan, isLive, ioDelayMs, limits,
          emit: (text) => this.dispatchEvent(new CustomEvent('washe-output', { bubbles: true, detail: { text } })),
          onRequest: (request) => this.dispatchEvent(new CustomEvent('washe-request',
            { detail: { op: request.op, id: request.id } })),
          onState: (state, message) => { if (attempt === this.#attempt) this.#status(state, message); },
        });
        this.#session = session;
        return session.open(artifact);
      }).catch((error) => {
        if (attempt === this.#attempt && this.#state !== 'failed') this.#status('refused', error.message);
        throw error;
      });
      this.#status('loading', 'Checking declaration and artifact');
      return this.#ready;
    }
    restart() {
      check(this.isConnected, 'Reconnect the element before restarting');
      this.#attempt++;
      this.#controller?.abort();
      this.#session?.close('Sandbox restarted', 'revoked');
      // Mutations made in this same task belong to the new declaration. Do
      // not let their queued observer callback revoke the fresh admission.
      this.#observer.takeRecords();
      this.#ready = undefined;
      return this.start();
    }
    run(verb, text = '') {
      return this.handle.run(verb, text);
    }
  }
  customElements.define('washe-store', StoreElement);
  customElements.define('washe-output', OutputElement);
  customElements.define('washe-sandbox', SandboxElement);
}
