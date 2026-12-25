import { CapabilityBroker } from './broker.js';
import { LIMITS, check, checkShape, checkText } from './policy.js';

const hex = (bytes) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

async function verifiedFile(file, signal) {
  check(file.size > 0 && file.size <= 8 * 1024 * 1024 && /^[a-f0-9]{64}$/.test(file.sha256),
    'Invalid artifact catalog entry');
  const response = await fetch(file.url, { signal, cache: 'no-store', credentials: 'omit' });
  check(response.ok, 'Could not load ' + file.url);
  const reader = response.body.getReader();
  const bytes = new Uint8Array(file.size);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      check(offset + value.byteLength <= file.size, 'Artifact size exceeded: ' + file.url);
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally { await reader.cancel(); }
  check(offset === file.size &&
    hex(await crypto.subtle.digest('SHA-256', bytes)) === file.sha256,
  'Artifact integrity mismatch: ' + file.url);
  return bytes.buffer;
}

export async function loadArtifact(artifact, signal) {
  check(artifact.files.length > 0 && artifact.files.length <= 32, 'Invalid artifact file count');
  // The trusted build catalog binds interface metadata and every derived file
  // to these exact original component bytes. This is not publisher authentication.
  await verifiedFile(artifact, signal);
  const files = [];
  // Bound the host's download queue as well as the guest's request queue.
  for (let index = 0; index < artifact.files.length; index += 4) {
    files.push(...await Promise.all(artifact.files.slice(index, index + 4).map(async (file) =>
      ({ name: file.name, bytes: await verifiedFile(file, signal) }))));
  }
  const glue = files.find((file) => file.name === artifact.glue)?.bytes;
  check(glue, 'Generated bindings are missing');
  return { glue, cores: files.filter((file) => file.name.endsWith('.wasm')) };
}

export class SandboxSession {
  #state = 'preparing';
  #ready = deferred();
  #command;
  #sequence = 0;
  #startupTimer;
  #worker;
  #port;
  #broker;
  constructor({ plan, isLive, emit, onState, onRequest, ioDelayMs = 0, limits = LIMITS }) {
    this.plan = plan;
    this.isLive = isLive;
    this.onState = onState;
    this.limits = limits;
    const channel = new MessageChannel();
    this.#port = channel.port1;
    this.transferPort = channel.port2;
    this.#broker = new CapabilityBroker({
      access: plan.store.access, limits, isLive,
      send: (message) => this.#port.postMessage(message),
      emit, onRequest,
      fatal: (error) => this.close(error.message, 'revoked'),
      wait: () => ioDelayMs ? new Promise((resolve) => setTimeout(resolve, ioDelayMs)) : Promise.resolve(),
    });
    this.#port.onmessage = (event) => this.#receive(event.data);
    this.#port.onmessageerror = () => this.close('Unreadable worker message', 'failed');
    // Give the promise an observer even if a caller disposes before open().
    this.#ready.promise.catch(() => {});
    this.handle = Object.freeze({ run: (verb, text = '') => this.run(verb, text) });
  }
  get state() { return this.#state; }
  async open(artifact) {
    check(this.isLive() && this.#state === 'preparing', 'Admission was revoked');
    this.#startupTimer = setTimeout(() => this.close('Startup deadline exceeded', 'failed'), this.limits.startupMs);
    try {
      this.#worker = new Worker('/worker.js', { type: 'module' });
      this.#worker.onerror = (event) => {
        event.preventDefault();
        this.close(event.message || 'Worker failed', 'failed');
      };
      this.#worker.postMessage({ ...artifact, port: this.transferPort },
        [this.transferPort, artifact.glue, ...artifact.cores.map((file) => file.bytes)]);
    } catch (error) {
      this.close(error.message, 'failed');
    }
    return this.#ready.promise;
  }
  async run(verb, text = '') {
    check(this.#state === 'active' && this.isLive(), 'Sandbox is inactive or revoked');
    check(!this.#command, 'A command is already running');
    checkText(verb, 32);
    checkText(text);
    check(this.#sequence < 0xffffffff, 'Command ID limit reached; restart the sandbox');
    const id = ++this.#sequence;
    const command = { ...deferred(), id, timer: undefined };
    this.#broker.begin(id);
    this.#command = command;
    command.timer = setTimeout(() => this.close('Command deadline exceeded', 'revoked'), this.limits.commandMs);
    this.#port.postMessage({ type: 'invoke', command: id, verb, text });
    return command.promise;
  }
  #receive(message) {
    if (['revoked', 'disposed', 'failed'].includes(this.#state)) return;
    try {
      check(this.isLive(), 'Declaration was removed or changed');
      if (message.type === 'ready') {
        checkShape(message, ['type']);
        check(this.#state === 'preparing', 'Unexpected ready message');
        this.#broker.activate();
        this.#state = 'activating';
        this.#port.postMessage({ type: 'activate' });
      } else if (message.type === 'active') {
        checkShape(message, ['type']);
        check(this.#state === 'activating', 'Unexpected activation message');
        this.#state = 'active';
        clearTimeout(this.#startupTimer);
        this.onState('active', 'Store and output bound');
        this.#ready.resolve(this.handle);
      } else if (message.type === 'startup-error') {
        checkShape(message, ['type', 'message']);
        this.close('Initialization refused: ' + message.message, 'failed');
      } else if (message.type === 'call' || message.type === 'output') {
        void this.#broker.receive(message);
      } else if (message.type === 'done' || message.type === 'failed') {
        checkShape(message, message.type === 'done' ? ['type', 'command'] :
          ['type', 'command', 'message', 'fatal']);
        check(this.#command?.id === message.command, 'Unexpected command completion');
        if (message.type === 'failed' && message.fatal) {
          this.close(message.message, 'revoked');
          return;
        }
        this.#broker.complete(message.command);
        const command = this.#command;
        this.#command = undefined;
        clearTimeout(command.timer);
        if (message.type === 'failed') command.reject(new Error(message.message));
        else command.resolve();
      } else throw new Error('Unknown worker message');
    } catch (error) {
      this.close(error.message, 'revoked');
    }
  }
  close(reason = 'Sandbox removed', state = 'disposed') {
    if (['revoked', 'disposed', 'failed'].includes(this.#state)) return;
    this.#state = state;
    this.#broker.revoke();
    clearTimeout(this.#startupTimer);
    clearTimeout(this.#command?.timer);
    this.#command?.reject(new Error(reason));
    this.#command = undefined;
    this.#ready.reject(new Error(reason));
    this.#port.close();
    this.transferPort.close();
    this.#worker?.terminate();
    this.onState(state, reason);
  }
}
