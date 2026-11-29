import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { criarHandlerSolicitar } from '../src/solicitar/handler.js';
import { criarHandlerConsultar } from '../src/solicitar/consultar.js';
import { gerarRelatorioId, validarPedido } from '../src/solicitar/validacao.js';
import { lerIdDoCaminho, obterGestorId } from '../src/solicitar/http.js';
import { criarHandler as criarHandlerGeradora, validarMensagem } from '../src/geradora/handler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..');
const ID_FIXO = '2026-11-16T20:40:00Z#a1b2';
const ENV = {
  DYNAMODB_TABLE_RELATORIOS: 'Relatorios',
  SQS_QUEUE_URL: 'http://localhost:4566/000000000000/relatorios-fila',
  S3_BUCKET_RELATORIOS: 'gerador-relatorios-local',
  PRESIGNED_URL_EXPIRES_SECONDS: '3600',
};

function eventoPost(corpo, gestorId = 'gestor-042') {
  return {
    httpMethod: 'POST',
    headers: gestorId ? { 'X-Gestor-Id': gestorId } : {},
    body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
  };
}

// Simula DynamoDB, SQS e S3 em memória, registrando a ordem das chamadas.
function criarFakes({ falharFila = false } = {}) {
  const tabela = new Map();
  const fila = [];
  const ordem = [];
  const chave = (g, r) => `${g}|${r}`;
  return {
    tabela,
    fila,
    ordem,
    clientesAws: {
      async registrarPedido({ item }) {
        ordem.push('dynamo.put');
        tabela.set(chave(item.gestorId, item.relatorioId), { ...item });
      },
      async enviarParaFila({ mensagem }) {
        ordem.push('sqs.send');
        if (falharFila) throw new Error('SQS fora do ar');
        fila.push(mensagem);
        return 'msg-1';
      },
      async marcarErro({ gestorId, relatorioId, motivo }) {
        ordem.push('dynamo.erro');
        const item = tabela.get(chave(gestorId, relatorioId));
        Object.assign(item, { status: 'ERRO', motivoErro: motivo });
      },
      async buscarPedido({ gestorId, relatorioId }) {
        return tabela.get(chave(gestorId, relatorioId)) || null;
      },
      async listarHistorico({ gestorId, limite }) {
        const itens = [...tabela.values()]
          .filter((i) => i.gestorId === gestorId)
          .sort((a, b) => (a.relatorioId < b.relatorioId ? 1 : -1))
          .slice(0, limite);
        return { itens, proximo: null };
      },
      async gerarLinkTemporario({ bucket, key, expiresIn }) {
        return `http://localhost:4566/${bucket}/${encodeURIComponent(key)}?X-Amz-Expires=${expiresIn}`;
      },
    },
  };
}

test('POST valido: grava PROCESSANDO, envia a mensagem a fila e responde 202 com o id', async () => {
  const fakes = criarFakes();
  const handler = criarHandlerSolicitar({
    env: ENV,
    clientesAws: fakes.clientesAws,
    agora: () => new Date('2026-11-16T20:40:00.000Z'),
    gerarRelatorioId: () => ID_FIXO,
  });

  const res = await handler(eventoPost({ mes: '2026-10', departamento: 'Vendas', formato: 'CSV' }));
  const corpo = JSON.parse(res.body);

  assert.equal(res.statusCode, 202);
  assert.equal(corpo.id, ID_FIXO);
  assert.equal(corpo.status, 'PROCESSANDO');
  assert.equal(corpo.consulta, '/relatorios/2026-11-16T20%3A40%3A00Z%23a1b2');
  assert.deepEqual(fakes.ordem, ['dynamo.put', 'sqs.send'], 'grava no banco antes de enfileirar');

  const item = fakes.tabela.get(`gestor-042|${ID_FIXO}`);
  assert.equal(item.status, 'PROCESSANDO');
  assert.equal(item.criadoEm, '2026-11-16T20:40:00.000Z');

  // Mesma mensagem combinada na Etapa 1 (fixtures/mensagem-sqs-exemplo.json).
  const esperado = JSON.parse(await readFile(path.join(RAIZ, 'fixtures/mensagem-sqs-exemplo.json'), 'utf8'));
  assert.deepEqual(fakes.fila[0], esperado);
});

