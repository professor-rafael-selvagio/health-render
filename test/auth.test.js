import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuth, parseCookies } from '../src/auth.js';

test('parseCookies lê e decodifica cookies corretamente', () => {
  assert.deepEqual(parseCookies('a=1; hr_session=abc.def; theme=dark%20mode'), {
    a: '1',
    hr_session: 'abc.def',
    theme: 'dark mode',
  });
  assert.deepEqual(parseCookies(''), {});
  assert.deepEqual(parseCookies(undefined), {});
});

test('createAuth rejeita login quando não configurado', () => {
  const auth = createAuth({});
  assert.equal(auth.isConfigured(), false);
  assert.equal(auth.verifyCredentials('a@b.com', '123'), false);
});

test('createAuth valida credenciais e assina/verifica sessão', () => {
  const auth = createAuth({
    user: 'user@example.com',
    password: 'secret-password',
    secret: '0123456789abcdef0123456789abcdef',
    sessionTtlSeconds: 60,
  });

  assert.equal(auth.isConfigured(), true);
  assert.equal(auth.verifyCredentials('USER@EXAMPLE.COM', 'secret-password'), true);
  assert.equal(auth.verifyCredentials('user@example.com', 'wrong'), false);
  assert.equal(auth.verifyCredentials('other@example.com', 'secret-password'), false);

  const token = auth.createSessionToken();
  const session = auth.verifySessionToken(token);
  assert.ok(session);
  assert.equal(session.user, 'user@example.com');

  // Token adulterado deve ser rejeitado
  assert.equal(auth.verifySessionToken(`${token}x`), null);

  // Leitura via header Cookie
  const req = { headers: { cookie: `hr_session=${encodeURIComponent(token)}` } };
  assert.equal(auth.getSession(req).user, 'user@example.com');
});

test('createAuth rejeita sessão expirada', () => {
  const auth = createAuth({
    user: 'user@example.com',
    password: 'secret-password',
    secret: '0123456789abcdef0123456789abcdef',
    sessionTtlSeconds: -1,
  });

  const token = auth.createSessionToken();
  assert.equal(auth.verifySessionToken(token), null);
});
