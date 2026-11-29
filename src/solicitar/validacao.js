import { randomBytes } from 'node:crypto';
import { validarFiltros } from '../geradora/filtro.js';
import { ErroHttp } from './http.js';

const FORMATOS = ['csv', 'pdf'];

// Valida o corpo de POST /relatorios/solicitar.
// Reaproveita validarFiltros da geradora, assim a API e a geradora aceitam
// exatamente os mesmos valores de mês e departamento.
export function validarPedido(corpo) {
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) {
    throw new ErroHttp(400, 'Corpo invalido: envie {"mes", "departamento", "formato"}.');
  }

  let filtros;
  try {
    filtros = validarFiltros({ mes: corpo.mes, departamento: corpo.departamento });
  } catch (erro) {
    throw new ErroHttp(400, erro.message);
  }

  const formato = String(corpo.formato ?? '').trim().toLowerCase();
  if (!FORMATOS.includes(formato)) {
    throw new ErroHttp(400, `Formato invalido: "${corpo.formato ?? ''}". Use "csv" ou "pdf".`);
  }

  return { filtros, formato };
}

// Formato combinado na Etapa 1: data/hora UTC sem milissegundos + '#' + sufixo aleatório.
// Ex.: 2026-11-16T20:40:00Z#a1b2c3d4. Como começa pela data, ordenar pela chave de
// ordenação já devolve o histórico em ordem cronológica.
export function gerarRelatorioId(agora = new Date(), aleatorio = () => randomBytes(4).toString('hex')) {
  const instante = agora.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return `${instante}#${aleatorio()}`;
}

// Mensagem enviada à SQS: mesmo formato de fixtures/mensagem-sqs-exemplo.json,
// que a geradora valida em validarMensagem().
export function montarMensagemSqs({ gestorId, relatorioId, filtros, formato }) {
  return {
    gestorId,
    relatorioId,
    filtros: { mes: filtros.mes, departamento: filtros.departamento },
    formato,
  };
}
