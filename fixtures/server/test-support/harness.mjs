// Shared helpers for the fixture tests: paths, raw HTTP requests, journal
// access, and loading a fixture page into the mini DOM with its script running
// against a live fixture server.

import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { createWindow, parseDocument, runClassicScript } from './mini-dom.mjs';

export const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
export const PAGES_DIR = path.join(REPO_ROOT, 'fixtures', 'pages');
export const RULES_DIR = path.join(REPO_ROOT, 'rules');
export const USERSCRIPTS_DIR = path.join(REPO_ROOT, 'userscripts');
export const SERVER_FILE = path.join(REPO_ROOT, 'fixtures', 'server', 'server.mjs');

export async function readPageSource(file) {
  return readFile(path.join(PAGES_DIR, file), 'utf8');
}

export async function readPage(file) {
  return parseDocument(await readPageSource(file), { url: `http://127.0.0.1:41731/${file}` });
}

// Sends one request with the path exactly as given. Unlike fetch, this does
// not normalise "..", so it can probe path traversal.
export function rawRequest(baseUrl, { method = 'GET', path: requestPath, headers = {}, body, chunked = false }) {
  const { hostname, port } = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, method, path: requestPath, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body !== undefined && chunked) {
      // No Content-Length: the body goes out with chunked transfer encoding.
      req.write(body);
      req.end();
    } else if (body !== undefined) {
      req.setHeader('Content-Length', Buffer.byteLength(body));
      req.end(body);
    } else {
      req.end();
    }
  });
}

export async function readJournal(baseUrl) {
  const response = await fetch(`${baseUrl}/__journal`);
  return (await response.json()).entries;
}

export async function resetJournal(baseUrl) {
  const response = await fetch(`${baseUrl}/__journal/reset`, { method: 'POST' });
  if (!response.ok) throw new Error(`journal reset answered ${response.status}`);
}

// Loads a fixture page from the server into the mini DOM and runs the page's
// scripts. The page's fetch calls go to the real fixture server. Timers run
// only when `advance(ms)` is called; `settle()` waits for the network and for
// queued callbacks. `apiBase` sends the page's own fetch calls to another
// origin, which lets a test point the page at a server that is not there.
export async function openPage(baseUrl, file, { apiBase } = {}) {
  const pageUrl = `${baseUrl}/${file}`;
  const response = await fetch(pageUrl);
  if (!response.ok) throw new Error(`${file} answered ${response.status}`);
  const document = parseDocument(await response.text(), { url: pageUrl });

  const pending = new Set();
  const pageFetch = (input, init) => {
    const request = fetch(new URL(input, apiBase ?? pageUrl), init);
    pending.add(request);
    request.then(() => pending.delete(request), () => pending.delete(request));
    return request;
  };

  const { window, advance } = createWindow(document, { fetch: pageFetch });
  for (const script of document.querySelectorAll('script')) {
    const src = script.getAttribute('src');
    const source = await (await fetch(new URL(src, pageUrl))).text();
    runClassicScript(window, source, src);
  }

  const turn = () => new Promise((resolve) => setImmediate(resolve));
  const settle = async () => {
    for (let quiet = 0; quiet < 3;) {
      if (pending.size > 0) {
        await Promise.allSettled([...pending]);
        quiet = 0;
      } else {
        quiet += 1;
      }
      await turn();
    }
  };

  return { document, window, advance, settle };
}
