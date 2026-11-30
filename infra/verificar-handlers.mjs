// Executado por teste_integracao.py em uma instância Moto descartável.
import assert from 'node:assert/strict';
import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand, SendMessageCommand } from '@aws-sdk/client-sqs';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { criarConfigAws } from '../src/geradora/awsClients.js';
import { handler as solicitar } from '../src/solicitar/handler.js';
import { handler as consultar } from '../src/solicitar/consultar.js';
import { handler as gerar } from '../src/geradora/handler.js';
import { handler as arquivar } from '../src/falhas/handler.js';

const env = process.env;
assert.equal(new URL(env.AWS_ENDPOINT_URL).hostname, '127.0.0.1');
const { configBase, s3Config } = criarConfigAws();
const sqs = new SQSClient(configBase);
const s3 = new S3Client(s3Config);
const headers = { 'X-Gestor-Id': 'gestor-042' };
async function receber(url) {
  const res = await sqs.send(new ReceiveMessageCommand({ QueueUrl: url, VisibilityTimeout: 0 }));
  return res.Messages?.[0];
}
function confirmar(url, msg) {
  return sqs.send(new DeleteMessageCommand({ QueueUrl: url, ReceiptHandle: msg.ReceiptHandle }));
}
function evento(msg) {
  return { Records: [{ messageId: msg.MessageId, body: msg.Body }] };
}
async function pedir(formato) {
  const res = await solicitar({ headers, body: JSON.stringify({ mes: '2026-10', departamento: 'vendas', formato }) });
  assert.equal(res.statusCode, 202, res.body);
  return JSON.parse(res.body).id;
}
async function detalhe(id) {
  const res = await consultar({ headers, pathParameters: { id: encodeURIComponent(id) } });
  assert.equal(res.statusCode, 200, res.body);
  return JSON.parse(res.body);
}

// Substitui só a tarefa de um pedido de teste por uma mensagem com formato inválido.
const idFalho = await pedir('csv');
const original = await receber(env.SQS_QUEUE_URL);
await confirmar(env.SQS_QUEUE_URL, original);
const invalida = JSON.stringify({ ...JSON.parse(original.Body), formato: 'invalido' });
await sqs.send(new SendMessageCommand({ QueueUrl: env.SQS_QUEUE_URL, MessageBody: invalida }));
for (let i = 0; i < 3; i++) {
  const msg = await receber(env.SQS_QUEUE_URL);
  await assert.rejects(gerar(evento(msg)), /Formato invalido/);
}
assert.equal(await receber(env.SQS_QUEUE_URL), undefined);
const falha = await receber(env.DLQ_URL);
await arquivar(evento(falha));
await arquivar(evento(falha)); // Reentrega da DLQ.
await confirmar(env.DLQ_URL, falha);
assert.equal((await detalhe(idFalho)).status, 'ERRO');
const arquivoFalha = await s3.send(new GetObjectCommand({
  Bucket: env.S3_BUCKET_RELATORIOS, Key: `falhas/${falha.MessageId}.json`,
}));
assert.equal(await arquivoFalha.Body.transformToString(), invalida);
console.log('Três tentativas, DLQ, mensagem arquivada e pedido em ERRO.');

for (const formato of ['csv', 'pdf']) {
  const id = await pedir(formato);
  assert.equal((await detalhe(id)).status, 'PROCESSANDO');
  const msg = await receber(env.SQS_QUEUE_URL);
  await gerar(evento(msg));
  await confirmar(env.SQS_QUEUE_URL, msg);
  const pedido = await detalhe(id);
  assert.equal(pedido.status, 'CONCLUIDO');
  const download = await fetch(pedido.link);
  assert.equal(download.status, 200);
  const arquivo = Buffer.from(await download.arrayBuffer()).toString('latin1');
  assert.match(arquivo, /VND-001/);
  assert.doesNotMatch(arquivo, /VND-002|VND-003/);
  if (formato === 'pdf') assert.ok(arquivo.startsWith('%PDF'));
  const aviso = await receber(env.AVISOS_GESTOR);
  assert.ok(JSON.parse(aviso.Body).Message.includes(id));
  await confirmar(env.AVISOS_GESTOR, aviso);
  assert.equal(await receber(env.AVISOS_OUTRO), undefined);
  const historico = await consultar({ headers });
  assert.ok(JSON.parse(historico.body).pedidos.some(item => item.id === id));
  console.log(formato.toUpperCase(), 'concluído, download e filtro SNS conferidos.');
}
