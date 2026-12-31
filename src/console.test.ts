import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { guardStream, isConsumerGone, printError, printErrorsWhole, printLine, writeWhole } from './console.js';

test('captured console output is redacted — a credential in a provider-derived line never prints', () => {
  const secret = 'stub-console-secret-abcdef123456';
  const original = process.env['OPENAI_API_KEY'];
  process.env['OPENAI_API_KEY'] = secret;
  const originalLog = console.log;
  const originalError = console.error;
  const captured: string[] = [];
  console.log = (message?: unknown) => {
    captured.push(String(message));
  };
  console.error = (message?: unknown) => {
    captured.push(String(message));
  };
  try {
    printLine(`  reported model: ${secret}`);
    printLine(`  response id: ${secret}`);
    printError(`  MODEL_IDENTITY: arm reported unapproved model ID "${secret}"`);
  } finally {
    console.log = originalLog;
    console.error = originalError;
    if (original === undefined) {
      delete process.env['OPENAI_API_KEY'];
    } else {
      process.env['OPENAI_API_KEY'] = original;
    }
  }
  assert.equal(captured.length, 3);
  for (const line of captured) {
    assert.ok(!line.includes(secret));
    assert.ok(line.includes('[REDACTED]'));
  }
});

// ---------------------------------------------------------------------------
// The output-stream guard
// ---------------------------------------------------------------------------

test('only a GONE CONSUMER is absorbed silently — every other fault is reported', () => {
  // The first version of this guard was an empty listener on both streams,
  // which read as "absorb a closed pipe" and behaved as "ignore every output
  // fault". A reviewer demonstrated EIO, ENOSPC and ERR_STREAM_DESTROYED going
  // the same way. Two of those are surprises worth a line; one is not.
  assert.equal(isConsumerGone(Object.assign(new Error('x'), { code: 'EPIPE' })), true);
  assert.equal(isConsumerGone(Object.assign(new Error('x'), { code: 'ERR_STREAM_DESTROYED' })), true);
  for (const code of ['EIO', 'ENOSPC', 'EACCES', undefined]) {
    assert.equal(
      isConsumerGone(code === undefined ? new Error('no code') : Object.assign(new Error('x'), { code })),
      false,
      `${String(code)} is a surprise, not a closed consumer`,
    );
  }
  assert.equal(isConsumerGone(null), false);
  assert.equal(isConsumerGone('EPIPE'), false, 'a bare string is not an error object');
});

test('the guard reports an unexpected fault once, on the other stream, and never throws', () => {
  const reported: string[] = [];
  const stream = new EventEmitter();
  guardStream('stdout', stream, (line) => reported.push(line));

  // A closed consumer: absorbed, and silent. Emitting at all proves the
  // listener is attached — an EventEmitter with none would throw right here.
  stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
  assert.deepEqual(reported, []);

  // A surprise: reported, and named.
  stream.emit('error', Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
  assert.equal(reported.length, 1);
  assert.match(reported[0] ?? '', /\[stdout\] unexpected output error ENOSPC/);
  assert.match(reported[0] ?? '', /no space left on device/);

  // ONCE. Under a persistent fault the two streams would otherwise report each
  // other's failures indefinitely.
  stream.emit('error', Object.assign(new Error('again'), { code: 'ENOSPC' }));
  assert.equal(reported.length, 1, 'the guard must not report the same stream twice');
});

test('a reporter that itself throws does not end the process', () => {
  // Both streams gone. The place a report would go is the thing that broke, so
  // there is nowhere left to say anything — and the run still must not die for
  // want of somewhere to log.
  const stream = new EventEmitter();
  guardStream('stderr', stream, () => { throw new Error('the other stream is gone too'); });
  assert.doesNotThrow(() => {
    stream.emit('error', Object.assign(new Error('x'), { code: 'EIO' }));
  });
});

test('a text counts as written only once a slow stream has taken the whole of it, and a stream that could not write it fails', async () => {
  let takes = (): void => undefined;
  const slow = new Writable({
    write: (_chunk, _encoding, done) => {
      takes = done;
    },
  });
  let isWritten = false;
  const writing = writeWhole(slow, 'a text').then(() => {
    isWritten = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(isWritten, false);
  takes();
  await writing;

  const broken = new Writable({ write: (_chunk, _encoding, done) => done(new Error('no space left on device')) });
  guardStream('stderr', broken, () => undefined);
  await assert.rejects(writeWhole(broken, 'a text'), /no space left/);
  await assert.rejects(writeWhole(broken, 'a text after its end'));
});

test('lines that are printed whole go out in their order, each on its own line and with no secret in it', async () => {
  const secret = 'stub-console-secret-abcdef123456';
  const { write } = process.stderr;
  const original = process.env['OPENAI_API_KEY'];
  process.env['OPENAI_API_KEY'] = secret;
  let written = '';
  process.stderr.write = (text: unknown, done: unknown): boolean => {
    written += String(text);
    if (typeof done === 'function') done();
    return true;
  };
  try {
    await printErrorsWhole(['the first line', `the second with ${secret}`]);
  } finally {
    process.stderr.write = write;
    if (original === undefined) delete process.env['OPENAI_API_KEY'];
    else process.env['OPENAI_API_KEY'] = original;
  }
  assert.match(written, /^the first line\nthe second with [^\n]*REDACTED[^\n]*\n$/);
  assert.ok(!written.includes(secret));
});
