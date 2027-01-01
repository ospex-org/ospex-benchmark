import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import http, { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { createServer as createPlainServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ConnectionOptions } from 'node:tls';
import type { Call, Came } from './modelCall.js';

const KEY = 'a-made-up-key';
const BODY = '{"made":"up, café −110"}';
const LONG_MS = 20_000;
const openHttps = https.request;

/** What the call to the provider itself opens. No connection is made: this stands in the place of Node's own `https`. */
const opened: { options: unknown; answered: (response: EventEmitter) => void; request: EventEmitter }[] = [];
Object.assign(https, {
  request: (options: unknown, answered: (response: EventEmitter) => void): EventEmitter => {
    const request = Object.assign(new EventEmitter(), { end: () => undefined, destroy: () => undefined });
    opened.push({ options, answered, request });
    return request;
  },
});
syncBuiltinESMExports();
const { callProvider, callThrough } = await import('./modelCall.js');
const { argvOf, filesUnder, keepFirst, PISTONS, scored, SPREAD_ANSWER, streamOf } = await import('./testFixtures/askBench.js');
const { Bench } = await import('./testFixtures/picksBench.js');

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

/** The most bytes of a body in these cases, and what is said of a longer one. */
const MOST_BYTES = 100_000;
const tooLong = (most = MOST_BYTES): string => `its body is longer than ${most} bytes`;

const through = (port: number, silenceMs = LONG_MS): Call => callThrough(http.request, { host: '127.0.0.1', port }, silenceMs, MOST_BYTES);

test("never a key sent to a host other than the provider's own: the call opens one connection, to that host by https", async () => {
  const delays: unknown[] = [];
  const wait = globalThis.setTimeout;
  Object.assign(globalThis, { setTimeout: (run: () => void, ms: number) => (delays.push(ms), wait(run, ms)) });
  try {
    const call = callProvider(BODY, KEY);
    opened[0]?.request.emit('error', new Error('no connection in a test'));
    assert.deepEqual(await call, { status: null, id: null, body: '', broken: 'no connection in a test', isConnected: false });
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
      assert.deepEqual(await through(port)(BODY, KEY), { status: 200, id: 'req_made_up', body: BODY, broken: null, isConnected: true });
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
          assert.deepEqual(await through(port)(BODY, KEY), { status: 307, id: null, body: 'elsewhere', broken: null, isConnected: true });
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
      assert.deepEqual(await through(port, silenceMs)(BODY, KEY), { status: 200, id: null, body: `${'.'.repeat(signs)}done`, broken: null, isConnected: true });
      assert.ok(performance.now() - from > silenceMs);
    },
  );
});

/** Calls that do not come to their end, with what is still known of each. */
const BROKEN: Record<string, { answer: (response: ServerResponse) => void; silenceMs?: number; came: Partial<Came>; broken: RegExp }> = {
  'nothing comes at all': { answer: () => undefined, silenceMs: 300, came: { status: null, id: null, body: '', isConnected: true }, broken: /^nothing came for / },
  'it falls silent after its first part': {
    answer: (response) => response.writeHead(200, { 'request-id': 'req_made_up' }).write('one part'),
    silenceMs: 300,
    came: { status: 200, id: 'req_made_up', body: 'one part', isConnected: true },
    broken: /^nothing came for /,
  },
  'its connection is cut': {
    answer: (response) => response.writeHead(200, { 'request-id': 'req_made_up' }).write('one part', () => setImmediate(() => response.destroy())),
    came: { status: 200, id: 'req_made_up', body: 'one part', isConnected: true },
    broken: /./,
  },
  'its connection is cut before an answer': { answer: (response) => response.destroy(), came: { status: null, id: null, body: '', isConnected: true }, broken: /./ },
};

for (const [name, { answer, silenceMs, came, broken }] of Object.entries(BROKEN)) {
  test(`a call that breaks off gives what came until then, and why: ${name}`, () =>
    served(answer, async (port, got) => {
      const { broken: why, ...rest } = await through(port, silenceMs)(BODY, KEY);
      assert.deepEqual([rest, got.length], [came, 1]);
      assert.match(why ?? '', broken);
    }));
}

