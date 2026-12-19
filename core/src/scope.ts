// Structured scope matching.
//
// A scope names one document by parsed URL components and a frame policy.
// Nothing here compares a raw string prefix: the document URL is parsed and
// its scheme, hostname, effective port, and pathname are compared one by one.

export type Scheme = 'http' | 'https';

export type OriginParts = {
  readonly scheme: Scheme;
  readonly hostname: string;
  readonly port: number;
  readonly origin: string;
};

export type FramePolicy = 'top' | OriginParts;

export type PathSegment = { readonly literal: string } | { readonly param: string };

export type PathPattern = {
  readonly source: string;
  readonly segments: readonly PathSegment[];
  readonly rest: boolean;
};

export type CompiledScope = {
  readonly scheme: Scheme;
  readonly hostname: string;
  readonly port: number;
  readonly origin: string;
  readonly path: string | null;
  readonly pattern: PathPattern | null;
  readonly frame: FramePolicy;
};

export type FrameOrigin = {
  readonly scheme: string;
  readonly hostname: string;
  readonly port: number | null;
};

export type DocumentContext = {
  readonly scheme: string;
  readonly hostname: string;
  readonly port: number | null;
  readonly pathname: string;
  readonly userInfo: boolean;
  readonly isTop: boolean;
  readonly top: FrameOrigin | null;
};

export type ScopeMatch =
  | { readonly match: true }
  | { readonly match: false; readonly reason: 'out-of-scope' | 'frame' };

export type OriginResult =
  | { readonly ok: true; readonly origin: OriginParts }
  | { readonly ok: false; readonly error: string };

export type PatternResult =
  | { readonly ok: true; readonly pattern: PathPattern }
  | { readonly ok: false; readonly error: string };

export type ScopeResult =
  | { readonly ok: true; readonly scope: CompiledScope }
  | { readonly ok: false; readonly errors: string[] };

