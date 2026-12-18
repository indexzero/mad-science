// Validation of the rule bundle, the origin allowlist, and the user-script
// registry. Every loader here fails closed: unknown keys are rejected at every
// level, and one bad rule invalidates only itself.

import { compilePathPattern, compileRuleScope, compileScriptScope, parseOrigin } from './scope.ts';
import type { CompiledScope } from './scope.ts';

export const ROLES = [
  'button',
  'link',
  'dialog',
  'alert',
  'status',
  'region',
  'group',
  'list',
  'listitem',
] as const;

// Real DOM attributes a patch may set, in the order they are written.
export const ATTRIBUTE_NAMES = [
  'role',
  'aria-label',
  'aria-labelledby',
  'aria-describedby',
  'aria-controls',
  'aria-live',
  'aria-atomic',
  'aria-modal',
  'aria-expanded',
  'aria-selected',
  'aria-pressed',
  'aria-invalid',
  'tabindex',
] as const;

export const NAMING_ATTRIBUTES = ['aria-label', 'aria-labelledby'] as const;
export const STATE_ATTRIBUTES = ['aria-expanded', 'aria-selected', 'aria-pressed', 'aria-invalid'] as const;
export const BINDING_CONDITIONS = ['visible', 'present', 'has-class'] as const;
export const ACTION_CLASSES = [
  'add-selection',
  'remove-selection',
  'toggle-section',
  'switch-tab',
  'enter-stake',
  'dismiss-overlay',
] as const;
export const RUN_AT = ['document_start', 'document_end', 'document_idle'] as const;

export type Role = (typeof ROLES)[number];
export type AttributeName = (typeof ATTRIBUTE_NAMES)[number];
export type ActionClass = (typeof ACTION_CLASSES)[number];
export type RunAt = (typeof RUN_AT)[number];

export type Binding = {
  readonly bind: {
    readonly selector: string;
    readonly when: (typeof BINDING_CONDITIONS)[number];
    readonly class?: string;
  };
};

export type Patch = {
  readonly role?: Role;
  readonly 'aria-label'?: string;
  readonly 'aria-labelledby'?: string;
  readonly 'aria-describedby'?: string;
  readonly 'aria-controls'?: string;
  readonly 'aria-live'?: 'off' | 'polite' | 'assertive';
  readonly 'aria-atomic'?: 'true' | 'false';
  readonly 'aria-modal'?: 'true' | 'false';
  readonly 'aria-expanded'?: Binding;
  readonly 'aria-selected'?: Binding;
  readonly 'aria-pressed'?: Binding;
  readonly 'aria-invalid'?: Binding;
  readonly tabindex?: '0' | '-1';
  readonly keyboardActivation?: boolean;
};

export type Expect = {
  readonly axRole?: string;
  readonly axName?: string;
  readonly dom?: { readonly selector: string; readonly textIncludes: string };
  readonly resources?: readonly { readonly path: string; readonly initiatorType: string }[];
};

export type Rule = {
  readonly id: string;
  readonly scope: CompiledScope;
  readonly selector: string;
  readonly expectedMatches: number;
  readonly patch: Patch;
  readonly expect?: Expect;
  readonly live?: { readonly actionClass?: ActionClass };
  readonly targetHasNativeRole: boolean;
  readonly override: boolean;
  readonly overrideReviewed?: string;
};

export type InvalidEntry = {
  readonly index: number;
  readonly id?: string;
  readonly errors: string[];
};

export type AllowlistResult = {
  readonly ok: boolean;
  readonly origins: string[];
  readonly errors: string[];
};

export type BundleResult = {
  readonly ok: boolean;
  readonly rules: Rule[];
  readonly invalid: InvalidEntry[];
  readonly errors: string[];
};

export type UserScriptScope = {
  readonly origin: string;
  readonly pathname: string;
  readonly frame: 'top' | { readonly origin: string };
};

export type UserScriptEntry = {
  readonly id: string;
  readonly enabled: boolean;
  readonly scope: UserScriptScope;
  readonly file: string;
  readonly runAt: RunAt;
  readonly source: 'registry' | 'site';
};

export type RegistryResult = {
  readonly ok: boolean;
  readonly scripts: UserScriptEntry[];
  readonly invalid: InvalidEntry[];
  readonly errors: string[];
  // Every file name and id any registry entry mentions, valid or not.
  readonly files: string[];
  readonly ids: string[];
};

