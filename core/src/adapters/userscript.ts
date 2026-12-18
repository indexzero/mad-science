// Entry point compiled into every user-script bundle. A user script has no
// bootstrap object, so the host is found by what this world provides: the
// WKWebView message handler if it is registered, otherwise the extension
// runtime. With neither, the script does not run, because its run could not
// be reported.

import { startUserScript } from '../userscripts.ts';
import type { UserScriptDefinition, UserScriptGate, UserScriptRun } from '../userscripts.ts';
import { webextensionReporter } from './webextension.ts';
import { wkwebviewReporter } from './wkwebview.ts';

export function launchUserScript(
  definition: UserScriptDefinition,
  run: UserScriptRun,
  scope: any = globalThis,
): UserScriptGate | null {
  try {
    const declared = { ids: [definition.id], hashes: [definition.hash] };
    const report =
      wkwebviewReporter(scope, declared) ?? webextensionReporter(scope, definition.allowlist, declared);
    if (report === null) return null;
    return startUserScript(definition, run, { window: scope, report });
  } catch {
    return null;
  }
}
