import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http, { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Call, Came } from './modelCall.js';

const KEY = 'a-made-up-key';
const BODY = '{"made":"up, café −110"}';
const LONG_MS = 20_000;

/** What the call to the provider itself opens. No connection is made: this stands in the place of Node's own `https`. */
const opened: { options: unknown; request: EventEmitter }[] = [];
Object.assign(https, {
  request: (options: unknown): EventEmitter => {
    const request = Object.assign(new EventEmitter(), { end: () => undefined, destroy: () => undefined });
    opened.push({ options, request });
    return request;
  },
});
syncBuiltinESMExports();
const { callProvider, callThrough } = await import('./modelCall.js');

interface Got {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage['headers'];
  body: string;
}

/** Runs a case with a server on this machine that answers as `answer` says, and keeps what it got. */
async function served(answer: (response: ServerResponse) => void, body: (port: number, got: Got[]) => Promise<void>): Promise<void> {
  const got: Got[] = [];
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', () => {
      got.push({ method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(parts).toString('utf8') });
      answer(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await body((server.address() as AddressInfo).port, got);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const through = (port: number, silenceMs = LONG_MS): Call => callThrough(http.request, { host: '127.0.0.1', port }, silenceMs);

test("never a key sent to a host other than the provider's own: the call opens one connection, to that host by https", async () => {
  const delays: unknown[] = [];
  const wait = globalThis.setTimeout;
  Object.assign(globalThis, { setTimeout: (run: () => void, ms: number) => (delays.push(ms), wait(run, ms)) });
  try {
    const call = callProvider(BODY, KEY);
    opened[0]?.request.emit('error', new Error('no connection in a test'));
    assert.deepEqual(await call, { status: null, id: null, body: '', broken: 'no connection in a test' });
  } finally {
    Object.assign(globalThis, { setTimeout: wait });
  }
  assert.deepEqual(opened.map(({ options }) => options), [
    {
      host: 'api.anthropic.com',
      path: '/v1/messages',
      method: 'POST',
      agent: false,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(BODY), 'anthropic-version': '2026-10-21', 'x-api-key': KEY },
    },
  ]);
  assert.deepEqual(delays, [600_000]);
});

test('what goes out and what comes back: the bytes of the body, the key in one header, and the answer as it came, wherever its parts are cut', () =>
  served(
    (response) => {
      const bytes = Buffer.from(BODY, 'utf8');
      response.writeHead(200, { 'request-id': 'req_made_up' });
      const send = (at: number): void => {
        if (at === bytes.length) return void response.end();
        response.write(bytes.subarray(at, at + 1), () => setImmediate(send, at + 1));
      };
      send(0);
    },
    async (port, got) => {
      assert.deepEqual(await through(port)(BODY, KEY), { status: 200, id: 'req_made_up', body: BODY, broken: null });
      const [{ method, url, headers, body } = assert.fail()] = got;
      assert.deepEqual([got.length, method, url, body], [1, 'POST', '/v1/messages', BODY]);
      assert.deepEqual([headers['x-api-key'], headers['anthropic-version'], headers['content-type']], [KEY, '2026-10-21', 'application/json']);
      assert.equal(JSON.stringify(headers).split(KEY).length, 2);
    },
  ));

test('never a redirect followed: it comes back as what it is, and no second request carries the key', () =>
  served(
    (response) => response.end('from another host'),
    (other, gotByOther) =>
      served(
        (response) => response.writeHead(307, { location: `http://127.0.0.1:${other}/v1/messages` }).end('elsewhere'),
        async (port, got) => {
          assert.deepEqual(await through(port)(BODY, KEY), { status: 307, id: null, body: 'elsewhere', broken: null });
          assert.deepEqual([got.length, gotByOther.length], [1, 0]);
        },
      ),
  ));

test('never a limit of ours on a call that is alive: signs of life keep it for longer than the silence that ends it', () => {
  const silenceMs = 1_000;
  const signs = 15;
  return served(
    async (response) => {
      response.writeHead(200);
      for (let sign = 0; sign < signs; sign += 1) {
        response.write('.');
        await sleep(silenceMs / 10);
      }
      response.end('done');
    },
    async (port) => {
      const from = performance.now();
      assert.deepEqual(await through(port, silenceMs)(BODY, KEY), { status: 200, id: null, body: `${'.'.repeat(signs)}done`, broken: null });
      assert.ok(performance.now() - from > silenceMs);
    },
  );
});

/** Calls that do not come to their end, with what is still known of each. */
const BROKEN: Record<string, { answer: (response: ServerResponse) => void; silenceMs?: number; came: Partial<Came>; broken: RegExp }> = {
  'nothing comes at all': { answer: () => undefined, silenceMs: 300, came: { status: null, id: null, body: '' }, broken: /^nothing came for / },
  'it falls silent after its first part': {
    answer: (response) => response.writeHead(200, { 'request-id': 'req_made_up' }).write('one part'),
    silenceMs: 300,
    came: { status: 200, id: 'req_made_up', body: 'one part' },
    broken: /^nothing came for /,
  },
  'its connection is cut': {
    answer: (response) => response.writeHead(200, { 'request-id': 'req_made_up' }).write('one part', () => setImmediate(() => response.destroy())),
    came: { status: 200, id: 'req_made_up', body: 'one part' },
    broken: /./,
  },
  'its connection is cut before an answer': { answer: (response) => response.destroy(), came: { status: null, id: null, body: '' }, broken: /./ },
};

for (const [name, { answer, silenceMs, came, broken }] of Object.entries(BROKEN)) {
  test(`a call that breaks off gives what came until then, and why: ${name}`, () =>
    served(answer, async (port, got) => {
      const { broken: why, ...rest } = await through(port, silenceMs)(BODY, KEY);
      assert.deepEqual([rest, got.length], [came, 1]);
      assert.match(why ?? '', broken);
    }));
}

test('a call that cannot be made gives why, with no word of the key: no server there, and a key that no header can hold', async () => {
  let port = 0;
  await served((response) => response.end(), async (open) => void (port = open));
  const refused = await through(port)(BODY, KEY);
  assert.deepEqual([refused.status, refused.body], [null, '']);
  assert.match(refused.broken ?? '', /ECONNREFUSED/);
  const unsent = await through(port)(BODY, `${KEY}\n`);
  assert.match(unsent.broken ?? '', /x-api-key/);
  assert.doesNotMatch(unsent.broken ?? '', new RegExp(KEY));
});
