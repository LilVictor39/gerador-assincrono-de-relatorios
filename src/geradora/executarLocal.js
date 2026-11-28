import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { carregarVendas, filtrarVendas, resumirVendas } from './filtro.js';
import { gerarArquivoRelatorio } from './formatadores.js';
import { montarChaveS3, validarMensagem } from './handler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ_PROJETO = path.resolve(__dirname, '../..');
const PASTA_SAIDA = path.join(RAIZ_PROJETO, 'output');
const CAMINHO_MENSAGEM = path.join(RAIZ_PROJETO, 'fixtures', 'mensagem-sqs-exemplo.json');

function sanitizarNomeArquivoLocal(nome) {
  return nome.replace(/[<>:"/\\|?*]/g, '-');
}

async function executar() {
  const mensagemBruta = JSON.parse(await readFile(CAMINHO_MENSAGEM, 'utf8'));
  const pedidoBase = validarMensagem(mensagemBruta);
  const todasVendas = await carregarVendas();
  const vendasFiltradas = filtrarVendas(todasVendas, pedidoBase.filtros);
  const resumo = resumirVendas(vendasFiltradas);

  await mkdir(PASTA_SAIDA, { recursive: true });

  console.log('=== Validacao Local - Frente Gabriel Alves (Etapas 1 e 2) ===');
  console.log(`Gestor: ${pedidoBase.gestorId}`);
  console.log(`Relatorio ID: ${pedidoBase.relatorioId}`);
  console.log(`Filtros: mes=${pedidoBase.filtros.mes}, departamento=${pedidoBase.filtros.departamento}`);
  console.log(`Vendas na base: ${todasVendas.length} | Vendas selecionadas: ${resumo.totalRegistros}`);
  console.log(`IDs selecionados: ${vendasFiltradas.map((v) => v.vendaId).join(', ')}`);
  console.log(`Valor total filtrado: R$ ${resumo.valorTotal.toFixed(2)}`);

  for (const formato of ['csv', 'pdf']) {
    const gerado = gerarArquivoRelatorio(formato, vendasFiltradas, {
      gestorId: pedidoBase.gestorId,
      relatorioId: pedidoBase.relatorioId,
      filtros: pedidoBase.filtros,
      geradoEm: new Date().toISOString(),
    });

    const chaveS3 = montarChaveS3(pedidoBase.relatorioId, gerado.extensao);
    const nomeArquivoLocal = sanitizarNomeArquivoLocal(`${pedidoBase.relatorioId}.${gerado.extensao}`);
    const caminhoLocal = path.join(PASTA_SAIDA, nomeArquivoLocal);

    await writeFile(caminhoLocal, gerado.buffer);
    console.log(`- [${formato.toUpperCase()}] Chave S3 prevista: ${chaveS3}`);
    console.log(`  Arquivo local gerado: ${path.relative(RAIZ_PROJETO, caminhoLocal)} (${gerado.buffer.length} bytes)`);
  }
}

executar().catch((erro) => {
  console.error('Erro na execucao local da geradora:', erro);
  process.exitCode = 1;
});