export type SiteScriptResult =
  | { readonly ok: true; readonly entry: UserScriptEntry }
  | { readonly ok: false; readonly error: string };

export type UserScriptsResult = {
  readonly ok: boolean;
  readonly scripts: UserScriptEntry[];
  readonly errors: string[];
};

export const RULE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const SCRIPT_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const SCRIPT_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.m?js$/;
const AX_ROLE = /^AX[A-Za-z]{1,62}$/;
const INITIATOR_TYPE = /^[a-z][a-z-]{0,31}$/;
const CLASS_TOKEN = /^\S+$/;
const ID_REFERENCES = /^\S+(?: \S+)*$/;
const MAX_TEXT = 512;

const BUNDLE_KEYS = ['version', 'rules'];
const ALLOWLIST_KEYS = ['version', 'origins'];
const RULE_KEYS = [
  'id',
  'scope',
  'selector',
  'expectedMatches',
  'patch',
  'expect',
  'live',
  'targetHasNativeRole',
  'override',
  'overrideReviewed',
];
const PATCH_KEYS: readonly string[] = [...ATTRIBUTE_NAMES, 'keyboardActivation'];
const EXPECT_KEYS = ['axRole', 'axName', 'dom', 'resources'];
const REGISTRY_KEYS = ['version', 'scripts'];
const SCRIPT_KEYS = ['id', 'enabled', 'scope', 'file', 'runAt'];

// The macOS accessibility role each patch role must surface as, limited to the
// mappings that are the same in both engines. Roles absent from this table
// surface as a group whose subrole differs, so they are only checked against
// the widget roles they can never be.
const BUTTON_LIKE = ['AXButton', 'AXCheckBox', 'AXPopUpButton', 'AXMenuButton', 'AXDisclosureTriangle'];
const WIDGET_ONLY = ['AXButton', 'AXLink', 'AXCheckBox', 'AXTextField'];

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function rejectUnknownKeys(
  input: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
  errors: string[],
): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) errors.push(`${where} has unknown key "${key}"`);
  }
}

function isText(input: unknown): input is string {
  return typeof input === 'string' && input.trim() !== '' && input.length <= MAX_TEXT;
}

function collapse(text: string): string {
  return text.trim().split(/\s+/).join(' ');
}

export function validateAllowlist(input: unknown): AllowlistResult {
  const errors: string[] = [];
  const origins: string[] = [];
  if (!isRecord(input)) return { ok: false, origins, errors: ['allowlist must be an object'] };
  rejectUnknownKeys(input, ALLOWLIST_KEYS, 'allowlist', errors);
  if (input.version !== 1) errors.push('allowlist.version must be 1');
  if (!Array.isArray(input.origins)) {
    errors.push('allowlist.origins must be an array');
  } else {
    input.origins.forEach((entry: unknown, index: number) => {
      const parsed = parseOrigin(entry);
      if (!parsed.ok) errors.push(`allowlist.origins[${index}]: ${parsed.error}`);
      else if (origins.includes(parsed.origin.origin)) errors.push(`allowlist.origins[${index}] is a duplicate`);
      else origins.push(parsed.origin.origin);
    });
  }
  return errors.length > 0 ? { ok: false, origins: [], errors } : { ok: true, origins, errors };
}

function validateBinding(name: string, input: unknown, errors: string[]): Binding | null {
  const where = `patch.${name}`;
  if (!isRecord(input)) {
    errors.push(`${where} must be a binding { "bind": { ... } }, never a literal`);
    return null;
  }
  const before = errors.length;
  rejectUnknownKeys(input, ['bind'], where, errors);
  const bind = input.bind;
  if (!isRecord(bind)) {
    errors.push(`${where}.bind must be an object`);
    return null;
  }
  rejectUnknownKeys(bind, ['selector', 'when', 'class'], `${where}.bind`, errors);
  if (!isText(bind.selector)) errors.push(`${where}.bind.selector must be a non-empty string`);
  const when = BINDING_CONDITIONS.find((condition) => condition === bind.when);
  if (when === undefined) errors.push(`${where}.bind.when must be "visible", "present", or "has-class"`);
  if (when === 'has-class') {
    if (typeof bind.class !== 'string' || !CLASS_TOKEN.test(bind.class)) {
      errors.push(`${where}.bind.class must be one class name when "when" is "has-class"`);
    }
  } else if (bind.class !== undefined) {
    errors.push(`${where}.bind.class is only allowed when "when" is "has-class"`);
  }
  if (errors.length > before || when === undefined) return null;
  const selector = bind.selector as string;
  return when === 'has-class'
    ? { bind: { selector, when, class: bind.class as string } }
    : { bind: { selector, when } };
}

