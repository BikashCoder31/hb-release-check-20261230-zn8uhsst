import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import test from 'node:test';
import { passwordRecord, verifyPassword } from '../lib/auth/hosted-session';

void test('new passwords receive independent salts and a fixed, bounded scrypt profile', async () => {
  const password = 'Fictional password for this test only';
  const first = await passwordRecord(password);
  const second = await passwordRecord(password);
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.hash, second.hash);
  assert.equal(Buffer.from(first.salt, 'base64url').length, 16);
  const expected = scryptSync(password, first.salt, 64, {
    N: 16_384,
    r: 8,
    p: 5,
  });
  assert.equal(
    first.hash,
    'scrypt$16384$8$5$' + Buffer.from(expected).toString('base64'),
  );
  assert.ok(first.hash.length <= 191);
  assert.ok(await verifyPassword(password, first.hash, first.salt));
  assert.equal(
    await verifyPassword('different', first.hash, first.salt),
    false,
  );
  assert.equal(
    await verifyPassword(
      password,
      first.hash.replace('$5$', '$6$'),
      first.salt,
    ),
    false,
  );
  assert.equal(
    await verifyPassword(password, first.hash.slice(1), first.salt),
    false,
  );
});

void test('the original untagged record still verifies without rewriting it', async () => {
  const password = 'Earlier fictional password';
  const salt = Buffer.alloc(16, 1).toString('base64url');
  const hash = Buffer.from(
    scryptSync(password, salt, 64, { N: 16_384, r: 8, p: 1 }),
  ).toString('base64');
  assert.ok(await verifyPassword(password, hash, salt));
  assert.equal(await verifyPassword('other', hash, salt), false);
  assert.equal(await verifyPassword(password, hash + '!', salt), false);
});
