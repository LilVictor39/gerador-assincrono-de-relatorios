import { carregarVendas, filtrarVendas, resumirVendas, validarFiltros } from './filtro.js';
import { gerarArquivoRelatorio } from './formatadores.js';
import { criarClientesAws } from './awsClients.js';

export function montarChaveS3(relatorioId, formato, prefixo = 'relatorios/') {
  const prefixoNormalizado = prefixo.endsWith('/') ? prefixo : `${prefixo}/`;
  const extensao = String(formato).trim().toLowerCase();
  return `${prefixoNormalizado}${relatorioId}.${extensao}`;
}

export function validarMensagem(mensagem) {
  if (!mensagem || typeof mensagem !== 'object') {
    throw new Error('Mensagem SQS invalida: payload ausente.');
  }

  const gestorId = String(mensagem.gestorId ?? '').trim();
  const relatorioId = String(mensagem.relatorioId ?? '').trim();
  const formato = String(mensagem.formato ?? '').trim().toLowerCase();

  if (!gestorId) {
    throw new Error('Campo obrigatorio ausente na mensagem: gestorId.');
  }

  if (!relatorioId) {
    throw new Error('Campo obrigatorio ausente na mensagem: relatorioId.');
  }

  if (formato !== 'csv' && formato !== 'pdf') {
    throw new Error(`Formato invalido: "${formato}". Use "csv" ou "pdf".`);
  }

  const filtros = validarFiltros(mensagem.filtros);

  return {
    gestorId,
    relatorioId,
    filtros,
    formato,
  };
}

export function extrairMensagensDoEvento(event) {
  if (event && Array.isArray(event.Records)) {
    return event.Records.map((record) => {
      if (typeof record.body === 'string') {
        return JSON.parse(record.body);
      }
      return record.body;
    });
  }

  if (event && typeof event === 'object') {
    return [event];
  }

  throw new Error('Evento invalido recebido pela Lambda geradora.');
}

export function criarHandler(dependencias = {}) {
  let clientesEmCache = dependencias.clientesAws || null;

  return async function handlerGeradora(event) {
    const env = dependencias.env || process.env;
    const bucket = env.S3_BUCKET_RELATORIOS || 'gerador-relatorios-local';
    const prefixoS3 = env.S3_PREFIX_RELATORIOS || 'relatorios/';
    const tableName = env.DYNAMODB_TABLE_RELATORIOS || 'Relatorios';
    const topicArn = env.SNS_TOPIC_ARN || 'arn:aws:sns:sa-east-1:000000000000:relatorios-prontos';
    const expiresIn = Number(env.PRESIGNED_URL_EXPIRES_SECONDS || 3600);
    const agora = dependencias.agora || (() => new Date().toISOString());
    const obterVendas = dependencias.carregarVendas || carregarVendas;

    if (!clientesEmCache) {
      clientesEmCache = await criarClientesAws(env);
    }

    const mensagens = extrairMensagensDoEvento(event);
    const resultados = [];

    for (const payloadBruto of mensagens) {
      const pedido = validarMensagem(payloadBruto);
      const todasVendas = await obterVendas();
      const vendasFiltradas = filtrarVendas(todasVendas, pedido.filtros);
      const resumo = resumirVendas(vendasFiltradas);
      const concluidoEm = agora();

      const arquivo = gerarArquivoRelatorio(pedido.formato, vendasFiltradas, {
        gestorId: pedido.gestorId,
        relatorioId: pedido.relatorioId,
        filtros: pedido.filtros,
        geradoEm: concluidoEm,
      });

      const arquivoS3 = montarChaveS3(pedido.relatorioId, arquivo.extensao, prefixoS3);

      await clientesEmCache.salvarObjetoS3({
        bucket,
        key: arquivoS3,
        body: arquivo.buffer,
        contentType: arquivo.contentType,
      });

      await clientesEmCache.atualizarRelatorioConcluido({
        tableName,
        gestorId: pedido.gestorId,
        relatorioId: pedido.relatorioId,
        arquivoS3,
        concluidoEm,
        status: 'CONCLUIDO',
      });

      const linkTemporario = await clientesEmCache.gerarLinkTemporarioS3({
        bucket,
        key: arquivoS3,
        expiresIn,
      });

      const mensagemNotificacao = [
        `Seu relatorio mensal esta pronto (${pedido.filtros.departamento} - ${pedido.filtros.mes}).`,
        `ID do relatorio: ${pedido.relatorioId}`,
        `Formato: ${arquivo.extensao.toUpperCase()}`,
        `Registros incluidos: ${resumo.totalRegistros}`,
        `Valor total: R$ ${resumo.valorTotal.toFixed(2)}`,
        `Link temporario (valido por ${Math.round(expiresIn / 60)} minutos): ${linkTemporario}`,
      ].join('\n');

      await clientesEmCache.publicarNotificacaoSns({
        topicArn,
        subject: `Relatorio pronto: ${pedido.filtros.departamento} (${pedido.filtros.mes})`,
        message: mensagemNotificacao,
        gestorId: pedido.gestorId,
      });

      console.info(JSON.stringify({ evento: 'relatorio_notificado', gestorId: pedido.gestorId, relatorioId: pedido.relatorioId }));

      resultados.push({
        gestorId: pedido.gestorId,
        relatorioId: pedido.relatorioId,
        status: 'CONCLUIDO',
        arquivoS3,
        concluidoEm,
        totalRegistros: resumo.totalRegistros,
        valorTotal: resumo.valorTotal,
        linkTemporario,
      });
    }

    return {
      processados: resultados.length,
      resultados,
    };
  };
}

export const handler = criarHandler();
