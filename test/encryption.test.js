const { test } = require('node:test');
const assert = require('node:assert');
const { encrypt, decrypt } = require('../services/encryption');

test('decrypts what it encrypts', () => {
  for (const content of ['hello', 'ñandú 你好 🎉\n"quotes"', 'a:b:c', 'x'.repeat(100 * 1000)]) {
    assert.equal(decrypt(encrypt(content, 'password'), 'password'), content);
  }
});

test('the result is different every time and does not contain the content', () => {
  const encrypted = encrypt('top secret', 'password');
  assert.notEqual(encrypted, encrypt('top secret', 'password'));
  assert.ok(!encrypted.includes('top secret'));
});

test('does not decrypt with another password', () => {
  // There is a small chance that a wrong password returns garbage instead of failing
  let decrypted;
  try {
    decrypted = decrypt(encrypt('top secret', 'password'), 'Password');
  } catch (err) {
    return;
  }
  assert.notEqual(decrypted, 'top secret');
});

test('decrypts messages stored by previous versions', () => {
  // If this fails, existing users would lose access to their messages
  const encrypted = 'aes-256-cbc:000102030405060708090a0b0c0d0e0f:33db768fef44f81035b5145590eca2d94538b795a1703a8e470b4c14fd9e277a';
  assert.equal(decrypt(encrypted, 'password'), 'hello from the past');
});
