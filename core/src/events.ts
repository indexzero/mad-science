// The closed event schema and the sanitizer every adapter passes each event
// through. Events carry names and counts only: no page text, attribute value,
// form value, query string, or fragment can survive sanitizeEvent.

import { ATTRIBUTE_NAMES } from './schema.ts';

export const EVENT_KINDS = [
  'ready',
  'applied',
  'skipped',
  'drift',
  'reverted',
  'invalid-rule',
  'resource',
  'userscript-ran',
  'scope-left',
] as const;

export const REASONS = [
  'count-mismatch',
  'author-semantics',
  'out-of-scope',
  'frame',
  'budget',
  'schema',
] as const;

export const ADAPTER_NAMES = ['wkwebview', 'webextension'] as const;

export type EventKind = (typeof EVENT_KINDS)[number];
export type Reason = (typeof REASONS)[number];
export type AdapterName = (typeof ADAPTER_NAMES)[number];

export type BrowserMetadata = { product: string; version: string; engine: string };
export type BuildInfo = { coreHash: string; rulesHash: string };
export type ResourceSignature = { origin: string; pathname: string; initiatorType: string };

export type FixerEvent = {
  v: 1;
  kind: EventKind;
  t: number;
  origin: string;
  path: string;
  ruleId?: string;
  matchCount?: number;
  attrs?: string[];
  reason?: Reason;
  resource?: ResourceSignature;
  scriptId?: string;
  hash?: string;
  adapter?: AdapterName;
  browser?: BrowserMetadata;
  build?: BuildInfo;
};

export type EventFields = Omit<Partial<FixerEvent>, 'v' | 'kind' | 't' | 'origin' | 'path'>;

// The identifiers a host already knows. An adapter passes these so that an
// identifier field can only ever repeat a declared name: `ids` for ruleId and
// scriptId, `hashes` for hash and the build hashes, `labels` for the engine
// metadata.
export type Vocabulary = {
  readonly ids: readonly string[];
  readonly hashes: readonly string[];
  readonly labels: readonly string[];
};

export const MAX_STRING = 256;
export const MAX_ATTRS = 16;

// Every initiator type resource timing defines.
export const INITIATOR_TYPES = [
  'audio',
  'beacon',
  'body',
  'css',
  'early-hints',
  'embed',
  'fetch',
  'frame',
  'icon',
  'iframe',
  'image',
  'img',
  'input',
  'link',
  'navigation',
  'object',
  'other',
  'ping',
  'script',
  'track',
  'video',
  'xmlhttprequest',
] as const;

const ORIGIN = /^https?:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/;
// A parsed pathname: it starts with a slash and holds no space or control.
const PATHNAME = /^\/[\x21-\x7e]*$/;
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:+-]*$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._:+/-]*$/;

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function cap(text: string): string {
  return text.length > MAX_STRING ? text.slice(0, MAX_STRING) : text;
}

// Returns the capped string if it has the right shape and, when the host
// supplied the names it knows, is one of them.
function matching(input: unknown, shape: RegExp, known?: readonly string[]): string | undefined {
  if (typeof input !== 'string') return undefined;
  const text = cap(input);
  if (!shape.test(text)) return undefined;
  return known === undefined || known.includes(text) ? text : undefined;
}

function cleanOrigin(input: unknown): string {
  return matching(input, ORIGIN) ?? 'null';
}

