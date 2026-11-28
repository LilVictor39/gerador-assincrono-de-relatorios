export function criarConfigAws(env = process.env) {
  const region = env.AWS_REGION || env.AWS_DEFAULT_REGION || 'sa-east-1';
  const endpoint = (env.AWS_ENDPOINT_URL || '').trim();

  const configBase = { region };

  if (endpoint) {
    configBase.endpoint = endpoint;
    configBase.credentials = {
      accessKeyId: env.AWS_ACCESS_KEY_ID || 'test',
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY || 'test',
    };
  }

  return {
    region,
    endpoint: endpoint || null,
    configBase,
    s3Config: endpoint ? { ...configBase, forcePathStyle: true } : configBase,
  };
}

export async function criarClientesAws(env = process.env) {
  const [
    { S3Client, PutObjectCommand, GetObjectCommand },
    { DynamoDBClient },
    { DynamoDBDocumentClient, UpdateCommand },
    { SNSClient, PublishCommand },
    { getSignedUrl },
  ] = await Promise.all([
    import('@aws-sdk/client-s3'),
    import('@aws-sdk/client-dynamodb'),
    import('@aws-sdk/lib-dynamodb'),
    import('@aws-sdk/client-sns'),
    import('@aws-sdk/s3-request-presigner'),
  ]);

  const { configBase, s3Config } = criarConfigAws(env);
  const s3Client = new S3Client(s3Config);
  const dynamoDocClient = DynamoDBDocumentClient.from(new DynamoDBClient(configBase));
  const snsClient = new SNSClient(configBase);

  return {
    async salvarObjetoS3({ bucket, key, body, contentType }) {
      await s3Client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
    },

    async gerarLinkTemporarioS3({ bucket, key, expiresIn }) {
      const comando = new GetObjectCommand({
        Bucket: bucket,
        Key: key,
      });
      return getSignedUrl(s3Client, comando, { expiresIn });
    },

    async atualizarRelatorioConcluido({ tableName, gestorId, relatorioId, arquivoS3, concluidoEm, status }) {
      await dynamoDocClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { gestorId, relatorioId },
          UpdateExpression: 'SET arquivoS3 = :arquivoS3, concluidoEm = :concluidoEm, #st = :status',
          ExpressionAttributeNames: {
            '#st': 'status',
          },
          ExpressionAttributeValues: {
            ':arquivoS3': arquivoS3,
            ':concluidoEm': concluidoEm,
            ':status': status,
          },
        }),
      );
    },

    async publicarNotificacaoSns({ topicArn, subject, message, gestorId }) {
      await snsClient.send(
        new PublishCommand({
          TopicArn: topicArn,
          Subject: subject,
          Message: message,
          MessageAttributes: {
            gestorId: {
              DataType: 'String',
              StringValue: gestorId,
            },
          },
        }),
      );
    },
  };
}