function validatePatch(input: unknown, errors: string[]): Patch | null {
  if (!isRecord(input)) {
    errors.push('patch must be an object');
    return null;
  }
  const before = errors.length;
  for (const key of Object.keys(input)) {
    if (!PATCH_KEYS.includes(key)) errors.push(`patch sets a disallowed attribute "${key}"`);
  }
  const patch: Record<string, unknown> = {};

  if (input.role !== undefined) {
    const role = ROLES.find((candidate) => candidate === input.role);
    if (role === undefined) errors.push('patch.role is not an allowed role');
    else patch.role = role;
  }
  if (input['aria-label'] !== undefined) {
    if (!isText(input['aria-label'])) errors.push('patch.aria-label must be a non-empty string');
    else patch['aria-label'] = input['aria-label'];
  }
  for (const name of ['aria-labelledby', 'aria-describedby', 'aria-controls'] as const) {
    const refs = input[name];
    if (refs === undefined) continue;
    if (typeof refs !== 'string' || refs.length > MAX_TEXT || !ID_REFERENCES.test(refs)) {
      errors.push(`patch.${name} must be one or more element ids separated by single spaces`);
    } else {
      patch[name] = refs;
    }
  }
  if (input['aria-live'] !== undefined) {
    const live = input['aria-live'];
    if (live !== 'off' && live !== 'polite' && live !== 'assertive') {
      errors.push('patch.aria-live must be "off", "polite", or "assertive"');
    } else {
      patch['aria-live'] = live;
    }
  }
  for (const name of ['aria-atomic', 'aria-modal'] as const) {
    const flag = input[name];
    if (flag === undefined) continue;
    if (flag !== 'true' && flag !== 'false') errors.push(`patch.${name} must be "true" or "false"`);
    else patch[name] = flag;
  }
  for (const name of STATE_ATTRIBUTES) {
    if (input[name] === undefined) continue;
    const binding = validateBinding(name, input[name], errors);
    if (binding !== null) patch[name] = binding;
  }
  if (input.tabindex !== undefined) {
    if (input.tabindex !== '0' && input.tabindex !== '-1') errors.push('patch.tabindex must be "0" or "-1"');
    else patch.tabindex = input.tabindex;
  }
  if (input.keyboardActivation !== undefined) {
    if (typeof input.keyboardActivation !== 'boolean') {
      errors.push('patch.keyboardActivation must be a boolean');
    } else {
      if (input.keyboardActivation && input.role !== 'button') {
        errors.push('patch.keyboardActivation requires patch.role "button"');
      }
      patch.keyboardActivation = input.keyboardActivation;
    }
  }
  if (!ATTRIBUTE_NAMES.some((name) => input[name] !== undefined)) {
    errors.push('patch must set at least one attribute');
  }
  return errors.length > before ? null : (patch as Patch);
}

