import { criarConfigAws } from '../geradora/awsClients.js';

// Clientes AWS das Lambdas de solicitação e consulta. Usa a mesma configuração
// da geradora: LocalStack quando AWS_ENDPOINT_URL existe, AWS real quando está vazio.
export async function criarClientesSolicitar(env = process.env) {
  const [
    { DynamoDBClient },
    { DynamoDBDocumentClient, PutCommand, GetCommand, QueryCommand, UpdateCommand },
    { SQSClient, SendMessageCommand },
    { S3Client, GetObjectCommand },
    { getSignedUrl },
  ] = await Promise.all([
    import('@aws-sdk/client-dynamodb'),
    import('@aws-sdk/lib-dynamodb'),
    import('@aws-sdk/client-sqs'),
    import('@aws-sdk/client-s3'),
    import('@aws-sdk/s3-request-presigner'),
  ]);

  const { configBase, s3Config } = criarConfigAws(env);
  const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient(configBase));
  const sqs = new SQSClient(configBase);
  const s3 = new S3Client(s3Config);

  return {
    async registrarPedido({ tableName, item }) {
      // A condição impede sobrescrever um pedido que já exista com o mesmo id.
      await dynamo.send(
        new PutCommand({
          TableName: tableName,
          Item: item,
          ConditionExpression: 'attribute_not_exists(relatorioId)',
        }),
      );
    },

    async enviarParaFila({ queueUrl, mensagem }) {
      const saida = await sqs.send(
        new SendMessageCommand({
          QueueUrl: queueUrl,
          MessageBody: JSON.stringify(mensagem),
        }),
      );
      return saida.MessageId;
    },

    async marcarErro({ tableName, gestorId, relatorioId, motivo, atualizadoEm }) {
      await dynamo.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { gestorId, relatorioId },
          UpdateExpression: 'SET #st = :status, motivoErro = :motivo, atualizadoEm = :agora',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: { ':status': 'ERRO', ':motivo': motivo, ':agora': atualizadoEm },
        }),
      );
    },

    async buscarPedido({ tableName, gestorId, relatorioId }) {
      const saida = await dynamo.send(
        new GetCommand({ TableName: tableName, Key: { gestorId, relatorioId } }),
      );
      return saida.Item || null;
    },

    async listarHistorico({ tableName, gestorId, limite, inicio }) {
      const saida = await dynamo.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: 'gestorId = :g',
          ExpressionAttributeValues: { ':g': gestorId },
          ScanIndexForward: false, // ordem decrescente pela chave de ordenação (mais novo primeiro)
          Limit: limite,
          ExclusiveStartKey: inicio || undefined,
        }),
      );
      return { itens: saida.Items || [], proximo: saida.LastEvaluatedKey || null };
    },

    async gerarLinkTemporario({ bucket, key, expiresIn }) {
      return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn });
    },
  };
}
