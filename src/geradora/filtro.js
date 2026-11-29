import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CAMINHO_PADRAO_VENDAS = path.resolve(__dirname, '../../fixtures/vendas.json');
const REGEX_MES = /^\d{4}-(0[1-9]|1[0-2])$/;

export function validarFiltros(filtros) {
  if (!filtros || typeof filtros !== 'object') {
    throw new Error('Filtros invalidos: esperado objeto com mes e departamento.');
  }

  const mes = String(filtros.mes ?? '').trim();
  const departamento = String(filtros.departamento ?? '').trim();

  if (!REGEX_MES.test(mes)) {
    throw new Error(`Mes invalido: "${mes}". Use o formato YYYY-MM (ex.: 2026-10).`);
  }

  if (!departamento) {
    throw new Error('Departamento invalido: informe um departamento nao vazio.');
  }

  return {
    mes,
    departamento: departamento.toLowerCase(),
  };
}

export async function carregarVendas(caminhoArquivo = process.env.VENDAS_FIXTURE_PATH || CAMINHO_PADRAO_VENDAS) {
  const caminhoResolvido = path.isAbsolute(caminhoArquivo)
    ? caminhoArquivo
    : path.resolve(process.cwd(), caminhoArquivo);

  const conteudo = await readFile(caminhoResolvido, 'utf8');
  const dados = JSON.parse(conteudo);
  const lista = Array.isArray(dados) ? dados : dados.vendas;

  if (!Array.isArray(lista)) {
    throw new Error(`Arquivo de vendas invalido em ${caminhoResolvido}: lista "vendas" nao encontrada.`);
  }

  return lista;
}

export function filtrarVendas(vendas, filtros) {
  if (!Array.isArray(vendas)) {
    throw new Error('Base de vendas invalida: esperado um array.');
  }

  const { mes, departamento } = validarFiltros(filtros);

  return vendas.filter((venda) => {
    const mesVenda = String(venda.mes ?? String(venda.data ?? '').slice(0, 7)).trim();
    const depVenda = String(venda.departamento ?? '').trim().toLowerCase();
    return mesVenda === mes && depVenda === departamento;
  });
}

export function resumirVendas(vendas) {
  const valorTotal = vendas.reduce((acc, item) => acc + Number(item.valorTotal ?? 0), 0);
  return {
    totalRegistros: vendas.length,
    valorTotal: Number(valorTotal.toFixed(2)),
  };
}
