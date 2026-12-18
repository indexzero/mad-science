// Canonical JSON for hashing rule data.
//
// The canonical form is: object keys sorted recursively, no insignificant
// whitespace, and strings and numbers written as JSON.stringify writes them.
// Keys sort by UTF-16 code unit, which is the default Array.prototype.sort
// order and is byte order for the ASCII keys this project uses. Arrays keep
// their order. The text is encoded as UTF-8 when it is hashed.
//
// Two values that are equal as JSON data always give the same text, whatever
// key order or spacing their source files used.

export function canonicalJson(value) {
  return serialize(value, '$');
}

function serialize(value, where) {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new TypeError(`canonicalJson: ${where} is not a finite number`);
      }
      return JSON.stringify(value);
    case 'string':
      return JSON.stringify(value);
    case 'object':
      break;
    default:
      throw new TypeError(`canonicalJson: ${where} is a ${typeof value}, which JSON cannot hold`);
  }
  if (Array.isArray(value)) {
    const items = [];
    for (let index = 0; index < value.length; index += 1) {
      items.push(serialize(value[index], `${where}[${index}]`));
    }
    return `[${items.join(',')}]`;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`canonicalJson: ${where} is not a plain object`);
  }
  const members = [];
  for (const key of Object.keys(value).sort()) {
    members.push(`${JSON.stringify(key)}:${serialize(value[key], `${where}.${key}`)}`);
  }
  return `{${members.join(',')}}`;
}
