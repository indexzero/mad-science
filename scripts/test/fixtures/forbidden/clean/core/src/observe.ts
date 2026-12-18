// Near misses that must pass: calls, reads, and look-alike names.
export async function observe(scope: Window): Promise<string> {
  const response = await fetch('/api/slip/add', { method: 'POST' });
  const initiatorType = response.ok ? 'fetch' : 'xmlhttprequest';
  const isCallable = typeof scope.fetch === 'function';
  const agent = String(scope.navigator.userAgent);
  const lookup = new Proxy({}, {});
  const evaluated = evaluate(initiatorType);
  const functionName = isCallable ? 'Function' : 'none';
  if (initiatorType === 'fetch' && agent !== '' && lookup) return `${evaluated}:${functionName}`;
  return 'none';
}

function evaluate(kind: string): string {
  return kind;
}
