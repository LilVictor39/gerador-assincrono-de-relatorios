import { criarClientesSolicitar } from './awsClients.js';
import { lerCorpoJson, obterGestorId, resposta, respostaDeErro } from './http.js';
import { gerarRelatorioId, montarMensagemSqs, validarPedido } from './validacao.js';

// Lambda de solicitação: POST /relatorios/solicitar
// 1. identifica o gestor; 2. valida mês, departamento e formato;
// 3. grava o pedido no DynamoDB como PROCESSANDO; 4. envia a mensagem à SQS;
// 5. responde 202 na hora, sem esperar a geração.
// Se a validação falhar, nada é gravado e nada entra na fila.
export function criarHandlerSolicitar(dependencias = {}) {
  let clientes = dependencias.clientesAws || null;

  return async function handlerSolicitar(event) {
    const env = dependencias.env || process.env;
    const tableName = env.DYNAMODB_TABLE_RELATORIOS || 'Relatorios';
    const queueUrl = env.SQS_QUEUE_URL;
    const agora = dependencias.agora || (() => new Date());
    const novoId = dependencias.gerarRelatorioId || gerarRelatorioId;

    try {
      const gestorId = obterGestorId(event, env);
      const { filtros, formato } = validarPedido(lerCorpoJson(event));

      if (!queueUrl) {
        throw new Error('Variavel SQS_QUEUE_URL nao configurada.');
      }
      if (!clientes) {
        clientes = await criarClientesSolicitar(env);
      }

      const instante = agora();
      const relatorioId = novoId(instante);
      const criadoEm = instante.toISOString();

      await clientes.registrarPedido({
        tableName,
        item: { gestorId, relatorioId, filtros, formato, status: 'PROCESSANDO', criadoEm },
      });

      try {
        await clientes.enviarParaFila({
          queueUrl,
          mensagem: montarMensagemSqs({ gestorId, relatorioId, filtros, formato }),
        });
      } catch (erroFila) {
        // O pedido foi gravado, mas não entrou na fila: marca ERRO para não ficar
        // "PROCESSANDO" para sempre no histórico do gestor.
        console.error('Falha ao enviar para a SQS:', erroFila);
        await clientes
          .marcarErro({
            tableName,
            gestorId,
            relatorioId,
            motivo: 'Falha ao enfileirar o pedido.',
            atualizadoEm: new Date().toISOString(),
          })
          .catch((erroUpdate) => console.error('Falha ao marcar ERRO:', erroUpdate));
        return resposta(503, { erro: 'Nao foi possivel enfileirar o pedido. Tente novamente.', id: relatorioId });
      }

      console.log(JSON.stringify({ evento: 'pedido_enfileirado', gestorId, relatorioId, filtros, formato }));

      return resposta(202, {
        id: relatorioId,
        status: 'PROCESSANDO',
        mensagem: 'Relatorio em geracao. Voce recebera o link por e-mail.',
        consulta: `/relatorios/${encodeURIComponent(relatorioId)}`,
      });
    } catch (erro) {
      return respostaDeErro(erro);
    }
  };
}

export const handler = criarHandlerSolicitar();
