// Text scans behind no-remote-code.test.mjs: the constructs that turn a
// string into code, and every place a text names a network location.
//
// These are regression guards over emitted text, not a parser. They fail
// closed: anything that looks like a location and cannot be read with
// certainty is refused. What a text scan cannot see stays unseen: a location
// assembled from pieces at run time ("https:" + "//" + host), a name computed
// from pieces (globalThis["ev" + "al"]), or a string held in a variable and
// handed to a timer.

// Constructs that turn a string into code, or pull code or a document in
// from somewhere else, as [name, pattern] or [name, pattern, 'code'].
//
// `eval` and `Function` are refused as calls and also as bare references, so
// reaching one indirectly ((0, eval)(...), globalThis.Function(...),
// const run = eval) is refused too, and so is a called `.constructor`.
//
// A bare-reference pattern matches a word, and a word can also occur in rule
// text ("Function room"). Those two are marked 'code': they apply to every
// script except a generated file that is proven to be nothing but one JSON
// value, which holds no code for them to find. A word inside a hyphenated
// name ("fixture-eval-cell") is a rule ID, not a reference, and is not
// matched.
export const BANNED_IN_SCRIPT = [
  ['eval(', /\beval\s*\(/],
  ['a reference to eval', /(?<![\w$-])eval(?![\w$-])/, 'code'],
  ['new Function', /\bnew\s+Function\b/],
  ['Function(', /(^|[^.\w$])Function\s*\(/m],
  ['a reference to Function', /(?<![\w$-])Function(?![\w$-])/, 'code'],
  ['a called constructor property', /\.\s*constructor\s*\(/],
  ['a constructor reached by name', /\[\s*["'`]constructor["'`]\s*\]/],
  ['importScripts(', /\bimportScripts\s*\(/],
  ['dynamic import(', /\bimport\s*\(/],
  ['a string passed to setTimeout', /\bsetTimeout\s*\(\s*["'`]/],
  ['a string passed to setInterval', /\bsetInterval\s*\(\s*["'`]/],
  ['document.write', /\bdocument\s*\.\s*write(ln)?\s*\(/],
  ['a created script element', /createElement(NS)?\s*\([^)]*["'`]script["'`]/i],
  ['a javascript: URL', /javascript:/i],
  ['a Worker', /\bnew\s+(Shared)?Worker\b/],
  ['WebAssembly', /\bWebAssembly\b/],
  ['a blob URL', /createObjectURL/],
  ['scripting.executeScript', /executeScript|\.scripting\b/],
  ['userScripts', /\.userScripts\b/],
  ['a debugger attachment', /\.debugger\b/],
];

// The names of the banned constructs a script text holds. With `data`, the
// text has been proven to be one JSON value and the 'code' patterns are left
// out; every other pattern still applies.
export function bannedIn(text, { data = false } = {}) {
  return BANNED_IN_SCRIPT.filter(([, pattern, where]) => !(data && where === 'code') && pattern.test(text)).map(
    ([name]) => name,
  );
}

// True when a script is exactly one statement that assigns one JSON value to
// the named global: `globalThis.<name> = <JSON object>;` and a newline. JSON
// is data in JavaScript too, so such a file can hold no code.
export function isJsonAssignment(text, name) {
  const statement = new RegExp(`^globalThis\\.${name} = (\\{[\\s\\S]*\\});\\n$`).exec(text);
  if (statement === null) return false;
  try {
    JSON.parse(statement[1]);
    return true;
  } catch {
    return false;
  }
}

// The one exemption. The DOM names the HTML and SVG namespaces with these two
// strings, and the core compares an element's namespaceURI with them. They
// are identifiers, not addresses: nothing fetches them. Only the exact string,
// as a whole quoted literal, is exempt; any other w3.org URL is still refused.
const DOM_NAMESPACES = ['http://www.w3.org/1999/xhtml', 'http://www.w3.org/2000/svg'];

const QUOTES = ['"', "'", '`'];

// scheme://, with the scheme in either case and each slash escaped or not.
const SCHEME_LOCATION = /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]*):((?:\\?\/){2})/g;
// A quoted literal that begins //host, which takes its scheme from the page.
const RELATIVE_LOCATION = /(["'`])((?:\\?\/){2})(?=[^\s"'`\\/])/g;

// Reads a literal from `start` through to where it ends: at its closing quote
// when it was opened by one, otherwise at the first character a location
// cannot hold. A template placeholder ends the literal part early.
function readLiteral(text, start, quote) {
  let end = start;
  let computed = false;
  for (; end < text.length; end += 1) {
    const character = text[end];
    if (character === '$' && text[end + 1] === '{') {
      computed = true;
      break;
    }
    if (quote !== null) {
      if (character === '\n') break;
      // An escaped quote does not close the literal.
      if (character === quote && text[end - 1] !== '\\') break;
    } else if (/[\s"'`<>]/.test(character)) {
      break;
    }
  }
  return { rest: text.slice(start, end), computed };
}

// Every place a text names a network location.
//   index     where the literal starts in the text
//   text      the literal as written, for a failure message
//   kind      'scheme' for scheme://..., 'relative' for a quoted //host...
//   scheme    the scheme in lower case, or null for a relative location
//   rest      what follows the two slashes, with escaped slashes unescaped
//   computed  true when a template placeholder cut the literal short
//   quote     the quote character that opens the literal, or null
export function namedLocations(text) {
  const found = [];
  for (const match of text.matchAll(SCHEME_LOCATION)) {
    const before = text[match.index - 1];
    const quote = QUOTES.includes(before) ? before : null;
    const start = match.index + match[0].length;
    const { rest, computed } = readLiteral(text, start, quote);
    found.push({
      index: match.index,
      text: text.slice(match.index, start + rest.length),
      kind: 'scheme',
      scheme: match[1].toLowerCase(),
      rest: rest.replaceAll('\\/', '/'),
      computed,
      quote,
    });
  }
  for (const match of text.matchAll(RELATIVE_LOCATION)) {
    const start = match.index + match[0].length;
    const { rest, computed } = readLiteral(text, start, match[1]);
    found.push({
      index: match.index + 1,
      text: text.slice(match.index + 1, start + rest.length),
      kind: 'relative',
      scheme: null,
      rest: rest.replaceAll('\\/', '/'),
      computed,
      quote: match[1],
    });
  }
  return found.sort((left, right) => left.index - right.index);
}

// The host part of a location as written: everything up to the path.
function authorityOf(location) {
  return location.rest.split(/[/?#]/, 1)[0];
}

// True when the location has a host written out in the text. A bare
// "https://" that code completes at run time has none.
export function hasLiteralHost(location) {
  return authorityOf(location) !== '';
}

export function isNamespaceLiteral(location, text) {
  if (location.quote === null) return false;
  return DOM_NAMESPACES.some((namespace) => text.startsWith(`${namespace}${location.quote}`, location.index));
}

// Why a named location is not allowed, or null when it is allowed.
//
// A location is allowed when it is http or https, carries no user-info and no
// escape sequence, parses as a URL, and its host is an allowlisted host for
// that scheme. Where a port is written out, the whole origin must be on the
// allowlist. `origins` are the allowlist's origins as parseExactOrigin
// returns them.
export function refusal(location, origins, text = '') {
  if (location.kind === 'relative') return 'a protocol-relative location takes its scheme from the page';
  if (location.scheme !== 'http' && location.scheme !== 'https') {
    return `the scheme ${location.scheme}: is not http or https`;
  }
  if (isNamespaceLiteral(location, text)) return null;

  const authority = authorityOf(location);
  if (authority === '') return null;
  // In a string literal "\@" is "@" and "\x2f" is "/", so the host a browser
  // would use cannot be read from a literal that still holds an escape.
  if (location.rest.includes('\\')) return 'it holds an escape sequence, so its host cannot be read from the text';
  if (authority.includes('@')) return 'it carries user-info, so the text before "@" is not its host';

  let url;
  try {
    // With a computed port ("host:${port}") the literal part ends at the colon.
    url = new URL(`${location.scheme}://${location.rest}`);
  } catch {
    return 'it does not parse as a URL';
  }
  if (url.username !== '' || url.password !== '') return 'it carries user-info';

  const sameHost = origins.filter((origin) => origin.scheme === location.scheme && origin.hostname === url.hostname);
  if (sameHost.length === 0) return `the host ${url.hostname} is not on the allowlist for ${location.scheme}`;
  const portWritten = /:[0-9]+$/.test(authority);
  if (portWritten && !sameHost.some((origin) => origin.origin === url.origin)) {
    return `the origin ${url.origin} is not on the allowlist`;
  }
  return null;
}