function validateExpect(input: unknown, errors: string[]): Expect | null {
  if (!isRecord(input)) {
    errors.push('expect must be an object');
    return null;
  }
  const before = errors.length;
  rejectUnknownKeys(input, EXPECT_KEYS, 'expect', errors);
  const expect: Record<string, unknown> = {};

  if (input.axRole !== undefined) {
    if (typeof input.axRole !== 'string' || !AX_ROLE.test(input.axRole)) {
      errors.push('expect.axRole must be an accessibility role name such as "AXButton"');
    } else {
      expect.axRole = input.axRole;
    }
  }
  if (input.axName !== undefined) {
    if (!isText(input.axName)) errors.push('expect.axName must be a non-empty string');
    else expect.axName = input.axName;
  }
  if (input.dom !== undefined) {
    const dom = input.dom;
    if (!isRecord(dom)) {
      errors.push('expect.dom must be an object');
    } else {
      rejectUnknownKeys(dom, ['selector', 'textIncludes'], 'expect.dom', errors);
      if (!isText(dom.selector)) errors.push('expect.dom.selector must be a non-empty string');
      if (!isText(dom.textIncludes)) errors.push('expect.dom.textIncludes must be a non-empty string');
      if (isText(dom.selector) && isText(dom.textIncludes)) {
        expect.dom = { selector: dom.selector, textIncludes: dom.textIncludes };
      }
    }
  }
  if (input.resources !== undefined) {
    if (!Array.isArray(input.resources)) {
      errors.push('expect.resources must be an array');
    } else {
      const resources: { path: string; initiatorType: string }[] = [];
      input.resources.forEach((entry: unknown, index: number) => {
        const where = `expect.resources[${index}]`;
        if (!isRecord(entry)) {
          errors.push(`${where} must be an object`);
          return;
        }
        rejectUnknownKeys(entry, ['path', 'initiatorType'], where, errors);
        const path = entry.path;
        let pathOk = typeof path === 'string' && path.startsWith('/');
        if (pathOk) {
          try {
            const parsed = new URL(`http://127.0.0.1${path as string}`);
            pathOk = parsed.pathname === path && parsed.search === '' && parsed.hash === '';
          } catch {
            pathOk = false;
          }
        }
        if (!pathOk) errors.push(`${where}.path must be an exact pathname with no query or fragment`);
        const initiatorType = entry.initiatorType;
        const typeOk = typeof initiatorType === 'string' && INITIATOR_TYPE.test(initiatorType);
        if (!typeOk) errors.push(`${where}.initiatorType must be a resource initiator type`);
        if (pathOk && typeOk) {
          if (resources.some((seen) => seen.path === path)) {
            errors.push(`expect is contradictory: ${where} repeats a path`);
          } else {
            resources.push({ path: path as string, initiatorType: initiatorType as string });
          }
        }
      });
      expect.resources = resources;
    }
  }
  return errors.length > before ? null : (expect as Expect);
}

// An expectation the patch itself rules out.
function findContradictions(patch: Patch, expect: Expect, errors: string[]): void {
  const role = patch.role;
  const axRole = expect.axRole;
  if (role !== undefined && axRole !== undefined) {
    let consistent = true;
    if (role === 'button') {
      consistent = patch['aria-pressed'] !== undefined ? BUTTON_LIKE.includes(axRole) : axRole !== 'AXCheckBox' && BUTTON_LIKE.includes(axRole);
    } else if (role === 'link') {
      consistent = axRole === 'AXLink';
    } else if (role === 'list') {
      consistent = axRole === 'AXList';
    } else {
      consistent = !WIDGET_ONLY.includes(axRole);
    }
    if (!consistent) errors.push(`expect is contradictory: patch.role "${role}" cannot surface as ${axRole}`);
  }
  const label = patch['aria-label'];
  if (
    label !== undefined &&
    patch['aria-labelledby'] === undefined &&
    expect.axName !== undefined &&
    collapse(label) !== collapse(expect.axName)
  ) {
    errors.push('expect is contradictory: expect.axName differs from patch.aria-label');
  }
}

