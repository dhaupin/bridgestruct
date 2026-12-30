import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REDACTED, redactError, redactString } from '../src/redact.ts';

test('a known secret is replaced wherever it appears', () => {
  const secret = 'oh-live-7f3a9c2e5b1d';
  assert.equal(redactString(`failed for ${secret} and again ${secret}`, [secret]), `failed for ${REDACTED} and again ${REDACTED}`);
  assert.equal(redactString('nothing here', [secret]), 'nothing here');
});

test('bearer and API-key headers are redacted', () => {
  const bearer = redactString('Authorization: Bearer abc123def456ghi789');
  assert.ok(!bearer.includes('abc123def456ghi789'));
  assert.match(bearer, /Bearer \[redacted\]/);

  const basic = redactString('Basic dXNlcjpwYXNzd29yZA==');
  assert.ok(!basic.includes('dXNlcjpwYXNzd29yZA=='));

  const session = redactString('X-Session-API-Key: session-abc-123456');
  assert.ok(!session.includes('session-abc-123456'));
  assert.match(session, /X-Session-API-Key: \[redacted\]/i);
});

test('query parameters and JSON fields with secret names are redacted', () => {
  const query = redactString('https://example.test/events?token=abc123&limit=5&api_key=xyz');
  assert.ok(!query.includes('abc123'));
  assert.ok(!query.includes('=xyz'));
  assert.ok(query.includes('limit=5'));

  const field = redactString('{"session_api_key":"session-9f8e7d","title":"ok"}');
  assert.ok(!field.includes('session-9f8e7d'));
  assert.ok(field.includes('"title":"ok"'));
});

test('known token shapes are redacted', () => {
  const cases = [
    'sk-abcdefghijklmnopqrstuvwx',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'github_pat_11ABCDEFG_abcdefghijklmnopqrstuvwxyz',
    'xoxb-1234567890-abcdefghij',
    'AKIAIOSFODNN7EXAMPLE',
    'AIzaSyA1234567890abcdefghijklmnopqrs',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    'aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5zA7bC9',
  ];
  for (const token of cases) {
    const output = redactString(`value ${token} end`);
    assert.equal(output, `value ${REDACTED} end`, `expected ${token} to be redacted`);
  }
});

test('a 32-character lowercase hex conversation id stays readable', () => {
  const id = '880023951d16497a9b91d1dc39643d7b';
  assert.equal(redactString(`conversation ${id} failed`), `conversation ${id} failed`);
});

test('redactError keeps the error name and strips secrets from the message', () => {
  const secret = 'oh-live-7f3a9c2e5b1d';
  const original = new TypeError(`request failed with ${secret} and Bearer abcdef123456`);
  const clean = redactError(original, [secret]);

  assert.ok(clean instanceof Error);
  assert.equal(clean.name, 'TypeError');
  assert.ok(!clean.message.includes(secret));
  assert.ok(!clean.message.includes('abcdef123456'));
  assert.match(clean.message, /\[redacted\]/);
});

test('redactError handles non-Error values', () => {
  const clean = redactError('Bearer abcdef123456', []);
  assert.match(clean.message, /Bearer \[redacted\]/);
});
