#!/usr/bin/env bash
set -euo pipefail

# Provisionamento base dos recursos AWS no LocalStack (sa-east-1).
# Executado automaticamente ao subir o container via /etc/localstack/init/ready.d/init-aws.sh
# Também pode ser adaptado para a AWS real trocando awslocal por aws sem AWS_ENDPOINT_URL.

REGION="${AWS_DEFAULT_REGION:-sa-east-1}"
TABLE_NAME="${DYNAMODB_TABLE_RELATORIOS:-Relatorios}"
QUEUE_NAME="${SQS_QUEUE_NAME:-relatorios-fila}"
DLQ_NAME="${SQS_DLQ_NAME:-relatorios-dlq}"
VISIBILITY_TIMEOUT="${SQS_VISIBILITY_TIMEOUT_SECONDS:-180}"
MAX_RECEIVE_COUNT="${SQS_MAX_RECEIVE_COUNT:-3}"
BUCKET_NAME="${S3_BUCKET_RELATORIOS:-gerador-relatorios-local}"
S3_PREFIX="${S3_PREFIX_RELATORIOS:-relatorios/}"
S3_EXPIRATION_DAYS="${S3_EXPIRATION_DAYS:-7}"
SNS_TOPIC_NAME="${SNS_TOPIC_NAME:-relatorios-prontos}"
GESTOR_TESTE_ID="${GESTOR_TESTE_ID:-gestor-042}"
GESTOR_TESTE_EMAIL="${GESTOR_TESTE_EMAIL:-gestor-042@exemplo.local}"

echo "[init-aws] Iniciando provisionamento base na região ${REGION}..."

# 1. DynamoDB: tabela Relatorios
# PK: gestorId (S) | SK: relatorioId (S)
# Observação para API GET /relatorios/{id}: codificar '#' do relatorioId como '%23' na URL.
if ! awslocal dynamodb describe-table --region "${REGION}" --table-name "${TABLE_NAME}" >/dev/null 2>&1; then
  echo "[init-aws] Criando tabela DynamoDB: ${TABLE_NAME}"
  awslocal dynamodb create-table \
    --region "${REGION}" \
    --table-name "${TABLE_NAME}" \
    --attribute-definitions \
      AttributeName=gestorId,AttributeType=S \
      AttributeName=relatorioId,AttributeType=S \
    --key-schema \
      AttributeName=gestorId,KeyType=HASH \
      AttributeName=relatorioId,KeyType=RANGE \
    --billing-mode PAY_PER_REQUEST >/dev/null
else
  echo "[init-aws] Tabela DynamoDB já existe: ${TABLE_NAME}"
fi

# 2. SQS: DLQ + fila principal
# VisibilityTimeout (180s) > timeout máximo previsto da Lambda geradora (60s)
# RedrivePolicy: envia para a DLQ após 3 recebimentos com falha.
echo "[init-aws] Criando fila DLQ: ${DLQ_NAME}"
DLQ_URL=$(awslocal sqs create-queue \
  --region "${REGION}" \
  --queue-name "${DLQ_NAME}" \
  --query 'QueueUrl' \
  --output text)

DLQ_ARN=$(awslocal sqs get-queue-attributes \
  --region "${REGION}" \
  --queue-url "${DLQ_URL}" \
  --attribute-names QueueArn \
  --query 'Attributes.QueueArn' \
  --output text)

echo "[init-aws] Criando fila principal: ${QUEUE_NAME} (VisibilityTimeout=${VISIBILITY_TIMEOUT}s, maxReceiveCount=${MAX_RECEIVE_COUNT})"
QUEUE_ATTRIBUTES=$(printf '{"VisibilityTimeout":"%s","RedrivePolicy":"{\\"deadLetterTargetArn\\":\\"%s\\",\\"maxReceiveCount\\":\\"%s\\"}"}' \
  "${VISIBILITY_TIMEOUT}" "${DLQ_ARN}" "${MAX_RECEIVE_COUNT}")
QUEUE_URL=$(awslocal sqs create-queue \
  --region "${REGION}" \
  --queue-name "${QUEUE_NAME}" \
  --attributes "${QUEUE_ATTRIBUTES}" \
  --query 'QueueUrl' \
  --output text)

# 3. S3: bucket privado com bloqueio de acesso público + expiração de 7 dias em relatorios/
if ! awslocal s3api head-bucket --region "${REGION}" --bucket "${BUCKET_NAME}" >/dev/null 2>&1; then
  echo "[init-aws] Criando bucket S3 privado: ${BUCKET_NAME}"
  awslocal s3api create-bucket \
    --region "${REGION}" \
    --bucket "${BUCKET_NAME}" \
    --create-bucket-configuration "LocationConstraint=${REGION}" >/dev/null
else
  echo "[init-aws] Bucket S3 já existe: ${BUCKET_NAME}"
fi

awslocal s3api put-public-access-block \
  --region "${REGION}" \
  --bucket "${BUCKET_NAME}" \
  --public-access-block-configuration \
    "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true"