function validateRule(input: unknown, allowlist: readonly string[]): { rule: Rule | null; id?: string; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(input)) return { rule: null, errors: ['rule must be an object'] };
  rejectUnknownKeys(input, RULE_KEYS, 'rule', errors);

  let id: string | undefined;
  if (typeof input.id !== 'string' || input.id === '') errors.push('rule.id must be a non-empty string');
  else if (!RULE_ID.test(input.id)) errors.push('rule.id may use only letters, digits, ".", "_", ":", and "-"');
  else id = input.id;

  const scope = compileRuleScope(input.scope, allowlist);
  if (!scope.ok) errors.push(...scope.errors);

  if (!isText(input.selector)) errors.push('rule.selector must be a non-empty string');

  const expected = input.expectedMatches;
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
    errors.push('rule.expectedMatches must be a positive integer');
  }

  const patch = validatePatch(input.patch, errors);

  if (input.targetHasNativeRole !== undefined && typeof input.targetHasNativeRole !== 'boolean') {
    errors.push('rule.targetHasNativeRole must be a boolean');
  }
  const names =
    patch !== null && (patch['aria-label'] !== undefined || patch['aria-labelledby'] !== undefined);
  if (patch !== null && names && patch.role === undefined && input.targetHasNativeRole !== true) {
    errors.push(
      'a naming attribute needs a role: set patch.role or declare "targetHasNativeRole": true',
    );
  }

  let expect: Expect | null = null;
  if (input.expect !== undefined) {
    expect = validateExpect(input.expect, errors);
    if (expect !== null && patch !== null) findContradictions(patch, expect, errors);
  }

  let live: { actionClass?: ActionClass } | null = null;
  if (input.live !== undefined) {
    if (!isRecord(input.live)) {
      errors.push('rule.live must be an object');
    } else {
      rejectUnknownKeys(input.live, ['actionClass'], 'rule.live', errors);
      const requested = input.live.actionClass;
      const actionClass = ACTION_CLASSES.find((candidate) => candidate === requested);
      if (requested !== undefined && actionClass === undefined) {
        errors.push('rule.live.actionClass is not an allowed action class');
      } else {
        live = actionClass === undefined ? {} : { actionClass };
      }
    }
  }

  const reviewed = input.overrideReviewed;
  if (reviewed !== undefined && !isText(reviewed)) {
    errors.push('rule.overrideReviewed must be a non-empty note');
  }
  if (input.override !== undefined) {
    if (typeof input.override !== 'boolean') errors.push('rule.override must be a boolean');
    if (!isText(reviewed)) errors.push('rule.override requires "overrideReviewed": "<non-empty note>"');
  }

  if (errors.length > 0 || id === undefined || !scope.ok || patch === null) {
    return { rule: null, id, errors };
  }
  const rule: Rule = {
    id,
    scope: scope.scope,
    selector: input.selector as string,
    expectedMatches: expected as number,
    patch,
    ...(expect !== null ? { expect } : {}),
    ...(live !== null ? { live } : {}),
    targetHasNativeRole: input.targetHasNativeRole === true,
    override: input.override === true,
    ...(isText(reviewed) ? { overrideReviewed: reviewed } : {}),
  };
  return { rule, id, errors };
}

// Validates { version: 1, rules: [...] } against a validated allowlist (the
// canonical origin strings from validateAllowlist).
export function validateBundle(input: unknown, allowlist: readonly string[]): BundleResult {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, rules: [], invalid: [], errors: ['bundle must be an object'] };
  rejectUnknownKeys(input, BUNDLE_KEYS, 'bundle', errors);
  if (input.version !== 1) errors.push('bundle.version must be 1');
  if (!Array.isArray(input.rules)) errors.push('bundle.rules must be an array');
  if (errors.length > 0) return { ok: false, rules: [], invalid: [], errors };

  const results = (input.rules as unknown[]).map((entry) => validateRule(entry, allowlist));
  const seen = new Map<string, number>();
  for (const result of results) {
    if (result.id !== undefined) seen.set(result.id, (seen.get(result.id) ?? 0) + 1);
  }
  const rules: Rule[] = [];
  const invalid: InvalidEntry[] = [];
  results.forEach((result, index) => {
    const duplicate = result.id !== undefined && (seen.get(result.id) ?? 0) > 1;
    const entryErrors = duplicate ? [...result.errors, 'rule.id is a duplicate'] : result.errors;
    if (result.rule !== null && !duplicate) rules.push(result.rule);
    else invalid.push({ index, ...(result.id !== undefined ? { id: result.id } : {}), errors: entryErrors });
  });
  return { ok: true, rules, invalid, errors };
}

