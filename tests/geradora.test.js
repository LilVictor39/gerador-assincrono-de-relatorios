import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { carregarVendas, filtrarVendas, resumirVendas } from '../src/geradora/filtro.js';
import { gerarArquivoRelatorio } from '../src/geradora/formatadores.js';
import { criarConfigAws } from '../src/geradora/awsClients.js';
import { criarHandler, montarChaveS3 } from '../src/geradora/handler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..');

test('Etapa 1: fixture contem exatamente 3 vendas e apenas VND-001 entra em 2026-10 / vendas', async () => {
  const vendas = await carregarVendas();
  assert.equal(vendas.length, 3);

  const filtradas = filtrarVendas(vendas, { mes: '2026-10', departamento: 'vendas' });
  assert.equal(filtradas.length, 1);
  assert.equal(filtradas[0].vendaId, 'VND-001');
  assert.equal(filtradas[0].mes, '2026-10');
  assert.equal(filtradas[0].departamento, 'vendas');
  assert.equal(filtradas[0].entraNoFechamentoOutubroVendas, true);

  const resumo = resumirVendas(filtradas);
  assert.deepEqual(resumo, { totalRegistros: 1, valorTotal: 3000 });
});

test('Etapa 1/2: gera CSV e PDF validos com a mesma amostra filtrada', async () => {
  const vendas = await carregarVendas();
  const mensagem = JSON.parse(await readFile(path.join(RAIZ, 'fixtures/mensagem-sqs-exemplo.json'), 'utf8'));
  const filtradas = filtrarVendas(vendas, mensagem.filtros);

  const csv = gerarArquivoRelatorio('csv', filtradas, mensagem);
  assert.equal(csv.contentType, 'text/csv; charset=utf-8');
  const linhasCsv = csv.buffer.toString('utf8').trim().split('\n');
  assert.equal(linhasCsv.length, 2, 'CSV deve conter cabecalho + 1 linha de venda');
  assert.match(linhasCsv[1], /^VND-001,2026-10-15,2026-10,vendas,/);
  assert.doesNotMatch(csv.buffer.toString('utf8'), /VND-002|VND-003/);

  const pdf = gerarArquivoRelatorio('pdf', filtradas, {
    ...mensagem,
    geradoEm: '2026-11-16T20:41:00Z',
  });
  assert.equal(pdf.contentType, 'application/pdf');
  const textoPdf = pdf.buffer.toString('latin1');
  assert.ok(textoPdf.startsWith('%PDF-1.4\n'));
  assert.ok(textoPdf.includes('VND-001'));
  assert.ok(!textoPdf.includes('VND-002'));
  assert.ok(!textoPdf.includes('VND-003'));
  assert.ok(textoPdf.trimEnd().endsWith('%%EOF'));
});

test('Configuracao AWS alterna entre LocalStack (AWS_ENDPOINT_URL) e AWS real em sa-east-1', () => {
  const local = criarConfigAws({
    AWS_REGION: 'sa-east-1',
    AWS_ENDPOINT_URL: 'http://localhost:4566',
  });
  assert.equal(local.region, 'sa-east-1');
  assert.equal(local.endpoint, 'http://localhost:4566');
  assert.equal(local.s3Config.forcePathStyle, true);

  const awsReal = criarConfigAws({
    AWS_REGION: 'sa-east-1',
    AWS_ENDPOINT_URL: '',
  });
  assert.equal(awsReal.region, 'sa-east-1');
  assert.equal(awsReal.endpoint, null);
  assert.equal(awsReal.s3Config.endpoint, undefined);
  assert.equal(awsReal.s3Config.forcePathStyle, undefined);
});

test('Etapa 2: Lambda geradora processa evento SQS para CSV e PDF, salva no S3, atualiza DynamoDB e publica SNS filtrado por gestorId', async () => {
  const mensagemBase = JSON.parse(await readFile(path.join(RAIZ, 'fixtures/mensagem-sqs-exemplo.json'), 'utf8'));

  for (const formato of ['csv', 'pdf']) {
    const chamadas = {
      s3: [],
      dynamo: [],
      presign: [],
      sns: [],
    };

    const handler = criarHandler({
      env: {
        AWS_REGION: 'sa-east-1',
        S3_BUCKET_RELATORIOS: 'gerador-relatorios-local',
        S3_PREFIX_RELATORIOS: 'relatorios/',
        DYNAMODB_TABLE_RELATORIOS: 'Relatorios',
        SNS_TOPIC_ARN: 'arn:aws:sns:sa-east-1:000000000000:relatorios-prontos',
        PRESIGNED_URL_EXPIRES_SECONDS: '3600',
      },
      agora: () => '2026-11-16T20:41:00.000Z',
      clientesAws: {
        async salvarObjetoS3(params) {
          chamadas.s3.push(params);
        },
        async atualizarRelatorioConcluido(params) {
          chamadas.dynamo.push(params);
        },
        async gerarLinkTemporarioS3(params) {
          chamadas.presign.push(params);
          return `http://localhost:4566/${params.bucket}/${encodeURIComponent(params.key)}?X-Amz-Expires=${params.expiresIn}`;
        },
        async publicarNotificacaoSns(params) {
          chamadas.sns.push(params);
        },
      },
    });

    const payload = { ...mensagemBase, formato };
    const resposta = await handler({
      Records: [{ body: JSON.stringify(payload) }],
    });

    const chaveEsperada = montarChaveS3(payload.relatorioId, formato);
    assert.equal(chaveEsperada, `relatorios/2026-11-16T20:40:00Z#a1b2.${formato}`);
    assert.equal(resposta.processados, 1);
    assert.equal(resposta.resultados[0].status, 'CONCLUIDO');
    assert.equal(resposta.resultados[0].arquivoS3, chaveEsperada);

    assert.equal(chamadas.s3.length, 1);
    assert.equal(chamadas.s3[0].bucket, 'gerador-relatorios-local');
    assert.equal(chamadas.s3[0].key, chaveEsperada);
    assert.ok(Buffer.isBuffer(chamadas.s3[0].body));
    assert.ok(chamadas.s3[0].body.length > 0);

    assert.equal(chamadas.dynamo.length, 1);
    assert.deepEqual(chamadas.dynamo[0], {
      tableName: 'Relatorios',
      gestorId: 'gestor-042',
      relatorioId: '2026-11-16T20:40:00Z#a1b2',
      arquivoS3: chaveEsperada,
      concluidoEm: '2026-11-16T20:41:00.000Z',
      status: 'CONCLUIDO',
    });

    assert.equal(chamadas.presign.length, 1);
    assert.equal(chamadas.presign[0].expiresIn, 3600);

    assert.equal(chamadas.sns.length, 1);
    assert.equal(chamadas.sns[0].gestorId, 'gestor-042');
    assert.equal(chamadas.sns[0].topicArn, 'arn:aws:sns:sa-east-1:000000000000:relatorios-prontos');
    assert.match(chamadas.sns[0].message, /Link temporario/);
  }
});
