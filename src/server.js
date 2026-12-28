import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import animals from './animals.js';
import { openDatabase } from './db.js';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3000);
const configuredPath = process.env.BASE_PATH || '/';
if (!/^\/(?:[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/?)?$/.test(configuredPath)) {
  throw new Error('BASE_PATH must be / or slash-separated URL segments such as /wildstay/.');
}
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
const prefix = configuredPath.replace(/\/$/, '');
const publicDir = new URL('../public/', import.meta.url);
const types = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', webp: 'image/webp', woff2: 'font/woff2', svg: 'image/svg+xml' };
const limits = { ownerName: 100, email: 254, petName: 100, species: 100, arrival: 10, departure: 10, careNotes: 1000 };
const columns = ['owner_name', 'email', 'pet_name', 'species', 'arrival', 'departure', 'care_notes'];
let db;
let nextDatabaseAttempt = 0;
let stopping = false;

function database() {
  if (!db && Date.now() >= nextDatabaseAttempt) {
    nextDatabaseAttempt = Date.now() + 2000;
    try {
      db = openDatabase();
    } catch (error) {
      console.error(JSON.stringify({ event: 'database_open_failed', code: error.code || 'UNKNOWN' }));
    }
  }
  if (!db) throw new HttpError(503, 'Storage is temporarily unavailable. Please try again.');
  return db;
}

class HttpError extends Error {
  constructor(status, message, fields) {
    super(message);
    this.status = status;
    this.fields = fields;
  }
}

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Send the request as application/json.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 8192) {
      request.resume();
      throw new HttpError(413, 'The request is too large.');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'The request body must be valid JSON.');
  }
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Send a JSON object with the boarding details.');
  const clean = {};
  const fields = {};
  for (const [name, limit] of Object.entries(limits)) {
    const value = body[name];
    if (name === 'careNotes' && value === undefined) {
      clean[name] = '';
      continue;
    }
    if (typeof value !== 'string' || (name !== 'careNotes' && !value.trim())) {
      fields[name] = name === 'careNotes' ? 'Enter the care notes as text.' : 'Complete this field.';
      continue;
    }
    clean[name] = value.trim();
    if (clean[name].length > limit) fields[name] = `Use ${limit} characters or fewer.`;
  }
  if (clean.email && !fields.email && !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(clean.email)) {
    fields.email = 'Enter a valid email address.';
  }
  for (const name of ['arrival', 'departure']) {
    if (!fields[name] && !validDate(clean[name])) fields[name] = 'Enter a valid calendar date.';
  }
  if (!fields.arrival && !fields.departure && clean.departure <= clean.arrival) {
    fields.departure = 'Departure must be after arrival.';
  }
  if (Object.keys(fields).length) throw new HttpError(422, 'Check the highlighted fields.', fields);
  return Object.keys(limits).map(name => clean[name]);
}

function saveRequest(key, values) {
  const connection = database();
  const result = connection.prepare(`
    INSERT INTO boarding_requests (reference, submission_key, ${columns.join(', ')})
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(submission_key) DO NOTHING
  `).run(`WS-${randomUUID().toUpperCase()}`, key, ...values);
  const row = connection.prepare('SELECT * FROM boarding_requests WHERE submission_key = ?').get(key);
  if (!values.every((value, index) => row[columns[index]] === value)) {
    throw new HttpError(409, 'This submission was already used for different details. Start a new request.');
  }
  return { created: result.changes === 1, reference: row.reference, status: row.status };
}

const fixedRoutes = new Set(['/', '/health', '/ready', '/api/animals', '/api/boarding-requests']);
function routeLabel(path) {
  if (fixedRoutes.has(path)) return path;
  if (path.startsWith('/api/animals/')) return '/api/animals/:id';
  if (path.startsWith('/assets/') || path === '/styles.css' || path === '/app.js') return 'static';
  return 'other';
}

const server = createServer({ requestTimeout: 15000, headersTimeout: 10000, connectionsCheckingInterval: 1000 }, async (request, response) => {
  const started = Date.now();
  const pathname = (request.url || '').split('?')[0];
  const path = pathname.startsWith(prefix + '/') ? pathname.slice(prefix.length) : '';
  const method = request.method;
  response.on('finish', () => console.log(JSON.stringify({
    method: ['GET', 'HEAD', 'POST'].includes(method) ? method : 'OTHER',
    route: routeLabel(path), status: response.statusCode, ms: Date.now() - started
  })));
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");

  try {
    if (prefix && pathname === prefix && (method === 'GET' || method === 'HEAD')) {
      response.writeHead(308, { Location: prefix + '/' });
      return response.end();
    }
    if (path === '/api/boarding-requests') {
      if (method !== 'POST') {
        response.setHeader('Allow', 'POST');
        throw new HttpError(405, 'Use POST to submit a boarding request.');
      }
      const key = request.headers['idempotency-key'];
      if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(key)) {
        throw new HttpError(400, 'Send a unique Idempotency-Key of 16 to 80 letters, numbers, hyphens or underscores.');
      }
      const result = saveRequest(key, validate(await readJson(request)));
      return json(response, result.created ? 201 : 200, { reference: result.reference, status: result.status });
    }
    if (method !== 'GET' && method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      throw new HttpError(405, 'Use GET or HEAD for this resource.');
    }
    if (path === '/health') return json(response, 200, { status: 'ok' });
    if (path === '/ready') {
      try {
        if (stopping) throw new Error('Stopping');
        database().prepare('SELECT reference FROM boarding_requests LIMIT 1').get();
        return json(response, 200, { status: 'ready' });
      } catch {
        return json(response, 503, { status: 'not ready', message: 'Storage is unavailable or the application is shutting down.' });
      }
    }
    if (path === '/api/animals') return json(response, 200, { animals });
    if (path.startsWith('/api/animals/')) {
      const animal = animals.find(profile => profile.id === path.slice('/api/animals/'.length));
      if (!animal) throw new HttpError(404, 'Animal profile not found.');
      return json(response, 200, animal);
    }
    if (path === '/' || ['/styles.css', '/app.js'].includes(path) || /^\/assets\/[a-z0-9-]+\.(webp|woff2|svg)$/.test(path)) {
      const name = path === '/' ? 'index.html' : path.slice(1);
      const content = await readFile(new URL(name, publicDir)).catch(error => {
        if (error.code === 'ENOENT') throw new HttpError(404, 'Asset not found.');
        throw error;
      });
      response.writeHead(200, {
        'Content-Type': types[name.split('.').pop()],
        'Content-Length': content.length,
        'Cache-Control': name === 'index.html' ? 'no-cache' : 'public, max-age=3600'
      });
      return response.end(method === 'HEAD' ? undefined : content);
    }
    throw new HttpError(404, 'Page not found.');
  } catch (error) {
    request.resume();
    if (error instanceof HttpError) return json(response, error.status, { message: error.message, fields: error.fields });
    const storageError = error.code?.startsWith('ERR_SQLITE');
    console.error(JSON.stringify({ event: 'request_failed', code: error.code || 'UNKNOWN' }));
    return json(response, storageError ? 503 : 500, { message: storageError ? 'Storage is temporarily unavailable. Please try again.' : 'Something went wrong. Please try again.' });
  }
});

server.listen(port, host, () => console.log(JSON.stringify({ event: 'listening', host, port, basePath: prefix + '/' })));
function shutdown() {
  if (stopping) return;
  stopping = true;
  const deadline = setTimeout(() => server.closeAllConnections(), 8000);
  deadline.unref();
  server.close(error => {
    clearTimeout(deadline);
    db?.close();
    if (error) process.exitCode = 1;
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
