// Demonstração do stage local. Usa as credenciais fictícias do LocalStack.
import assert from 'node:assert/strict';
import { setTimeout as aguardar } from 'node:timers/promises';

const api = process.argv[2];
if (!api || new URL(api).hostname !== 'localhost') {
  throw new Error('Passe a UrlApi local exibida pelo provisionamento.');
}
const headers = { 'X-Gestor-Id': 'gestor-042', 'Content-Type': 'application/json' };
for (const formato of ['csv', 'pdf']) {
  const resposta = await fetch(api + '/relatorios/solicitar', {
    method: 'POST', headers,
    body: JSON.stringify({ mes: '2026-10', departamento: 'vendas', formato }),
  });
  const pedido = await resposta.json();
  assert.equal(resposta.status, 202, JSON.stringify(pedido));
  assert.equal(pedido.status, 'PROCESSANDO');
  console.log('Pedido aceito:', pedido.id);
  let detalhe;
  const limite = Date.now() + 180_000;
  do {
    const consulta = await fetch(api + pedido.consulta, { headers });
    assert.equal(consulta.status, 200);
    detalhe = await consulta.json();
    if (detalhe.status === 'CONCLUIDO') break;
    assert.equal(detalhe.status, 'PROCESSANDO', JSON.stringify(detalhe));
    await aguardar(1500);
  } while (Date.now() < limite);
  assert.equal(detalhe.status, 'CONCLUIDO', JSON.stringify(detalhe));
  const download = await fetch(detalhe.link);
  assert.equal(download.status, 200);
  const arquivo = Buffer.from(await download.arrayBuffer()).toString('latin1');
  assert.match(arquivo, /VND-001/);
  assert.doesNotMatch(arquivo, /VND-002|VND-003/);
  if (formato === 'pdf') assert.ok(arquivo.startsWith('%PDF'));
  const historico = await fetch(api + '/relatorios', { headers });
  assert.equal(historico.status, 200);
  assert.ok((await historico.json()).pedidos.some(item => item.id === pedido.id));
  const outro = await fetch(api + pedido.consulta, { headers: { 'X-Gestor-Id': 'gestor-777' } });
  assert.equal(outro.status, 404);
  console.log(formato.toUpperCase(), 'baixado e conferido no histórico.');
}
