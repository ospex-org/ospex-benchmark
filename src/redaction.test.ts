import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redactAndTruncate, redactSecretsInJson } from './config.js';

const SECRET = 'boundary-secret-abcdefgh12345678';
const FIRST_PRINTABLE = 33;
const PRINTABLE = 94;
const SHORT_RUN = 1_000;
const LONG_RUN = 200_000;
const LITTLE_TIME_MS = 2_000;

function withSecretEnv(fn: () => void, secret = SECRET): void {
  const original = process.env['OPENAI_API_KEY'];
  process.env['OPENAI_API_KEY'] = secret;
  try {
    fn();
  } finally {
    if (original === undefined) {
      delete process.env['OPENAI_API_KEY'];
    } else {
      process.env['OPENAI_API_KEY'] = original;
    }
  }
}

test('redaction precedes truncation: a credential straddling each truncation boundary never leaks a prefix', () => {
  withSecretEnv(() => {
    // The exact limits used by the harness: preflight text (120), non-JSON
    // body and fetcher errors (500), provider HTTP error bodies (2000).
    for (const limit of [120, 500, 2000]) {
      // The credential starts 8 characters before the boundary, so naive
      // truncate-then-redact would leave an unrecognizable 8-char prefix.
      const text = 'a'.repeat(limit - 8) + SECRET + ' trailing content';
      const out = redactAndTruncate(text, limit);
      assert.ok(out.length <= limit);
      assert.ok(!out.includes(SECRET));
      // No recognizable fragment of the credential survives either.
      assert.ok(!out.includes(SECRET.slice(0, 10)));
      // The redaction marker is present (possibly clipped by the limit).
      assert.ok(out.includes('[REDACT'));
    }
  });
});

test('a credential fully inside the limit is replaced with the intact marker', () => {
  withSecretEnv(() => {
    const out = redactAndTruncate(`prefix ${SECRET} suffix`, 500);
    assert.equal(out, 'prefix [REDACTED] suffix');
  });
});

test('text without secrets is truncated verbatim', () => {
  withSecretEnv(() => {
    assert.equal(redactAndTruncate('plain body content', 5), 'plain');
  });
});

test('a credential with any printable character in it is replaced where it stands plainly, and a text that writes it as JSON does is replaced whole', () => {
  const printable = String.fromCharCode(...Array.from({ length: PRINTABLE }, (_, index) => FIRST_PRINTABLE + index));
  const letters = [...printable].map((letter) => letter.charCodeAt(0).toString(16).padStart(4, '0'));
  const inEscapes = `"${letters.map((code) => `\\u${code}`).join('')}"`;
  const asJson = JSON.stringify(printable);
  withSecretEnv(() => {
    assert.equal(redactSecretsInJson(`before ${printable} after \\u00e9`), 'before [REDACTED] after \\u00e9');
    for (const text of [asJson, asJson.replace('/', '\\/'), inEscapes, inEscapes.replace(/[a-f]/g, (digit) => digit.toUpperCase())]) {
      assert.equal(JSON.parse(text), printable);
      for (const said of [text, JSON.stringify({ came: `{"a":${text}}` })]) assert.equal(redactSecretsInJson(said), '[REDACTED]');
    }
  }, printable);
});

test('long runs of backslashes, alone and between the parts of a credential that holds some, are read in little time', () => {
  for (const [secret, parts] of [[SECRET, ['', ' b', 'bo', '']], ['made\\up\\key\\for\\this', ['made', 'up', 'key']]] as const) {
    withSecretEnv(() => {
      for (const length of [SHORT_RUN, LONG_RUN]) {
        const before = performance.now();
        assert.equal(redactSecretsInJson(parts.join('\\'.repeat(length))), '[REDACTED]');
        assert.ok(performance.now() - before < LITTLE_TIME_MS, `${secret}: ${length}`);
      }
    }, secret);
  }
});