function validateScript(
  input: unknown,
  allowlist: readonly string[],
  fileExists: (file: string) => boolean,
): { entry: UserScriptEntry | null; id?: string; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(input)) return { entry: null, errors: ['script entry must be an object'] };
  rejectUnknownKeys(input, SCRIPT_KEYS, 'script', errors);

  let id: string | undefined;
  if (typeof input.id !== 'string' || input.id === '') errors.push('script.id must be a non-empty string');
  else if (!SCRIPT_ID.test(input.id)) errors.push('script.id may use only lowercase letters, digits, ".", "_", and "-"');
  else id = input.id;

  if (typeof input.enabled !== 'boolean') errors.push('script.enabled must be a boolean');

  const rawScope = input.scope;
  if (isRecord(rawScope) && typeof rawScope.origin === 'string' && rawScope.origin.includes('*')) {
    errors.push('script.scope.origin must not use a wildcard host');
  }
  const scope = compileScriptScope(rawScope, allowlist);
  if (!scope.ok) errors.push(...scope.errors.map((error) => `script.${error}`));

  if (typeof input.file !== 'string' || !SCRIPT_FILE.test(input.file)) {
    errors.push('script.file must be a plain .js file name in the user-scripts directory');
  } else if (!fileExists(input.file)) {
    errors.push(`script.file "${input.file}" does not exist`);
  }

  const runAt = RUN_AT.find((candidate) => candidate === input.runAt);
  if (runAt === undefined) {
    errors.push('script.runAt must be "document_start", "document_end", or "document_idle"');
  }

  if (errors.length > 0 || id === undefined || !scope.ok || runAt === undefined) {
    return { entry: null, id, errors };
  }
  const frame = scope.scope.frame;
  return {
    id,
    errors,
    entry: {
      id,
      enabled: input.enabled as boolean,
      scope: {
        origin: scope.scope.origin,
        pathname: (scope.scope.pattern as { source: string }).source,
        frame: frame === 'top' ? 'top' : { origin: frame.origin },
      },
      file: input.file as string,
      runAt,
      source: 'registry',
    },
  };
}

// Validates { version: 1, scripts: [...] }. `fileExists` answers whether a
// named script file is present, so this module needs no file-system access.
export function validateRegistry(
  input: unknown,
  allowlist: readonly string[],
  fileExists: (file: string) => boolean,
): RegistryResult {
  const errors: string[] = [];
  const empty = { scripts: [], invalid: [], files: [], ids: [] };
  if (!isRecord(input)) return { ok: false, ...empty, errors: ['registry must be an object'] };
  rejectUnknownKeys(input, REGISTRY_KEYS, 'registry', errors);
  if (input.version !== 1) errors.push('registry.version must be 1');
  if (!Array.isArray(input.scripts)) errors.push('registry.scripts must be an array');
  if (errors.length > 0) return { ok: false, ...empty, errors };

  const entries = input.scripts as unknown[];
  const files: string[] = [];
  const ids: string[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    if (typeof entry.file === 'string') files.push(entry.file);
    if (typeof entry.id === 'string') ids.push(entry.id);
  }
  const results = entries.map((entry) => validateScript(entry, allowlist, fileExists));
  const scripts: UserScriptEntry[] = [];
  const invalid: InvalidEntry[] = [];
  results.forEach((result, index) => {
    const duplicate = result.id !== undefined && ids.filter((id) => id === result.id).length > 1;
    const entryErrors = duplicate ? [...result.errors, 'script.id is a duplicate'] : result.errors;
    if (result.entry !== null && !duplicate) scripts.push(result.entry);
    else invalid.push({ index, ...(result.id !== undefined ? { id: result.id } : {}), errors: entryErrors });
  });
  return { ok: invalid.length === 0, scripts, invalid, errors, files, ids };
}

