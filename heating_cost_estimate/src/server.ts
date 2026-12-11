/**
 * The ingress web server (R31): the JSON API of src/shared/api.ts and the static web page.
 * Only the HA ingress proxy may connect; HA checks the login before it forwards a request.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import {
  API,
  type BacktestView,
  type BillEstimate,
  type EntitiesResponse,
  type ErrorResponse,
  type EstimateView,
  type StateResponse,
  type UnitSystem,
} from './shared/api.js';
import { latestBill } from './core/bills.js';
import { currentCycle } from './core/cycle.js';
import type { IsoDate, LogFn } from './core/types.js';
import type { ActionResult, Actions } from './io/actions.js';
import { HTTP_STATUS } from './io/http-status.js';
import type { StoreData } from './io/store.js';

/** The only address HA ingress connects from. */
export const INGRESS_ADDRESS = '172.30.32.2';
/** Default `ingress_port` of an add-on. */
export const DEFAULT_PORT = 8099;
export const MAX_BODY_BYTES = 1_048_576;
/** How much of a body over the limit is still read (and dropped) before the 413 is sent. */
export const MAX_DISCARD_BYTES = 8 * MAX_BODY_BYTES;
export const CSV_FILE_NAME = 'heating-cost-bills.csv';
/** Media types each kind of request body must have; anything else gets 415. */
export const JSON_MEDIA_TYPES: readonly string[] = ['application/json'];
export const CSV_MEDIA_TYPES: readonly string[] = ['text/csv', 'text/plain'];
const IPV4_MAPPED_PREFIX = '::ffff:';
const WEB_PREFIX = '/web/';
const INDEX_FILE = 'index.html';

const HTTP = HTTP_STATUS;

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
const DEFAULT_CONTENT_TYPE = 'application/octet-stream';

export interface StateInput {
  data: Readonly<StoreData>;
  unitSystem: UnitSystem;
  currency: string;
  today: IsoDate;
  estimate: EstimateView;
  mqttAvailable: boolean;
}

/** The GET api/state body; the prefill is the current cycle, override included (R6). */
export function stateResponse(input: StateInput): StateResponse {
  const { data } = input;
  const cycle = currentCycle({
    lastBillEnd: latestBill(data.bills)?.end ?? null,
    cycleStartDay: data.settings.cycleStartDay,
    override: data.override,
    today: input.today,
  });
  return {
    unitSystem: input.unitSystem,
    currency: input.currency,
    settings: data.settings,
    bills: data.bills,
    priceChanges: data.priceChanges,
    override: data.override,
    prefill: cycle === null ? null : { start: cycle.start, end: cycle.end },
    estimate: input.estimate,
    mqttAvailable: input.mqttAvailable,
  };
}

export interface ServerOptions {
  actions: Actions;
  state: () => StateResponse;
  entities: () => Promise<EntitiesResponse>;
  backtests: () => BacktestView[];
  billEstimates: () => readonly BillEstimate[];
  exportCsv: () => string;
  /** public/ of the add-on: index.html and the other page files. */
  publicDir: string;
  /** dist/web/: the compiled web UI. */
  webDir: string;
  allowedAddresses?: readonly string[];
  log: LogFn;
}

class BodyTooLarge extends Error {}
class UnsupportedMediaType extends Error {}

/** The media type of the request body, lower case, without parameters such as charset. */
function mediaType(request: IncomingMessage): string {
  return (request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
}

function requireMediaType(request: IncomingMessage, accepted: readonly string[]): void {
  if (!accepted.includes(mediaType(request))) throw new UnsupportedMediaType();
}

/**
 * Reads the body as text, up to MAX_BODY_BYTES. A larger body, by its Content-Length or while it
 * is read, is no longer collected: the rest is read and dropped, and only at its end does the
 * read reject with BodyTooLarge. The 413 then goes out on a connection with nothing left unread,
 * so closing it cannot reset it before the client has the answer. A body more than
 * MAX_DISCARD_BYTES over the limit rejects at once instead.
 */
function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES + MAX_DISCARD_BYTES) {
      reject(new BodyTooLarge());
      return;
    }
    let tooLarge = Number.isFinite(declared) && declared > MAX_BODY_BYTES;
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (tooLarge || size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        if (size > MAX_BODY_BYTES + MAX_DISCARD_BYTES) reject(new BodyTooLarge());
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (tooLarge) reject(new BodyTooLarge());
      else resolveBody(Buffer.concat(chunks).toString('utf8'));
    });
    request.on('error', reject);
  });
}

/** A JSON body, or undefined when it is not valid JSON (the field checks then report it). */
async function readJson(request: IncomingMessage): Promise<unknown> {
  requireMediaType(request, JSON_MEDIA_TYPES);
  try {
    return JSON.parse(await readBody(request));
  } catch (error) {
    if (error instanceof BodyTooLarge) throw error;
    return undefined;
  }
}

/** The CSV import body (R33). */
function readCsv(request: IncomingMessage): Promise<string> {
  requireMediaType(request, CSV_MEDIA_TYPES);
  return readBody(request);
}

