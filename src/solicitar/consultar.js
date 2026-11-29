import { criarClientesSolicitar } from './awsClients.js';
import { ErroHttp, lerIdDoCaminho, obterGestorId, resposta, respostaDeErro } from './http.js';

// Lambda de consulta, com papel IAM próprio (somente leitura no DynamoDB e
// s3:GetObject em relatorios/*). Atende duas rotas:
//   GET /relatorios/{id}  -> status de um pedido; se CONCLUIDO, gera um link novo na hora
//   GET /relatorios       -> histórico do gestor, do mais novo para o mais antigo
// A chave de partição é sempre o gestor da requisição, então um gestor
// nunca enxerga pedido de outro (o resultado é 404).

const LIMITE_PADRAO = 20;
const LIMITE_MAXIMO = 50;

function resumirPedido(item) {
  return {
    id: item.relatorioId,
    status: item.status,
    filtros: item.filtros,
    formato: item.formato,
    criadoEm: item.criadoEm,
    concluidoEm: item.concluidoEm ?? null,
    arquivoS3: item.arquivoS3 ?? null,
    ...(item.motivoErro ? { motivoErro: item.motivoErro } : {}),
  };
}

function lerLimite(event) {
  const bruto = event?.queryStringParameters?.limite;
  if (bruto === undefined || bruto === null || bruto === '') return LIMITE_PADRAO;
  const n = Number(bruto);
  if (!Number.isInteger(n) || n < 1 || n > LIMITE_MAXIMO) {
    throw new ErroHttp(400, `Parametro "limite" deve ser um inteiro entre 1 e ${LIMITE_MAXIMO}.`);
  }
  return n;
}

function lerCursor(event, gestorId) {
  const bruto = event?.queryStringParameters?.proximo;
  if (!bruto) return null;
  try {
    const chave = JSON.parse(Buffer.from(bruto, 'base64url').toString('utf8'));
    // O cursor só vale para o próprio gestor.
    if (chave.gestorId !== gestorId || typeof chave.relatorioId !== 'string') throw new Error('cursor');
    return { gestorId: chave.gestorId, relatorioId: chave.relatorioId };
  } catch {
    throw new ErroHttp(400, 'Parametro "proximo" invalido.');
  }
}

export function criarHandlerConsultar(dependencias = {}) {
  let clientes = dependencias.clientesAws || null;

  return async function handlerConsultar(event) {
    const env = dependencias.env || process.env;
    const tableName = env.DYNAMODB_TABLE_RELATORIOS || 'Relatorios';
    const bucket = env.S3_BUCKET_RELATORIOS || 'gerador-relatorios-local';
    const expiresIn = Number(env.PRESIGNED_URL_EXPIRES_SECONDS || 3600);
    const agora = dependencias.agora || (() => new Date());

    try {
      const gestorId = obterGestorId(event, env);
      if (!clientes) {
        clientes = await criarClientesSolicitar(env);
      }

      const temId = event?.pathParameters?.id !== undefined && event?.pathParameters?.id !== null;

      if (!temId) {
        const limite = lerLimite(event);
        const inicio = lerCursor(event, gestorId);
        const { itens, proximo } = await clientes.listarHistorico({ tableName, gestorId, limite, inicio });
        return resposta(200, {
          gestorId,
          total: itens.length,
          pedidos: itens.map(resumirPedido),
          proximo: proximo ? Buffer.from(JSON.stringify(proximo)).toString('base64url') : null,
        });
      }

      const relatorioId = lerIdDoCaminho(event);
      const item = await clientes.buscarPedido({ tableName, gestorId, relatorioId });
      if (!item) {
        throw new ErroHttp(404, 'Relatorio nao encontrado para este gestor.');
      }

      const corpo = resumirPedido(item);

      if (item.status === 'CONCLUIDO' && item.arquivoS3) {
        // Link novo a cada consulta: o banco guarda o caminho, nunca o link.
        corpo.link = await clientes.gerarLinkTemporario({ bucket, key: item.arquivoS3, expiresIn });
        corpo.linkExpiraEm = new Date(agora().getTime() + expiresIn * 1000).toISOString();
      }

      return resposta(200, corpo);
    } catch (erro) {
      return respostaDeErro(erro);
    }
  };
}

export const handler = criarHandlerConsultar();
