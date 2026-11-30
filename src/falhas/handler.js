import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { criarConfigAws } from '../geradora/awsClients.js';

const { configBase, s3Config } = criarConfigAws();
const s3 = new S3Client(s3Config);
const tabela = DynamoDBDocumentClient.from(new DynamoDBClient(configBase));

export async function handler(event) {
  for (const { messageId, body } of event.Records) {
    // Preserva a mensagem antes de confirmar o consumo da DLQ, inclusive JSON inválido.
    await s3.send(new PutObjectCommand({
      Bucket: process.env.S3_BUCKET_RELATORIOS,
      Key: `falhas/${messageId}.json`,
      Body: body,
      ContentType: 'application/json',
    }));
    let pedido;
    try {
      pedido = JSON.parse(body);
    } catch {
      console.warn('Mensagem arquivada com JSON inválido', messageId);
      continue;
    }
    if (!pedido || typeof pedido.gestorId !== 'string' || !pedido.gestorId ||
        typeof pedido.relatorioId !== 'string' || !pedido.relatorioId) {
      console.warn('Mensagem arquivada sem chave de pedido', messageId);
      continue;
    }
    const { gestorId, relatorioId } = pedido;
    try {
      await tabela.send(new UpdateCommand({
        TableName: process.env.DYNAMODB_TABLE_RELATORIOS,
        Key: { gestorId, relatorioId },
        UpdateExpression: 'SET #st = :erro, motivoErro = :motivo, atualizadoEm = :agora',
        ConditionExpression: '#st = :processando',
        ExpressionAttributeNames: { '#st': 'status' },
        ExpressionAttributeValues: {
          ':processando': 'PROCESSANDO', ':erro': 'ERRO',
          ':motivo': 'Falha definitiva na geração do relatório.',
          ':agora': new Date().toISOString(),
        },
      }));
    } catch (err) {
      if (err.name !== 'ConditionalCheckFailedException') throw err;
    }
    console.info(JSON.stringify({ evento: 'falha_arquivada', messageId, gestorId, relatorioId }));
  }
}
