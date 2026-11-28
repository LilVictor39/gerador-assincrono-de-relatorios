import { resumirVendas } from './filtro.js';

const COLUNAS_CSV = [
  'vendaId',
  'data',
  'mes',
  'departamento',
  'vendedor',
  'cliente',
  'produto',
  'quantidade',
  'valorUnitario',
  'valorTotal',
];

function escaparCelulaCsv(valor) {
  const texto = valor === null || valor === undefined ? '' : String(valor);
  if (/[",\r\n]/.test(texto)) {
    return `"${texto.replace(/"/g, '""')}"`;
  }
  return texto;
}

function formatarMoeda(valor) {
  return Number(valor ?? 0).toFixed(2);
}

export function gerarCsv(vendas) {
  const linhas = [COLUNAS_CSV.join(',')];

  for (const venda of vendas) {
    const linha = [
      venda.vendaId,
      venda.data,
      venda.mes ?? String(venda.data ?? '').slice(0, 7),
      venda.departamento,
      venda.vendedor,
      venda.cliente,
      venda.produto,
      venda.quantidade,
      formatarMoeda(venda.valorUnitario),
      formatarMoeda(venda.valorTotal),
    ].map(escaparCelulaCsv);

    linhas.push(linha.join(','));
  }

  return Buffer.from(`${linhas.join('\n')}\n`, 'utf8');
}

function sanitizarTextoPdf(texto) {
  const normalizado = String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, ' ');

  return normalizado
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function montarPdfDocumento(linhasDeComandos) {
  const conteudoStream = linhasDeComandos.join('\n');
  const tamanhoStream = Buffer.byteLength(conteudoStream, 'latin1');

  const objetos = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${tamanhoStream} >>\nstream\n${conteudoStream}\nendstream\nendobj\n`,
  ];

  const cabecalho = '%PDF-1.4\n';
  const partes = [cabecalho];
  const offsets = [0];
  let byteAtual = Buffer.byteLength(cabecalho, 'latin1');

  for (const obj of objetos) {
    offsets.push(byteAtual);
    partes.push(obj);
    byteAtual += Buffer.byteLength(obj, 'latin1');
  }

  const inicioXref = byteAtual;
  let xref = `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${inicioXref}\n%%EOF\n`;
  partes.push(xref, trailer);

  return Buffer.from(partes.join(''), 'latin1');
}

export function gerarPdf(vendas, metadados = {}) {
  const resumo = resumirVendas(vendas);
  const comandos = [];

  const escreverLinha = (texto, x, y, fonte = 'F1', tamanho = 10) => {
    comandos.push(`BT /${fonte} ${tamanho} Tf ${x} ${y} Td (${sanitizarTextoPdf(texto)}) Tj ET`);
  };

  let y = 800;
  escreverLinha('Fechamento Mensal de Vendas', 50, y, 'F2', 16);
  y -= 24;
  escreverLinha(`Relatorio ID: ${metadados.relatorioId ?? 'local'}`, 50, y, 'F1', 10);
  y -= 15;
  escreverLinha(`Gestor: ${metadados.gestorId ?? 'gestor-teste'}`, 50, y, 'F1', 10);
  y -= 15;
  escreverLinha(
    `Filtros: mes=${metadados.filtros?.mes ?? '-'} | departamento=${metadados.filtros?.departamento ?? '-'}`,
    50,
    y,
    'F1',
    10,
  );
  y -= 15;
  escreverLinha(`Gerado em: ${metadados.geradoEm ?? new Date().toISOString()}`, 50, y, 'F1', 10);

  y -= 20;
  comandos.push(`50 ${y} m 545 ${y} l S`);
  y -= 18;

  escreverLinha('ID | Data | Vendedor | Cliente | Produto | Qtd | Total (BRL)', 50, y, 'F2', 9);
  y -= 14;

  if (vendas.length === 0) {
    escreverLinha('Nenhuma venda encontrada para os filtros informados.', 50, y, 'F1', 10);
    y -= 16;
  } else {
    for (const venda of vendas) {
      const linha = [
        venda.vendaId,
        venda.data,
        venda.vendedor,
        venda.cliente,
        venda.produto,
        `x${venda.quantidade}`,
        `R$ ${formatarMoeda(venda.valorTotal)}`,
      ].join(' | ');
      escreverLinha(linha, 50, y, 'F1', 9);
      y -= 14;
    }
  }

  y -= 8;
  comandos.push(`50 ${y} m 545 ${y} l S`);
  y -= 18;
  escreverLinha(
    `Total de registros: ${resumo.totalRegistros} | Valor total: R$ ${formatarMoeda(resumo.valorTotal)}`,
    50,
    y,
    'F2',
    11,
  );

  return montarPdfDocumento(comandos);
}

export function gerarArquivoRelatorio(formato, vendas, metadados = {}) {
  const formatoNormalizado = String(formato ?? '').trim().toLowerCase();

  if (formatoNormalizado === 'csv') {
    return {
      extensao: 'csv',
      contentType: 'text/csv; charset=utf-8',
      buffer: gerarCsv(vendas),
    };
  }

  if (formatoNormalizado === 'pdf') {
    return {
      extensao: 'pdf',
      contentType: 'application/pdf',
      buffer: gerarPdf(vendas, metadados),
    };
  }

  throw new Error(`Formato nao suportado: "${formato}". Use "csv" ou "pdf".`);
}