// Derives a "site script" entry from a file name of the form
// <host>[%3a<port>][%2f<path>].js. The scheme is http only for 127.0.0.1 and
// localhost; every other host is https. With no path the script covers every
// path on exactly that host.
export function deriveSiteScript(file: string, allowlist: readonly string[]): SiteScriptResult {
  const fail = (why: string): SiteScriptResult => ({ ok: false, error: `site script "${file}": ${why}` });
  if (!file.endsWith('.js')) return fail('the file name must end with ".js"');
  if (!/^[\x21-\x7e]+$/.test(file)) return fail('the file name must be printable ASCII with no spaces');
  const name = file.slice(0, -3);
  const cut = name.search(/%2f/i);
  let hostText: string;
  let pathText: string | null;
  try {
    hostText = decodeURIComponent(cut === -1 ? name : name.slice(0, cut));
    pathText = cut === -1 ? null : decodeURIComponent(name.slice(cut));
  } catch {
    return fail('the file name is not valid percent-encoding');
  }

  if (/^[a-z][a-z0-9+.-]*:$/i.test(hostText) && pathText !== null && pathText.startsWith('//')) {
    return fail('the file name must not include a scheme; name the host only');
  }
  if (hostText.includes('@')) return fail('the host must not carry user-info');
  if (hostText.includes('*')) return fail('the host must not contain "*"; one file names one exact host');
  const colon = hostText.indexOf(':');
  const hostPart = colon === -1 ? hostText : hostText.slice(0, colon);
  if (hostPart === '') return fail('the host must not be empty');
  if (!/^[A-Za-z0-9.-]+$/.test(hostPart)) {
    return fail('the host must be plain ASCII letters, digits, dots, and hyphens');
  }
  let portText = '';
  if (colon !== -1) {
    const afterHost = hostText.slice(colon + 1);
    portText = (/^[0-9]*/.exec(afterHost) as RegExpExecArray)[0];
    if (afterHost.length > portText.length) {
      return fail('the pathname must start with "/" (written %2f) right after the host and port');
    }
  }
  const host = hostPart.toLowerCase();
  const scheme = host === '127.0.0.1' || host === 'localhost' ? 'http' : 'https';
  const parsed = parseOrigin(`${scheme}://${host}${colon === -1 ? '' : `:${portText}`}`);
  if (!parsed.ok) return fail(parsed.error);
  const origin = parsed.origin.origin;

  let pathname = '/*';
  if (pathText !== null) {
    if (!pathText.startsWith('/')) return fail('the pathname must start with "/"');
    if (/[\x00-\x1f\x7f]/.test(pathText)) return fail('the pathname must not contain control characters');
    if (/[?#\\]/.test(pathText)) return fail('the pathname must not contain "?", "#", or a backslash');
    if (pathText.includes(':')) {
      return fail('the pathname must not contain ":"; a trailing "*" is the only pattern character allowed');
    }
    for (const segment of pathText.split('/')) {
      if (/^(?:\.|%2e){2}$/i.test(segment)) return fail('the pathname must not contain a ".." segment');
      if (/^(?:\.|%2e)$/i.test(segment)) return fail('the pathname must not contain a "." segment');
    }
    let canonical: string;
    try {
      canonical = new URL(`${origin}${pathText}`).pathname;
    } catch {
      return fail('the pathname is not valid');
    }
    const compiled = compilePathPattern(canonical);
    if (!compiled.ok) return fail(compiled.error);
    pathname = canonical;
  }

  const id = `site-${name.toLowerCase().replace(/[^a-z0-9._-]/g, '-')}`;
  if (!SCRIPT_ID.test(id)) return fail('the file name is too long to derive an id from');
  if (!allowlist.includes(origin)) {
    return fail(
      `origin ${origin} is not on the allowlist; to enable this script add "${origin}" to rules/allowlist.json`,
    );
  }
  return {
    ok: true,
    entry: {
      id,
      enabled: true,
      scope: { origin, pathname, frame: 'top' },
      file,
      runAt: 'document_idle',
      source: 'site',
    },
  };
}

// Resolves every user script in one directory: the registry entries (when a
// registry exists) plus one site script for each top-level *.js file that no
// registry entry names. `files` is the directory listing.
export function collectUserScripts(input: {
  readonly registry: unknown;
  readonly files: readonly string[];
  readonly allowlist: readonly string[];
}): UserScriptsResult {
  const errors: string[] = [];
  const scripts: UserScriptEntry[] = [];
  let named: readonly string[] = [];
  const owners = new Map<string, string>();

  if (input.registry !== null && input.registry !== undefined) {
    const registry = validateRegistry(input.registry, input.allowlist, (file) => input.files.includes(file));
    // A registry that cannot be read cannot say which files it names, so no
    // file is guessed to be a site script.
    if (registry.errors.length > 0) return { ok: false, scripts: [], errors: registry.errors };
    for (const entry of registry.invalid) {
      const label = entry.id !== undefined ? `"${entry.id}"` : `#${entry.index}`;
      for (const error of entry.errors) errors.push(`registry script ${label}: ${error}`);
    }
    scripts.push(...registry.scripts);
    named = registry.files;
    for (const id of registry.ids) owners.set(id, 'a registry entry');
  }

  const candidates = input.files
    .filter((file) => file.endsWith('.js') && !file.startsWith('.') && !named.includes(file))
    .sort();
  for (const file of candidates) {
    const derived = deriveSiteScript(file, input.allowlist);
    if (!derived.ok) {
      errors.push(derived.error);
      continue;
    }
    const owner = owners.get(derived.entry.id);
    if (owner !== undefined) {
      errors.push(`site script "${file}": its id "${derived.entry.id}" collides with ${owner}`);
      continue;
    }
    owners.set(derived.entry.id, `site script "${file}"`);
    scripts.push(derived.entry);
  }
  return { ok: errors.length === 0, scripts, errors };
}
