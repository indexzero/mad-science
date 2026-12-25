import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
export const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'; img-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'";
export const WORKER_CSP = "default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval'; connect-src 'none'; worker-src 'none'; child-src 'none'; object-src 'none'";
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.wasm': 'application/wasm' };

export async function startServer({ port = 8791, testFixtures = false } = {}) {
  let catalog;
  try { catalog = JSON.parse(await readFile(resolve(root, 'generated/catalog.json'), 'utf8')); }
  catch { throw new Error('Build artifacts first with pnpm build'); }
  catalog.artifacts = catalog.artifacts.filter((artifact) => testFixtures || !artifact.testOnly);
  const routes = new Map([
    ['/', 'public/index.html'], ['/app.js', 'public/app.js'], ['/style.css', 'public/style.css'],
    ['/worker.js', 'generated/worker.js'],
    ...['elements', 'loader', 'broker', 'policy'].map((name) => ['/src/' + name + '.js', 'src/' + name + '.js']),
  ]);
  for (const artifact of catalog.artifacts) {
    routes.set(artifact.url, 'generated/' + artifact.id + '.component.wasm');
    for (const file of artifact.files) routes.set(file.url, 'generated/' + artifact.id + '/' + file.name);
  }
  if (testFixtures) routes.set('/tests/csp-worker.js', 'tests/fixtures/csp-worker.js');
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    response.setHeader('Content-Security-Policy',
      ['/worker.js', '/tests/csp-worker.js'].includes(pathname) ? WORKER_CSP : PAGE_CSP);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(405).end('Method not allowed');
      return;
    }
    try {
      let data, type;
      if (pathname === '/catalog.json') {
        data = JSON.stringify(catalog);
        type = types['.json'];
      } else if (pathname === '/host-config.json') {
        data = JSON.stringify({
          policy: { artifacts: catalog.artifacts.map((artifact) => artifact.id) },
          // A deterministic async boundary lets acceptance tests remove a
          // sandbox while its broker is awaiting I/O. Never set by guest markup.
          ioDelayMs: testFixtures ? 40 : 0,
        });
        type = types['.json'];
      } else if (routes.has(pathname)) {
        data = await readFile(resolve(root, routes.get(pathname)));
        type = types[extname(routes.get(pathname))];
      } else {
        response.writeHead(404).end('Not found');
        return;
      }
      response.setHeader('Content-Type', type);
      response.setHeader('Content-Length', Buffer.byteLength(data));
      response.writeHead(200).end(request.method === 'HEAD' ? undefined : data);
    } catch {
      response.writeHead(500).end('Could not read build artifact');
    }
  });
  await new Promise((yes, no) => {
    server.once('error', no);
    server.listen(port, '127.0.0.1', yes);
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await startServer({
    port: Number(process.env.PORT || 8791),
    testFixtures: process.argv.includes('--test-fixtures'),
  });
  console.log('farnsworthbox · http://127.0.0.1:' + server.address().port);
}
