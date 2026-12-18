export function compile(source: string): () => unknown {
  return new Function(source) as () => unknown;
}