awslocal s3api put-bucket-lifecycle-configuration \
  --region "${REGION}" \
  --bucket "${BUCKET_NAME}" \
  --lifecycle-configuration "{
    \"Rules\": [
      {
        \"ID\": \"expirar-relatorios-${S3_EXPIRATION_DAYS}-dias\",
        \"Filter\": { \"Prefix\": \"${S3_PREFIX}\" },
        \"Status\": \"Enabled\",
        \"Expiration\": { \"Days\": ${S3_EXPIRATION_DAYS} }
      }
    ]
  }"

# 4. SNS: tópico de notificações + assinatura com FilterPolicy por gestorId
echo "[init-aws] Criando tópico SNS: ${SNS_TOPIC_NAME}"
TOPIC_ARN=$(awslocal sns create-topic \
  --region "${REGION}" \
  --name "${SNS_TOPIC_NAME}" \
  --query 'TopicArn' \
  --output text)

SNS_ATTRIBUTES=$(printf '{"FilterPolicy":"{\\"gestorId\\":[\\"%s\\"]}"}' "${GESTOR_TESTE_ID}")
awslocal sns subscribe \
  --region "${REGION}" \
  --topic-arn "${TOPIC_ARN}" \
  --protocol email \
  --notification-endpoint "${GESTOR_TESTE_EMAIL}" \
  --attributes "${SNS_ATTRIBUTES}" >/dev/null

# 5. API Gateway: estrutura base das rotas
# Rotas previstas:
#   - POST /relatorios/solicitar
#   - GET  /relatorios/{id}  (lembrar de codificar '#' como '%23' no parâmetro {id})
# A integração final com as Lambdas e CORS para o plus em frontend/ será ligada na Etapa 2/3.
EXISTING_API_ID=$(awslocal apigateway get-rest-apis \
  --region "${REGION}" \
  --query "items[?name=='gerador-relatorios-api'].id | [0]" \
  --output text)

if [ -z "${EXISTING_API_ID}" ] || [ "${EXISTING_API_ID}" = "None" ]; then
  echo "[init-aws] Criando estrutura base do API Gateway: gerador-relatorios-api"
  API_ID=$(awslocal apigateway create-rest-api \
    --region "${REGION}" \
    --name "gerador-relatorios-api" \
    --query 'id' \
    --output text)

  ROOT_ID=$(awslocal apigateway get-resources \
    --region "${REGION}" \
    --rest-api-id "${API_ID}" \
    --query "items[?path=='/'].id | [0]" \
    --output text)

  RELATORIOS_ID=$(awslocal apigateway create-resource \
    --region "${REGION}" \
    --rest-api-id "${API_ID}" \
    --parent-id "${ROOT_ID}" \
    --path-part "relatorios" \
    --query 'id' \
    --output text)

  SOLICITAR_ID=$(awslocal apigateway create-resource \
    --region "${REGION}" \
    --rest-api-id "${API_ID}" \
    --parent-id "${RELATORIOS_ID}" \
    --path-part "solicitar" \
    --query 'id' \
    --output text)

  RELATORIO_BY_ID=$(awslocal apigateway create-resource \
    --region "${REGION}" \
    --rest-api-id "${API_ID}" \
    --parent-id "${RELATORIOS_ID}" \
    --path-part "{id}" \
    --query 'id' \
    --output text)

  awslocal apigateway put-method \
    --region "${REGION}" \
    --rest-api-id "${API_ID}" \
    --resource-id "${SOLICITAR_ID}" \
    --http-method POST \
    --authorization-type NONE >/dev/null

  awslocal apigateway put-method \
    --region "${REGION}" \
    --rest-api-id "${API_ID}" \
    --resource-id "${RELATORIO_BY_ID}" \
    --http-method GET \
    --authorization-type NONE >/dev/null
else
  API_ID="${EXISTING_API_ID}"
  echo "[init-aws] API Gateway já existe: ${API_ID}"
fi

# 6. Lambdas, event-source-mapping (SQS -> geradora), IAM por função e alarme CloudWatch da DLQ:
# Reservado para finalização na frente de Infraestrutura e Integração (Victor da Mata),
# conectando as funções em src/solicitar/ (Gabriel Lopes) e src/geradora/ (Gabriel Alves).

echo "[init-aws] Provisionamento base concluído:"
echo "  - Região:      ${REGION}"
echo "  - DynamoDB:    ${TABLE_NAME} (PK=gestorId, SK=relatorioId)"
echo "  - SQS Fila:    ${QUEUE_URL}"
echo "  - SQS DLQ:     ${DLQ_URL}"
echo "  - S3 Bucket:   ${BUCKET_NAME} (privado, expiração ${S3_EXPIRATION_DAYS}d em ${S3_PREFIX})"
echo "  - SNS Tópico:  ${TOPIC_ARN} (filtro por gestorId=${GESTOR_TESTE_ID})"
echo "  - API Gateway: ${API_ID} (POST /relatorios/solicitar, GET /relatorios/{id})"