// Keeps the pathname and drops any query string or fragment that follows it.
// Text that is not a pathname at all is not kept.
function cleanPath(input: unknown): string {
  if (typeof input !== 'string') return '';
  const end = input.search(/[?#]/);
  const path = cap(end === -1 ? input : input.slice(0, end));
  return PATHNAME.test(path) ? path : '';
}

function cleanResource(input: unknown): ResourceSignature | undefined {
  if (!isRecord(input)) return undefined;
  const pathname = cleanPath(input.pathname);
  const initiatorType = INITIATOR_TYPES.find((candidate) => candidate === input.initiatorType);
  if (pathname === '' || initiatorType === undefined) return undefined;
  return { origin: cleanOrigin(input.origin), pathname, initiatorType };
}

function cleanMetadata(input: unknown, known?: Vocabulary): BrowserMetadata | undefined {
  if (!isRecord(input)) return undefined;
  const product = matching(input.product, LABEL, known?.labels);
  const version = matching(input.version, LABEL, known?.labels);
  const engine = matching(input.engine, LABEL, known?.labels);
  if (product === undefined || version === undefined || engine === undefined) return undefined;
  return { product, version, engine };
}

function cleanBuild(input: unknown, known?: Vocabulary): BuildInfo | undefined {
  if (!isRecord(input)) return undefined;
  const coreHash = matching(input.coreHash, TOKEN, known?.hashes);
  const rulesHash = matching(input.rulesHash, TOKEN, known?.hashes);
  if (coreHash === undefined || rulesHash === undefined) return undefined;
  return { coreHash, rulesHash };
}

// Rebuilds an event from the closed key set. Unknown keys are dropped, every
// string is capped, and a value of the wrong shape removes its key. An object
// that is not an event at all yields null.
//
// With `known`, an identifier that the host did not declare is dropped as
// well, so no field of the result can carry free text.
export function sanitizeEvent(input: unknown, known?: Vocabulary): FixerEvent | null {
  try {
    if (!isRecord(input)) return null;
    const kind = EVENT_KINDS.find((candidate) => candidate === input.kind);
    if (kind === undefined) return null;
    const t = typeof input.t === 'number' && Number.isFinite(input.t) ? input.t : 0;
    const out: FixerEvent = { v: 1, kind, t, origin: cleanOrigin(input.origin), path: cleanPath(input.path) };

    const ruleId = matching(input.ruleId, TOKEN, known?.ids);
    if (ruleId !== undefined) out.ruleId = ruleId;

    const count = input.matchCount;
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) out.matchCount = count;

    if (Array.isArray(input.attrs)) {
      const attrs: string[] = [];
      for (const entry of input.attrs) {
        if (attrs.length >= MAX_ATTRS) break;
        const name = ATTRIBUTE_NAMES.find((candidate) => candidate === entry);
        if (name !== undefined && !attrs.includes(name)) attrs.push(name);
      }
      out.attrs = attrs;
    }

    const reason = REASONS.find((candidate) => candidate === input.reason);
    if (reason !== undefined) out.reason = reason;

    const resource = cleanResource(input.resource);
    if (resource !== undefined) out.resource = resource;

    const scriptId = matching(input.scriptId, TOKEN, known?.ids);
    if (scriptId !== undefined) out.scriptId = scriptId;

    const hash = matching(input.hash, TOKEN, known?.hashes);
    if (hash !== undefined) out.hash = hash;

    const adapter = ADAPTER_NAMES.find((candidate) => candidate === input.adapter);
    if (adapter !== undefined) out.adapter = adapter;

    const metadata = cleanMetadata(input.browser, known);
    if (metadata !== undefined) out.browser = metadata;

    const build = cleanBuild(input.build, known);
    if (build !== undefined) out.build = build;

    return out;
  } catch {
    return null;
  }
}

// Builds one event. `origin` is the document's own origin. `path` is a value
// the caller took from a declaration (a rule's or a script's scope; see
// documentPath and scopePath in scope.ts), never the text of the address bar.
export function makeEvent(
  kind: EventKind,
  origin: string,
  path: string,
  t: number,
  fields: EventFields = {},
): FixerEvent {
  return { v: 1, kind, t, origin: String(origin), path: String(path), ...fields };
}

// The extra fields of the single `ready` event.
export function readyFields(adapter: AdapterName, metadata: BrowserMetadata, build: BuildInfo): EventFields {
  return { adapter, browser: metadata, build };
}