const RULE_SCOPE_KEYS = ['scheme', 'host', 'port', 'path', 'pathname', 'frame'];
const SCRIPT_SCOPE_KEYS = ['origin', 'pathname', 'frame'];
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ORIGIN_SHAPE = /^(https?):\/\/([^/?#\\\s]*)$/;
// Characters a URL parser leaves alone in a pathname and that carry no meaning
// in URL Pattern syntax. Anything else must arrive percent-encoded.
const LITERAL_SEGMENT = /^(?:[A-Za-z0-9._~!$&',;=@-]|%[0-9A-Fa-f]{2})*$/;
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_PATTERN_LENGTH = 512;

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function defaultPort(scheme: string): number | null {
  if (scheme === 'http') return 80;
  if (scheme === 'https') return 443;
  return null;
}

function effectivePort(scheme: string, portText: string): number | null {
  return portText === '' ? defaultPort(scheme) : Number(portText);
}

function serializeOrigin(scheme: Scheme, hostname: string, port: number): string {
  return port === defaultPort(scheme) ? `${scheme}://${hostname}` : `${scheme}://${hostname}:${port}`;
}

// Returns a reason the host is unacceptable, or null when it is acceptable.
function checkHost(scheme: Scheme, host: unknown): string | null {
  if (typeof host !== 'string') return 'host must be a string';
  if (host === '') return 'host must not be empty';
  if (host.includes('@')) return 'host must not carry user-info';
  if (host.includes('*')) return 'host must not use a wildcard';
  if (/[^\x00-\x7f]/.test(host)) return 'a non-ASCII host must be given in punycode';
  if (scheme === 'http') {
    return host === '127.0.0.1' || host === 'localhost'
      ? null
      : 'an http scope must use host 127.0.0.1 or localhost';
  }
  if (host.length > 253) return 'host is too long';
  const labels = host.split('.');
  for (const label of labels) {
    if (!HOST_LABEL.test(label)) return 'host must be an exact lowercase DNS name';
  }
  const last = labels[labels.length - 1];
  if (/^[0-9]+$/.test(last) || /^0x[0-9a-f]*$/.test(last)) {
    return 'an https scope must not use an IP literal';
  }
  return null;
}

function checkPort(port: unknown): number | null {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}

// Parses one exact origin: scheme://host[:port], nothing else.
export function parseOrigin(input: unknown): OriginResult {
  if (typeof input !== 'string') return { ok: false, error: 'origin must be a string' };
  const shape = ORIGIN_SHAPE.exec(input);
  if (shape === null) {
    return { ok: false, error: 'origin must be http(s)://host[:port] with no path, query, or fragment' };
  }
  const scheme = shape[1] as Scheme;
  const authority = shape[2];
  if (authority.includes('@')) return { ok: false, error: 'origin must not carry user-info' };
  const colon = authority.indexOf(':');
  const host = colon === -1 ? authority : authority.slice(0, colon);
  const portText = colon === -1 ? null : authority.slice(colon + 1);
  const hostError = checkHost(scheme, host);
  if (hostError !== null) return { ok: false, error: hostError };
  let port: number;
  if (portText === null) {
    if (scheme === 'http') return { ok: false, error: 'an http origin needs an explicit port' };
    port = 443;
  } else {
    const parsed = /^[1-9][0-9]{0,4}$/.test(portText) ? checkPort(Number(portText)) : null;
    if (parsed === null) return { ok: false, error: 'origin port must be an integer from 1 to 65535' };
    port = parsed;
  }
  return { ok: true, origin: { scheme, hostname: host, port, origin: serializeOrigin(scheme, host, port) } };
}

// Compiles the supported subset of URL Pattern pathname syntax: literal
// segments, `:name` for exactly one non-empty segment, and one trailing `*`
// segment for any remainder. Every other construct is rejected.
export function compilePathPattern(source: unknown): PatternResult {
  if (typeof source !== 'string') return { ok: false, error: 'pathname pattern must be a string' };
  if (source.length > MAX_PATTERN_LENGTH) return { ok: false, error: 'pathname pattern is too long' };
  if (!source.startsWith('/')) return { ok: false, error: 'pathname pattern must start with "/"' };
  const parts = source.slice(1).split('/');
  const segments: PathSegment[] = [];
  const names = new Set<string>();
  let rest = false;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    const last = index === parts.length - 1;
    if (part === '*') {
      if (!last) return { ok: false, error: 'pathname pattern allows "*" only as the final segment' };
      rest = true;
      continue;
    }
    if (part.startsWith(':')) {
      const name = part.slice(1);
      if (!PARAM_NAME.test(name)) {
        return { ok: false, error: 'pathname pattern ":name" must be a whole segment with a plain name' };
      }
      if (names.has(name)) return { ok: false, error: 'pathname pattern repeats a ":name"' };
      names.add(name);
      segments.push({ param: name });
      continue;
    }
    if (part === '' && !last) return { ok: false, error: 'pathname pattern has an empty segment' };
    if (DOT_SEGMENT.test(part)) return { ok: false, error: 'pathname pattern has a dot segment' };
    if (!LITERAL_SEGMENT.test(part)) {
      return { ok: false, error: 'pathname pattern uses an unsupported construct or character' };
    }
    segments.push({ literal: part });
  }
  return { ok: true, pattern: { source, segments, rest } };
}

export function matchPathPattern(pattern: PathPattern, pathname: string): boolean {
  if (typeof pathname !== 'string' || !pathname.startsWith('/')) return false;
  const parts = pathname.slice(1).split('/');
  const fixed = pattern.segments.length;
  if (pattern.rest ? parts.length < fixed + 1 : parts.length !== fixed) return false;
  for (let index = 0; index < fixed; index += 1) {
    const segment = pattern.segments[index];
    if ('literal' in segment) {
      if (parts[index] !== segment.literal) return false;
    } else if (parts[index] === '') {
      return false;
    }
  }
  return true;
}

function checkExactPath(path: unknown): string | null {
  if (typeof path !== 'string' || !path.startsWith('/')) {
    return 'scope.path must be a pathname starting with "/"';
  }
  let parsed: URL;
  try {
    parsed = new URL(`http://127.0.0.1${path}`);
  } catch {
    return 'scope.path is not a valid pathname';
  }
  if (parsed.pathname !== path || parsed.search !== '' || parsed.hash !== '') {
    return 'scope.path must be an exact, already-normalized pathname with no query or fragment';
  }
  return null;
}

function compileFrame(input: unknown, allowlist: readonly string[], errors: string[]): FramePolicy | null {
  if (input === 'top') return 'top';
  if (isRecord(input)) {
    const keys = Object.keys(input);
    if (keys.length !== 1 || keys[0] !== 'origin') {
      errors.push('scope.frame object must hold exactly one key, "origin"');
      return null;
    }
    const parsed = parseOrigin(input.origin);
    if (!parsed.ok) {
      errors.push(`scope.frame.origin: ${parsed.error}`);
      return null;
    }
    if (!allowlist.includes(parsed.origin.origin)) {
      errors.push('scope.frame.origin is not on the allowlist');
      return null;
    }
    return parsed.origin;
  }
  errors.push('scope.frame must be "top" or { "origin": "<origin on the allowlist>" }');
  return null;
}

// Rule scope: { scheme, host, port?, path | pathname, frame }.
export function compileRuleScope(input: unknown, allowlist: readonly string[]): ScopeResult {
  if (!isRecord(input)) return { ok: false, errors: ['scope must be an object'] };
  const errors: string[] = [];
  for (const key of Object.keys(input)) {
    if (!RULE_SCOPE_KEYS.includes(key)) errors.push(`scope has unknown key "${key}"`);
  }

  const scheme = input.scheme === 'http' || input.scheme === 'https' ? input.scheme : null;
  if (scheme === null) errors.push('scope.scheme must be "http" or "https"');

  let hostname: string | null = null;
  if (scheme !== null) {
    const hostError = checkHost(scheme, input.host);
    if (hostError === null) hostname = input.host as string;
    else errors.push(`scope.host: ${hostError}`);
  }

  let port: number | null = null;
  if (input.port === undefined) {
    if (scheme === 'http') errors.push('an http scope needs an explicit port');
    else if (scheme === 'https') port = 443;
  } else {
    port = checkPort(input.port);
    if (port === null) errors.push('scope.port must be an integer from 1 to 65535');
  }

  const hasPath = input.path !== undefined;
  const hasPattern = input.pathname !== undefined;
  let path: string | null = null;
  let pattern: PathPattern | null = null;
  if (hasPath === hasPattern) {
    errors.push('scope needs exactly one of "path" (exact) or "pathname" (pattern)');
  } else if (hasPath) {
    const pathError = checkExactPath(input.path);
    if (pathError === null) path = input.path as string;
    else errors.push(pathError);
  } else {
    const compiled = compilePathPattern(input.pathname);
    if (compiled.ok) pattern = compiled.pattern;
    else errors.push(`scope.pathname: ${compiled.error}`);
  }

  const frame = input.frame === undefined ? null : compileFrame(input.frame, allowlist, errors);
  if (input.frame === undefined) errors.push('scope.frame is required');

  if (scheme === null || hostname === null || port === null || frame === null || errors.length > 0) {
    return { ok: false, errors: errors.length > 0 ? errors : ['scope is invalid'] };
  }
  const origin = serializeOrigin(scheme, hostname, port);
  // Loopback http included: a rule may name only an origin the owner listed.
  if (!allowlist.includes(origin)) {
    return { ok: false, errors: ['scope origin is not on the allowlist'] };
  }
  return { ok: true, scope: { scheme, hostname, port, origin, path, pattern, frame } };
}

// User-script scope: { origin, pathname, frame? }. The frame defaults to "top".
export function compileScriptScope(input: unknown, allowlist: readonly string[]): ScopeResult {
  if (!isRecord(input)) return { ok: false, errors: ['scope must be an object'] };
  const errors: string[] = [];
  for (const key of Object.keys(input)) {
    if (!SCRIPT_SCOPE_KEYS.includes(key)) errors.push(`scope has unknown key "${key}"`);
  }

  let origin: OriginParts | null = null;
  const parsed = parseOrigin(input.origin);
  if (!parsed.ok) errors.push(`scope.origin: ${parsed.error}`);
  else if (!allowlist.includes(parsed.origin.origin)) errors.push('scope.origin is not on the allowlist');
  else origin = parsed.origin;

  let pattern: PathPattern | null = null;
  const compiled = compilePathPattern(input.pathname);
  if (compiled.ok) pattern = compiled.pattern;
  else errors.push(`scope.pathname: ${compiled.error}`);

  const frame = input.frame === undefined ? 'top' : compileFrame(input.frame, allowlist, errors);

  if (origin === null || pattern === null || frame === null || errors.length > 0) {
    return { ok: false, errors: errors.length > 0 ? errors : ['scope is invalid'] };
  }
  return {
    ok: true,
    scope: {
      scheme: origin.scheme,
      hostname: origin.hostname,
      port: origin.port,
      origin: origin.origin,
      path: null,
      pattern,
      frame,
    },
  };
}

function readTop(win: any): FrameOrigin | null {
  let text: string | null = null;
  try {
    const chain = win.location.ancestorOrigins;
    if (chain && chain.length > 0) text = String(chain[chain.length - 1]);
  } catch {
    text = null;
  }
  if (text === null) {
    try {
      text = String(win.top.location.origin);
    } catch {
      return null;
    }
  }
  try {
    const url = new URL(text);
    const scheme = url.protocol.slice(0, -1);
    return { scheme, hostname: url.hostname, port: effectivePort(scheme, url.port) };
  } catch {
    return null;
  }
}

// Reads the current document's parsed URL and frame position.
export function readContext(win: any): DocumentContext | null {
  let url: URL;
  try {
    url = new URL(String(win.location.href));
  } catch {
    return null;
  }
  const scheme = url.protocol.slice(0, -1);
  let isTop = false;
  try {
    isTop = win.top === win;
  } catch {
    isTop = false;
  }
  return {
    scheme,
    hostname: url.hostname,
    port: effectivePort(scheme, url.port),
    pathname: url.pathname,
    userInfo: url.username !== '' || url.password !== '',
    isTop,
    top: isTop ? null : readTop(win),
  };
}

// The document's exact origin in canonical form, or null when the document is
// not an http(s) document or its URL carries user-info.
export function contextOrigin(context: DocumentContext): string | null {
  if (context.userInfo || context.port === null) return null;
  if (context.scheme !== 'http' && context.scheme !== 'https') return null;
  return serializeOrigin(context.scheme, context.hostname, context.port);
}

// What an event says in `path` when the document is at no declared path.
export const UNDECLARED_PATH = '/';

// The declared value a scope gives an event's `path`: its exact path, or the
// source of its pattern.
export function scopePath(scope: CompiledScope): string {
  if (scope.path !== null) return scope.path;
  return scope.pattern !== null ? scope.pattern.source : UNDECLARED_PATH;
}

// The `path` of an event that belongs to the document and to no single rule.
// It is always a declared value, never free text from the address bar: the
// live pathname when a scope of this origin names exactly that path, else the
// pattern source of the first scope of this origin whose pattern matches.
// A document at a path no scope declares reports UNDECLARED_PATH, on every
// origin, the harness's own fixture server included: a pathname can carry
// anything, and a page no rule targets has no declared name to report.
export function documentPath(
  context: DocumentContext,
  scopes: readonly CompiledScope[],
  _allowlist: readonly string[] = [],
): string {
  const origin = contextOrigin(context);
  if (origin === null) return UNDECLARED_PATH;
  let pattern: string | null = null;
  for (const scope of scopes) {
    if (scope.origin !== origin) continue;
    if (scope.path !== null) {
      if (scope.path === context.pathname) return scope.path;
    } else if (pattern === null && scope.pattern !== null && matchPathPattern(scope.pattern, context.pathname)) {
      pattern = scope.pattern.source;
    }
  }
  return pattern !== null ? pattern : UNDECLARED_PATH;
}

export function matchScope(scope: CompiledScope, context: DocumentContext): ScopeMatch {
  if (context.userInfo) return { match: false, reason: 'out-of-scope' };
  if (
    context.scheme !== scope.scheme ||
    context.hostname !== scope.hostname ||
    context.port !== scope.port
  ) {
    return { match: false, reason: 'out-of-scope' };
  }
  const pathMatches =
    scope.path !== null
      ? context.pathname === scope.path
      : scope.pattern !== null && matchPathPattern(scope.pattern, context.pathname);
  if (!pathMatches) return { match: false, reason: 'out-of-scope' };

  if (scope.frame === 'top') {
    return context.isTop ? { match: true } : { match: false, reason: 'frame' };
  }
  const top = context.top;
  if (
    context.isTop ||
    top === null ||
    top.scheme !== scope.frame.scheme ||
    top.hostname !== scope.frame.hostname ||
    top.port !== scope.frame.port
  ) {
    return { match: false, reason: 'frame' };
  }
  return { match: true };
}
