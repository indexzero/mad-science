export function inject(document: Document, source: string): void {
  const element = document.createElement('script');
  element.textContent = source;
  document.documentElement.append(element);
}