/** Runs a case with a server on this machine that has a port of its own, and takes its connections away after it. */
async function listening(server: Server, body: (port: number) => Promise<void>): Promise<void> {
  const open = new Set<Socket>();
  server.on('connection', (socket: Socket) => open.add(socket.on('error', () => undefined)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await body((server.address() as AddressInfo).port);
  } finally {
    for (const socket of open) socket.destroy();
    server.close();
  }
}

/** A key that both ends of a connection know, so that a secured one needs no certificate. */
const SHARED = { ciphers: 'PSK', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' } as const;
const SHARED_KEY = Buffer.alloc(16, 1);
const WITH_THE_KEY: https.RequestOptions & Pick<ConnectionOptions, 'pskCallback'> = {
  ...SHARED,
  pskCallback: () => ({ psk: SHARED_KEY, identity: 'made-up' }),
  checkServerIdentity: () => undefined,
};
const throughSecured = (port: number): Call =>
  callThrough((options, answered) => openHttps({ ...options, ...WITH_THE_KEY }, answered), { host: '127.0.0.1', port }, 300, MOST_BYTES);

test('never a call taken for one that reached the provider where the secured connection did not stand, though the plain one under it did', () =>
  listening(createPlainServer(), async (port) => {
    const { broken, ...rest } = await throughSecured(port)(BODY, KEY);
    assert.deepEqual(rest, { status: null, id: null, body: '', isConnected: false });
    assert.match(broken ?? '', /^nothing came for /);
  }));

test('a call whose secured connection stood is one that reached the provider, though no answer came on it', () => {
  let requests = 0;
  const server = https.createServer({ ...SHARED, pskCallback: () => SHARED_KEY }, () => (requests += 1));
  return listening(server, async (port) => {
    const { broken, ...rest } = await throughSecured(port)(BODY, KEY);
    assert.match(broken ?? '', /^nothing came for /);
    assert.deepEqual([rest, requests], [{ status: null, id: null, body: '', isConnected: true }, 1]);
  });
});

test('a body of the most bytes is taken whole, to the byte', () => {
  const body = 'é'.repeat(MOST_BYTES / 2);
  return served(
    (response) => response.end(body),
    async (port) => assert.deepEqual(await through(port)(BODY, KEY), { status: 200, id: null, body, broken: null, isConnected: true }),
  );
});

test('never more of a body than its most bytes: with one byte more the call breaks off, says why, and is closed', () => {
  const closed: Promise<unknown>[] = [];
  return served(
    (response) => {
      closed.push(once(response, 'close'));
      response.writeHead(200, { 'request-id': 'req_made_up' }).write('x'.repeat(MOST_BYTES + 1));
    },
    async (port) => {
      const { body, ...rest } = await through(port, 3_000)(BODY, KEY);
      assert.deepEqual(rest, { status: 200, id: 'req_made_up', broken: tooLong(), isConnected: true });
      assert.ok(body.length <= MOST_BYTES, 'more is kept of a body than its most bytes');
      assert.notEqual(await Promise.race([...closed, sleep(3_000, 'open')]), 'open');
    },
  );
});

test('the call to the provider takes a body of 16 MiB, and none that is longer', async () => {
  const most = 16 * 1024 * 1024;
  const ends = [];
  for (const bytes of [most, most + 1]) {
    const call = callProvider(BODY, KEY);
    const response = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
    opened.at(-1)?.answered(response);
    response.emit('data', Buffer.alloc(bytes));
    response.emit('end');
    const { body, broken, isConnected } = await call;
    ends.push([body.length, broken, isConnected]);
  }
  assert.deepEqual(ends, [[most, null, true], [0, tooLong(most), true]]);
});

test('never an ask with no record over a body that is too long: the try is kept as a call that broke off, with nothing that came after the most bytes, and the first request goes out once more', () => {
  const good = streamOf(JSON.stringify(SPREAD_ANSWER));
  const begun = good.slice(0, good.indexOf('event: message_delta'));
  const late = 'a text that came too late';
  const rest = `:${'x'.repeat(MOST_BYTES)}\n\ndata: {"type":"content_block_start","index":9,"content_block":{"type":"text","text":"${late}"}}\n\n`;
  const answers = [[begun, rest], [good]];
  return served(
    (response) => {
      response.writeHead(200, { 'request-id': 'req_made_up' });
      for (const part of answers.shift() ?? []) response.write(part);
      response.end();
    },
    (port, got) =>
      Bench.use(async (bench) => {
        const { code, out, err } = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: through(port) });
        const why = `the call broke off: ${tooLong()}`;
        assert.deepEqual([code, err], [0, [`Try 1 on the spread gave no answer: ${why}.`]]);
        assert.deepEqual([got.length, got[1]?.body], [2, got[0]?.body]);
        const files = filesUnder(bench);
        const texts = files.map((file) => readFileSync(join(bench.home, file), 'utf8'));
        assert.ok(![...texts, ...out, ...err].join('\n').includes(late), 'what came after the most bytes is kept or said');
        const { tries } = JSON.parse(texts[files.findIndex((file) => file.includes('/records/'))] ?? '') as { tries: Record<string, unknown>[] };
        assert.deepEqual(tries.map(({ call, status, broken, cost, noAnswer }) => [call, status, broken, cost === 'not known', noAnswer]), [
          ['req_made_up', 200, tooLong(), true, why],
          ['req_made_up', 200, null, false, null],
        ]);
        const [first, second] = tries.map(({ came }) => (came as { blocks: unknown[] }).blocks);
        assert.deepEqual(first, second);
      }),
  );
});

test('a call that cannot be made gives why, with no word of the key: no server there, and a key that no header can hold', async () => {
  let port = 0;
  await served((response) => response.end(), async (open) => void (port = open));
  const refused = await through(port)(BODY, KEY);
  assert.deepEqual([refused.status, refused.body, refused.isConnected], [null, '', false]);
  assert.match(refused.broken ?? '', /ECONNREFUSED/);
  const unsent = await through(port)(BODY, `${KEY}\n`);
  assert.equal(unsent.isConnected, false);
  assert.match(unsent.broken ?? '', /x-api-key/);
  assert.doesNotMatch(unsent.broken ?? '', new RegExp(KEY));
});
