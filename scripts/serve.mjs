import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const vendor = dirname(require.resolve('@electric-sql/pglite'));
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html',
  '.wasm': 'application/wasm', '.json': 'application/json' };
const { MODEL_URL, MODEL_NAME, MODEL_API_KEY, PORT = '4174' } = process.env;
const allowed = new Set(['impact', 'evidence', 'repair']);
const send = (res, code, body) => res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));

async function routeQuestion(req, res) {
  if (!MODEL_URL || !MODEL_NAME) return send(res, 503, { error: 'Модель не настроена.' });
  if (req.headers['content-type'] !== 'application/json') return send(res, 415, {});
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 3000) return send(res, 413, {});
  }
  const { question } = JSON.parse(body);
  if (typeof question !== 'string' || !question.trim() || question.length > 500) return send(res, 400, {});
  const response = await fetch(`${MODEL_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(MODEL_API_KEY && { Authorization: `Bearer ${MODEL_API_KEY}` }) },
    body: JSON.stringify({
      model: MODEL_NAME, temperature: 0, max_tokens: 32,
      messages: [
        { role: 'system', content: 'Classify the Russian user question about a PostgreSQL migration review. Respond with exactly one word: impact (what changed or broke), evidence (which data rows or SQL led to the result), repair (possible fixes or why a candidate failed). Output nothing else.' },
        { role: 'user', content: question }
      ]
    }),
    signal: AbortSignal.timeout(11500)
  });
  if (!response.ok) return send(res, 502, {});
  const completion = await response.json();
  const action = completion.choices?.[0]?.message?.content?.trim().toLowerCase();
  if (!allowed.has(action)) return send(res, 422, {});
  return send(res, 200, { action, model: MODEL_NAME });
}

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (req.method === 'POST' && path === '/api/plan') return await routeQuestion(req, res);
    if (req.method !== 'GET') return send(res, 405, {});
    if (path === '/api/config') return send(res, 200, { model: MODEL_URL && MODEL_NAME ? MODEL_NAME : null });
    const mount = path.startsWith('/vendor/') ? vendor : root;
    const relative = path === '/' ? 'index.html' : path.startsWith('/vendor/') ? path.slice(8) : path.slice(1);
    if (mount === root && relative !== 'index.html' && !relative.startsWith('src/')) return send(res, 404, {});
    const file = resolve(mount, relative);
    if (!file.startsWith(resolve(mount) + sep) || !statSync(file).isFile()) return send(res, 404, {});
    res.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'"
    });
    createReadStream(file).pipe(res);
  } catch (error) {
    if (!res.headersSent) send(res, error.code === 'ENOENT' ? 404 : 502, { error: 'Запрос не выполнен.' });
    else res.end();
  }
}).listen(Number(PORT), '127.0.0.1', () => console.log(`Schema Impact: http://127.0.0.1:${PORT}`));
