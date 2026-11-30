import test from 'node:test';
import assert from 'node:assert/strict';
import { obterGestorId } from '../src/solicitar/http.js';

test('na AWS a identidade vem do contexto IAM, inclusive quando o cliente envia outro gestor', () => {
  const env = { EXIGIR_IDENTIDADE_IAM: 'true', PERMITIR_GESTOR_TESTE: 'true', GESTOR_TESTE_ID: 'teste' };
  const headers = { 'X-Gestor-Id': 'outro' };
  const userArn = 'arn:aws:iam::123456789012:user/aluna';
  assert.equal(obterGestorId({ headers, requestContext: { identity: { userArn } } }, env), userArn);
  assert.throws(() => obterGestorId({ headers }, env), err => err.statusCode === 401);
});
