import { LIMITS, bytesOf, validId, check, checkShape, checkText } from './policy.js';

// One instance of this broker owns one store. Guest-controlled names and IDs
// never select another broker or a global namespace.
export class CapabilityBroker {
  #state = 'preparing';
  #value;
  #job;
  constructor({ access, send, emit, fatal, isLive = () => true,
    wait = () => Promise.resolve(), onRequest = () => {}, limits = LIMITS }) {
    this.access = access;
    this.send = send;
    this.emit = emit;
    this.fatal = fatal;
    this.isLive = isLive;
    this.wait = wait;
    this.onRequest = onRequest;
    this.limits = limits;
  }
  get state() { return this.#state; }
  get pending() { return this.#job?.pending.size ?? 0; }
  activate() {
    check(this.#state === 'preparing' && this.isLive(), 'Admission is no longer live');
    this.#state = 'active';
  }
  begin(id) {
    this.#live();
    check(validId(id) && !this.#job, 'A command is already running or its ID is invalid');
    this.#job = { id, seen: new Set(), pending: new Set(), bytes: 0, outputs: 0 };
  }
  complete(id) {
    this.#live();
    check(this.#job?.id === id && this.pending === 0, 'Command completed with outstanding calls');
    this.#job = undefined;
  }
  revoke() {
    this.#state = 'revoked';
    this.#job = undefined;
    this.#value = undefined;
  }
  #live() {
    check(this.#state === 'active' && this.isLive(), 'Capability is inactive or revoked');
  }
  async receive(message) {
    try {
      this.#live();
      check(message?.command === this.#job?.id && validId(message?.command),
        'Message does not belong to the active command');
      const job = this.#job;
      if (message.type === 'output') {
        checkShape(message, ['type', 'command', 'text']);
        checkText(message.text, this.limits.textBytes);
        job.outputs++;
        job.bytes += bytesOf(message.text);
        check(job.outputs <= this.limits.outputMessages && job.bytes <= this.limits.outputBytes,
          'Output budget exceeded');
        this.#live();
        this.emit(message.text);
        return;
      }
      check(message.type === 'call', 'Unknown broker operation');
      const fields = ['type', 'command', 'id', 'op'];
      if (message.op === 'store.put') fields.push('value');
      checkShape(message, fields);
      check(['store.get', 'store.put'].includes(message.op), 'Undeclared capability');
      check(validId(message.id) && !job.seen.has(message.id), 'Invalid or duplicate request ID');
      check(job.seen.size < this.limits.callsPerCommand &&
        job.pending.size < this.limits.pendingCalls, 'Outstanding call budget exceeded');
      if (message.op === 'store.put') checkText(message.value, this.limits.storeBytes);
      job.seen.add(message.id);
      job.pending.add(message.id);
      this.onRequest(message);
      await this.wait();
      // Check again after every asynchronous boundary, immediately before the effect.
      if (this.#state !== 'active' || this.#job !== job || !this.isLive()) return;
      const reply = { type: 'reply', command: job.id, id: message.id };
      if (message.op === 'store.get') reply.value = this.#value;
      else if (this.access !== 'read-write') reply.error = 'Store is read-only';
      else this.#value = message.value;
      job.pending.delete(message.id);
      this.send(reply);
    } catch (error) {
      this.revoke();
      this.fatal(error);
    }
  }
}