/** Answers a request whose body is refused, then closes the connection. */
function refuseBody(request: IncomingMessage, response: ServerResponse, status: number): void {
  // Drop what is left of the body, so the answer is not lost to a reset connection.
  request.resume();
  if (response.headersSent) {
    response.end();
    return;
  }
  response.writeHead(status, {
    'Content-Type': CONTENT_TYPES['.json'],
    'Cache-Control': 'no-store',
    Connection: 'close',
  });
  response.end(JSON.stringify({ errors: [] } satisfies ErrorResponse));
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    'Content-Type': CONTENT_TYPES['.json'],
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

function sendErrors(response: ServerResponse, status: number, body: ErrorResponse): void {
  sendJson(response, status, body);
}

function notFound(response: ServerResponse): void {
  sendErrors(response, HTTP.notFound, { errors: [{ code: 'not_found' }] });
}

function sendResult<T>(response: ServerResponse, result: ActionResult<T>, status: number): void {
  if (!result.ok) {
    sendErrors(response, result.status, { errors: result.errors });
    return;
  }
  if (status === HTTP.noContent) {
    response.writeHead(HTTP.noContent);
    response.end();
    return;
  }
  sendJson(response, status, result.value);
}

/** Resolves a URL path inside a root; null when it would leave the root. */
function safePath(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const base = resolve(root);
  const path = resolve(base, `.${decoded.startsWith('/') ? '' : '/'}${decoded}`);
  return path === base || path.startsWith(base + sep) ? path : null;
}

async function sendFile(response: ServerResponse, root: string, urlPath: string): Promise<void> {
  const path = safePath(root, urlPath);
  if (path === null) return notFound(response);
  try {
    if (!(await stat(path)).isFile()) return notFound(response);
    const content = await readFile(path);
    response.writeHead(HTTP.ok, {
      'Content-Type': CONTENT_TYPES[extname(path).toLowerCase()] ?? DEFAULT_CONTENT_TYPE,
    });
    response.end(content);
  } catch {
    notFound(response);
  }
}

/** The client address without the IPv4-mapped prefix a dual-stack socket adds (::ffff:). */
export function clientAddress(remoteAddress: string | undefined): string {
  const address = remoteAddress ?? '';
  return address.startsWith(IPV4_MAPPED_PREFIX)
    ? address.slice(IPV4_MAPPED_PREFIX.length)
    : address;
}

/** Splits `api/bills/<id>` into the collection path and the ID. */
function withId(path: string, collection: string): string | null {
  const prefix = `${collection}/`;
  if (!path.startsWith(prefix)) return null;
  const id = path.slice(prefix.length);
  if (id === '' || id.includes('/')) return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return null;
  }
}

export function createHttpServer(options: ServerOptions): Server {
  const allowed = new Set(options.allowedAddresses ?? [INGRESS_ADDRESS]);
  const { actions } = options;

  async function api(
    method: string,
    path: string,
    request: IncomingMessage,
    response: ServerResponse,
  ) {
    if (path === API.state && method === 'GET') return sendJson(response, HTTP.ok, options.state());
    if (path === API.entities && method === 'GET') {
      return sendJson(response, HTTP.ok, await options.entities());
    }
    if (path === API.settings && method === 'PUT') {
      return sendResult(response, await actions.putSettings(await readJson(request)), HTTP.ok);
    }
    if (path === API.bills && method === 'POST') {
      return sendResult(response, await actions.addBill(await readJson(request)), HTTP.created);
    }
    if (path === API.billsImport && method === 'POST') {
      const result = await actions.importCsv(await readCsv(request));
      return sendResult(
        response,
        result.ok ? { ok: true, value: { imported: result.value } } : result,
        HTTP.ok,
      );
    }
    if (path === API.billsExport && method === 'GET') {
      response.writeHead(HTTP.ok, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${CSV_FILE_NAME}"`,
        'Cache-Control': 'no-store',
      });
      response.end(options.exportCsv());
      return;
    }
    const billId = withId(path, API.bills);
    if (billId !== null && method === 'PUT') {
      return sendResult(response, await actions.editBill(billId, await readJson(request)), HTTP.ok);
    }
    if (billId !== null && method === 'DELETE') {
      return sendResult(response, await actions.deleteBill(billId), HTTP.noContent);
    }
    if (path === API.priceChanges && method === 'POST') {
      return sendResult(
        response,
        await actions.addPriceChange(await readJson(request)),
        HTTP.created,
      );
    }
    const priceChangeId = withId(path, API.priceChanges);
    if (priceChangeId !== null && method === 'DELETE') {
      return sendResult(response, await actions.deletePriceChange(priceChangeId), HTTP.noContent);
    }
    if (path === API.override && method === 'PUT') {
      const result = await actions.setOverride(await readJson(request));
      return sendResult(
        response,
        result.ok ? { ok: true, value: options.state() } : result,
        HTTP.ok,
      );
    }
    if (path === API.billEstimates && method === 'GET') {
      return sendJson(response, HTTP.ok, options.billEstimates());
    }
    if (path === API.backtests && method === 'GET') {
      return sendJson(response, HTTP.ok, options.backtests());
    }
    notFound(response);
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (!allowed.has(clientAddress(request.socket.remoteAddress))) {
      response.writeHead(HTTP.forbidden);
      response.end();
      return;
    }
    const method = request.method ?? 'GET';
    const urlPath = new URL(request.url ?? '/', 'http://ingress').pathname;
    const path = urlPath.replace(/^\/+/, '');
    if (path.startsWith('api/')) return api(method, path, request, response);
    if (method !== 'GET' && method !== 'HEAD') return notFound(response);
    if (urlPath === '/') return sendFile(response, options.publicDir, INDEX_FILE);
    if (urlPath.startsWith(WEB_PREFIX)) {
      return sendFile(response, options.webDir, urlPath.slice(WEB_PREFIX.length));
    }
    return sendFile(response, options.publicDir, urlPath);
  }

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (error instanceof BodyTooLarge) {
        return refuseBody(request, response, HTTP.payloadTooLarge);
      }
      if (error instanceof UnsupportedMediaType) {
        return refuseBody(request, response, HTTP.unsupportedMediaType);
      }
      options.log(`Request ${request.method} ${request.url} failed: ${String(error)}`);
      if (!response.headersSent) sendErrors(response, HTTP.serverError, { errors: [] });
      else response.end();
    });
  });
}
