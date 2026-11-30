// Ensaio do stage local. O consumidor usa o gatilho SQS durante todo o teste.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { setTimeout as aguardar } from 'node:timers/promises';

const api = process.argv[2];
if (!api || new URL(api).hostname !== 'localhost') {
  throw new Error('Passe a UrlApi local exibida pelo provisionamento.');
}
const gestor = process.env.GESTOR_TESTE_ID || 'gestor-042';
const email = process.env.GESTOR_TESTE_EMAIL || 'gestor-042@exemplo.local';
const headers = { 'X-Gestor-Id': gestor };

function aws(...args) {
  return execFileSync('docker', ['compose', 'exec', '-T', 'localstack', 'awslocal', ...args],
    { encoding: 'utf8', timeout: 45_000 }).trim();
}

async function esperar(descricao, verificar, limiteMs = 180_000) {
  const fim = Date.now() + limiteMs;
  do {
    const resultado = await verificar();
    if (resultado) return resultado;
    await aguardar(1500);
  } while (Date.now() < fim);
  throw new Error('Tempo esgotado: ' + descricao);
}

const gatilhos = JSON.parse(aws('lambda', 'list-event-source-mappings', '--function-name',
  'relatorios-app-geradora', '--output', 'json')).EventSourceMappings;
assert.equal(gatilhos.length, 1);
const uuid = gatilhos[0].UUID;
function estado() {
  return aws('lambda', 'get-event-source-mapping', '--uuid', uuid, '--query', 'State', '--output', 'text');
}
async function ativar(ativo) {
  aws('lambda', 'update-event-source-mapping', '--uuid', uuid, ativo ? '--enabled' : '--no-enabled');
  await esperar('alterar o gatilho', () => estado() === (ativo ? 'Enabled' : 'Disabled'));
}
async function get(caminho) {
  const res = await fetch(api + caminho, { headers });
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
}

function solicitar(formato) {
  const corpo = JSON.stringify({ mes: '2026-10', departamento: 'vendas', formato });
  const resposta = execFileSync('curl', ['--silent', '--show-error', '--max-time', '90',
    '-X', 'POST', api + '/relatorios/solicitar', '-H', 'Content-Type: application/json',
    '-H', 'X-Gestor-Id: ' + gestor, '-d', corpo, '-w', '\\n%{http_code}'], { encoding: 'utf8' });
  const quebra = resposta.lastIndexOf('\n');
  assert.equal(resposta.slice(quebra + 1), '202', resposta);
  const pedido = JSON.parse(resposta.slice(0, quebra));
  assert.equal(pedido.status, 'PROCESSANDO');
  console.log('POST /relatorios/solicitar → HTTP 202', formato, pedido.id);
  return { ...pedido, formato };
}

const pedidos = [];
assert.equal(estado(), 'Enabled', 'Inicie o ensaio com a geradora habilitada.');
try {
  await ativar(false);
  for (const formato of ['csv', 'pdf']) {
    const pedido = solicitar(formato);
    const detalhe = await get(pedido.consulta);
    assert.equal(detalhe.id, pedido.id);
    assert.equal(detalhe.status, 'PROCESSANDO');
    assert.equal(detalhe.link, undefined);
    console.log('Geradora pausada. GET por ID → PROCESSANDO, sem link:', detalhe.id);
    pedidos.push(pedido);
    // O projeto usa segundos na chave de ordenação. Separa os dois instantes.
    await aguardar(1100);
  }
} finally {
  await ativar(true);
}

for (const pedido of pedidos) {
  const primeiro = await esperar(pedido.id, async () => {
    const res = await get(pedido.consulta);
    if (res.status === 'CONCLUIDO') return res;
    assert.equal(res.status, 'PROCESSANDO', JSON.stringify(res));
  });
  await aguardar(1100); // A assinatura S3 usa precisão de um segundo.
  const renovado = await get(pedido.consulta);
  assert.ok(primeiro.link && renovado.link && primeiro.link !== renovado.link);
  const download = await fetch(renovado.link);
  assert.equal(download.status, 200);
  const bytes = Buffer.from(await download.arrayBuffer());
  const arquivo = bytes.toString('latin1');
  assert.match(arquivo, /VND-001/);
  assert.doesNotMatch(arquivo, /VND-002|VND-003/);
  if (pedido.formato === 'pdf') assert.ok(arquivo.startsWith('%PDF'));
  const outro = await fetch(api + pedido.consulta, { headers: { 'X-Gestor-Id': 'outro-gestor' } });
  assert.equal(outro.status, 404);
  console.log(pedido.formato.toUpperCase(), 'CONCLUIDO. Link renovado e aberto → HTTP 200. Venda VND-001.');
  await esperar('e-mail no emulador', async () => {
    const caixa = await fetch(new URL('/_aws/ses', api));
    if (!caixa.ok) return false;
    const mensagens = (await caixa.json()).messages.filter(m => m.Body?.text_part?.includes(pedido.id));
    if (!mensagens.length) return false;
    for (const m of mensagens) assert.deepEqual(m.Destination.ToAddresses, [email]);
    return true;
  });
  console.log('E-mail encontrado na caixa do emulador:', email, pedido.id);
  if (pedido.formato === 'pdf' && process.env.PDF_DEMO_JSON) {
    await writeFile(process.env.PDF_DEMO_JSON, JSON.stringify({
      id: pedido.id, pdf: bytes.toString('base64'),
    }), { mode: 0o600 });
  }
}
const historico = await get('/relatorios?limite=50');
const ids = pedidos.map(p => p.id).reverse();
assert.deepEqual(historico.pedidos.filter(p => ids.includes(p.id)).map(p => [p.id, p.status]),
  ids.map(id => [id, 'CONCLUIDO']));
console.log('Histórico do gestor, mais recente primeiro:', ids.join(', '));
