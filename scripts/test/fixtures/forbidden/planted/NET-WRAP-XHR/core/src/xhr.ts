const open = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function patched(this: XMLHttpRequest, ...rest: unknown[]) {
  return Reflect.apply(open, this, rest);
};