test('POST com mes invalido: responde 400 e nenhum pedido entra no banco nem na fila', async () => {
  for (const corpo of [
    { mes: '2026-13', departamento: 'vendas', formato: 'csv' },
    { mes: 'outubro', departamento: 'vendas', formato: 'csv' },
    { mes: '2026-10', departamento: '', formato: 'csv' },
    { mes: '2026-10', departamento: 'vendas', formato: 'xlsx' },
  ]) {
    const fakes = criarFakes();
    const handler = criarHandlerSolicitar({ env: ENV, clientesAws: fakes.clientesAws });
    const res = await handler(eventoPost(corpo));
    assert.equal(res.statusCode, 400, JSON.stringify(corpo));
    assert.equal(fakes.ordem.length, 0);
    assert.equal(fakes.fila.length, 0);
  }
});

test('POST sem gestor ou com JSON quebrado: 401 e 400', async () => {
  const fakes = criarFakes();
  const handler = criarHandlerSolicitar({ env: ENV, clientesAws: fakes.clientesAws });

  const semGestor = await handler(eventoPost({ mes: '2026-10', departamento: 'vendas', formato: 'csv' }, null));
  assert.equal(semGestor.statusCode, 401);

  const jsonQuebrado = await handler(eventoPost('{mes: 2026-10'));
  assert.equal(jsonQuebrado.statusCode, 400);
  assert.equal(fakes.ordem.length, 0);
});

test('POST com a SQS fora do ar: marca o pedido como ERRO e responde 503', async () => {
  const fakes = criarFakes({ falharFila: true });
  const handler = criarHandlerSolicitar({
    env: ENV,
    clientesAws: fakes.clientesAws,
    gerarRelatorioId: () => ID_FIXO,
  });
  const res = await handler(eventoPost({ mes: '2026-10', departamento: 'vendas', formato: 'pdf' }));
  assert.equal(res.statusCode, 503);
  assert.deepEqual(fakes.ordem, ['dynamo.put', 'sqs.send', 'dynamo.erro']);
  assert.equal(fakes.tabela.get(`gestor-042|${ID_FIXO}`).status, 'ERRO');
});

test('GET /relatorios/{id}: PROCESSANDO sem link; CONCLUIDO com link novo; outro gestor recebe 404', async () => {
  const fakes = criarFakes();
  const solicitar = criarHandlerSolicitar({ env: ENV, clientesAws: fakes.clientesAws, gerarRelatorioId: () => ID_FIXO });
  const consultar = criarHandlerConsultar({
    env: ENV,
    clientesAws: fakes.clientesAws,
    agora: () => new Date('2026-11-16T21:00:00.000Z'),
  });
  await solicitar(eventoPost({ mes: '2026-10', departamento: 'vendas', formato: 'csv' }));

  // O id chega na URL com ':' e '#' codificados (%3A e %23).
  const eventoGet = (gestorId) => ({
    httpMethod: 'GET',
    headers: { 'x-gestor-id': gestorId },
    pathParameters: { id: encodeURIComponent(ID_FIXO) },
  });

  let res = await consultar(eventoGet('gestor-042'));
  let corpo = JSON.parse(res.body);
  assert.equal(res.statusCode, 200);
  assert.equal(corpo.status, 'PROCESSANDO');
  assert.equal(corpo.link, undefined);

  // A geradora conclui o pedido.
  Object.assign(fakes.tabela.get(`gestor-042|${ID_FIXO}`), {
    status: 'CONCLUIDO',
    arquivoS3: `relatorios/${ID_FIXO}.csv`,
    concluidoEm: '2026-11-16T20:41:00.000Z',
  });

  res = await consultar(eventoGet('gestor-042'));
  corpo = JSON.parse(res.body);
  assert.equal(corpo.status, 'CONCLUIDO');
  assert.match(corpo.link, /X-Amz-Expires=3600/);
  assert.equal(corpo.linkExpiraEm, '2026-11-16T22:00:00.000Z');

  res = await consultar(eventoGet('gestor-999'));
  assert.equal(res.statusCode, 404);
});

