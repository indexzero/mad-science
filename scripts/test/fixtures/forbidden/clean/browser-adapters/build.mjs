// Near misses that must pass: a path wildcard after an exact origin, and a
// file glob.
export function hostPermissions(origins) {
  return ['http://127.0.0.1/*', ...origins.map((origin) => `${origin}/*`)];
}

export const ruleFiles = '*.rules.json';
