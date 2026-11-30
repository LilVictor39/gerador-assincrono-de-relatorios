// Utilitários HTTP compartilhados pelas Lambdas de solicitação e consulta
// (integração Lambda proxy do API Gateway).

const CABECALHOS_PADRAO = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type,X-Gestor-Id',
};

export class ErroHttp extends Error {
  constructor(statusCode, mensagem) {
    super(mensagem);
    this.statusCode = statusCode;
  }
}

export function resposta(statusCode, corpo) {
  return {
    statusCode,
    headers: CABECALHOS_PADRAO,
    body: JSON.stringify(corpo),
  };
}

export function respostaDeErro(erro) {
  if (erro instanceof ErroHttp) {
    return resposta(erro.statusCode, { erro: erro.message });
  }
  console.error('Erro inesperado:', erro);
  return resposta(500, { erro: 'Erro interno ao processar a requisicao.' });
}

function lerCabecalho(event, nome) {
  const cabecalhos = event?.headers || {};
  const chave = Object.keys(cabecalhos).find((k) => k.toLowerCase() === nome.toLowerCase());
  return chave ? String(cabecalhos[chave] ?? '').trim() : '';
}

// O gestor vem do contexto da requisição, nesta ordem:
// 1. authorizer do API Gateway (quando houver login de verdade, ex.: Cognito);
// 2. cabeçalho X-Gestor-Id (usado na aula e nos testes);
// 3. GESTOR_TESTE_ID, somente se PERMITIR_GESTOR_TESTE=true.
// Nunca é lido do corpo da requisição, para um gestor não pedir em nome de outro.
export function obterGestorId(event, env = process.env) {
  if (env.EXIGIR_IDENTIDADE_IAM === 'true') {
    const identidade = event?.requestContext?.identity?.userArn;
    if (!identidade) throw new ErroHttp(401, 'Identidade IAM ausente.');
    return identidade;
  }
  const autorizador = event?.requestContext?.authorizer || {};
  const doAutorizador = autorizador.gestorId || autorizador.claims?.['custom:gestorId'] || autorizador.lambda?.gestorId;
  if (doAutorizador) return String(doAutorizador).trim();

  const doCabecalho = lerCabecalho(event, 'x-gestor-id');
  if (doCabecalho) return doCabecalho;

  if (String(env.PERMITIR_GESTOR_TESTE || '').toLowerCase() === 'true' && env.GESTOR_TESTE_ID) {
    return String(env.GESTOR_TESTE_ID).trim();
  }

  throw new ErroHttp(401, 'Gestor nao identificado: envie o cabecalho X-Gestor-Id.');
}

export function lerCorpoJson(event) {
  if (!event || event.body === undefined || event.body === null || event.body === '') {
    throw new ErroHttp(400, 'Corpo da requisicao ausente.');
  }
  if (typeof event.body === 'object') return event.body;

  const texto = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  try {
    return JSON.parse(texto);
  } catch {
    throw new ErroHttp(400, 'Corpo da requisicao nao e um JSON valido.');
  }
}

// O relatorioId contém '#'. Na URL ele chega como %23; dependendo da integração,
// o API Gateway entrega o valor já decodificado ou não. Decodifica só se precisar.
export function lerIdDoCaminho(event) {
  const bruto = String(event?.pathParameters?.id ?? '').trim();
  if (!bruto) throw new ErroHttp(400, 'Informe o id do relatorio na URL.');
  if (!bruto.includes('%')) return bruto;
  try {
    return decodeURIComponent(bruto);
  } catch {
    throw new ErroHttp(400, 'Id do relatorio mal codificado na URL.');
  }
}