test('GET /relatorios: historico do gestor do mais novo para o mais antigo', async () => {
  const fakes = criarFakes();
  const ids = ['2026-11-16T20:40:00Z#aaaa', '2026-11-17T09:00:00Z#bbbb'];
  const solicitar = criarHandlerSolicitar({ env: ENV, clientesAws: fakes.clientesAws, gerarRelatorioId: () => ids.shift() });
  await solicitar(eventoPost({ mes: '2026-10', departamento: 'vendas', formato: 'csv' }));
  await solicitar(eventoPost({ mes: '2026-09', departamento: 'vendas', formato: 'pdf' }));
  await solicitar(eventoPost({ mes: '2026-10', departamento: 'vendas', formato: 'csv' }, 'gestor-777'));

  const consultar = criarHandlerConsultar({ env: ENV, clientesAws: fakes.clientesAws });
  const res = await consultar({ httpMethod: 'GET', headers: { 'X-Gestor-Id': 'gestor-042' } });
  const corpo = JSON.parse(res.body);

  assert.equal(res.statusCode, 200);
  assert.equal(corpo.total, 2);
  assert.deepEqual(corpo.pedidos.map((p) => p.id), ['2026-11-17T09:00:00Z#bbbb', '2026-11-16T20:40:00Z#aaaa']);

  const limiteRuim = await consultar({
    httpMethod: 'GET',
    headers: { 'X-Gestor-Id': 'gestor-042' },
    queryStringParameters: { limite: '500' },
  });
  assert.equal(limiteRuim.statusCode, 400);
});

test('Contrato da Etapa 1: a mensagem da solicitacao e aceita e processada pela geradora', async () => {
  const fakes = criarFakes();
  const solicitar = criarHandlerSolicitar({ env: ENV, clientesAws: fakes.clientesAws, gerarRelatorioId: () => ID_FIXO });
  await solicitar(eventoPost({ mes: '2026-10', departamento: 'vendas', formato: 'csv' }));

  const mensagem = fakes.fila[0];
  assert.doesNotThrow(() => validarMensagem(mensagem));

  const enviadosS3 = [];
  const geradora = criarHandlerGeradora({
    env: { ...ENV, SNS_TOPIC_ARN: 'arn:aws:sns:sa-east-1:000000000000:relatorios-prontos' },
    agora: () => '2026-11-16T20:41:00.000Z',
    clientesAws: {
      async salvarObjetoS3(p) { enviadosS3.push(p); },
      async atualizarRelatorioConcluido() {},
      async gerarLinkTemporarioS3() { return 'http://link'; },
      async publicarNotificacaoSns() {},
    },
  });
  const saida = await geradora({ Records: [{ body: JSON.stringify(mensagem) }] });

  assert.equal(saida.resultados[0].relatorioId, ID_FIXO);
  assert.equal(saida.resultados[0].totalRegistros, 1);
  assert.match(enviadosS3[0].body.toString('utf8'), /VND-001/);
});

test('Utilitarios: id no formato combinado, gestor pelo autorizador e id decodificado', () => {
  const id = gerarRelatorioId(new Date('2026-11-16T20:40:00.123Z'), () => 'a1b2c3d4');
  assert.equal(id, '2026-11-16T20:40:00Z#a1b2c3d4');

  assert.equal(obterGestorId({ requestContext: { authorizer: { gestorId: 'gestor-1' } }, headers: { 'X-Gestor-Id': 'outro' } }), 'gestor-1');
  assert.equal(obterGestorId({ headers: {} }, { PERMITIR_GESTOR_TESTE: 'true', GESTOR_TESTE_ID: 'gestor-042' }), 'gestor-042');
  assert.throws(() => obterGestorId({ headers: {} }, { GESTOR_TESTE_ID: 'gestor-042' }));

  assert.equal(lerIdDoCaminho({ pathParameters: { id: '2026-11-16T20%3A40%3A00Z%23a1b2' } }), ID_FIXO);
  assert.equal(lerIdDoCaminho({ pathParameters: { id: ID_FIXO } }), ID_FIXO);

  assert.deepEqual(validarPedido({ mes: '2026-10', departamento: ' Vendas ', formato: 'PDF' }), {
    filtros: { mes: '2026-10', departamento: 'vendas' },
    formato: 'pdf',
  });
});
