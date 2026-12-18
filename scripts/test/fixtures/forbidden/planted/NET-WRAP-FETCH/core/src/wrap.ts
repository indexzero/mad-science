const original = window.fetch;
window.fetch = function wrapped(input: RequestInfo, init?: RequestInit) {
  return original.call(window, input, init);
};
