chrome.webRequest.onBeforeRequest.addListener(
  () => ({ cancel: false }),
  { urls: ['http://127.0.0.1/*'] });
