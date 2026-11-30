#!/usr/bin/env bash
set -euo pipefail

# Provisionamento base dos recursos AWS no LocalStack (sa-east-1).
# Executado automaticamente ao subir o container via /etc/localstack/init/ready.d/init-aws.sh
# Também pode ser adaptado para a AWS real trocando awslocal por aws sem AWS_ENDPOINT_URL.

REGION="${AWS_DEFAULT_REGION:-sa-east-1}"
TABLE_NAME="${DYNAMODB_TABLE_RELATORIOS:-Relatorios}"
QUEUE_NAME="${SQS_QUEUE_NAME:-relatorios-fila}"
DLQ_NAME="${SQS_DLQ_NAME:-relatorios-dlq}"
VISIBILITY_TIMEOUT="${SQS_VISIBILITY_TIMEOUT_SECONDS:-360}"
MAX_RECEIVE_COUNT="${SQS_MAX_RECEIVE_COUNT:-3}"
BUCKET_NAME="${S3_BUCKET_RELATORIOS:-gerador-relatorios-local}"
S3_PREFIX="${S3_PREFIX_RELATORIOS:-relatorios/}"
S3_PREFIX="${S3_PREFIX%/}/"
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
# VisibilityTimeout (360s) > timeout máximo previsto da Lambda geradora (60s)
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
if ! QUEUE_URL=$(awslocal sqs get-queue-url --region "$REGION" --queue-name "$QUEUE_NAME" --query QueueUrl --output text 2>/dev/null); then
  QUEUE_URL=$(awslocal sqs create-queue --region "$REGION" --queue-name "$QUEUE_NAME" --query QueueUrl --output text)
fi
awslocal sqs set-queue-attributes --region "$REGION" --queue-url "$QUEUE_URL" --attributes "$QUEUE_ATTRIBUTES"
awslocal sqs set-queue-attributes --region "$REGION" --queue-url "$DLQ_URL" --attributes VisibilityTimeout=90,MessageRetentionPeriod=1209600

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
      },
      {
        \"ID\": \"expirar-falhas\",
        \"Filter\": { \"Prefix\": \"falhas/\" },
        \"Status\": \"Enabled\",
        \"Expiration\": { \"Days\": 14 }
      }
    ]
  }"

# Publica as funções da equipe e os recursos que as conectam.
PACOTE=/opt/relatorios/lambdas.zip
test -s "$PACOTE" || { echo "Gere build/lambdas.zip primeiro." >&2; exit 1; }
CHAVE="codigo/$(sha256sum "$PACOTE" | cut -d' ' -f1).zip"
awslocal s3 cp "$PACOTE" "s3://$BUCKET_NAME/$CHAVE" --only-show-errors
QUEUE_ARN=$(awslocal sqs get-queue-attributes --queue-url "$QUEUE_URL" \
  --attribute-names QueueArn --query Attributes.QueueArn --output text)

awslocal cloudformation deploy --region "$REGION" --stack-name relatorios-app \
  --template-file /opt/relatorios/aplicacao.yaml --capabilities CAPABILITY_IAM \
  --no-fail-on-empty-changeset --parameter-overrides \
  "Ambiente=local" "RuntimeLambda=nodejs20.x" "BucketCodigo=$BUCKET_NAME" "ChaveCodigo=$CHAVE" \
  "NomeTabela=$TABLE_NAME" "NomeBucket=$BUCKET_NAME" "UrlFilaPedidos=$QUEUE_URL" \
  "ArnFilaPedidos=$QUEUE_ARN" "ArnFilaFalhas=$DLQ_ARN" "NomeFilaFalhas=$DLQ_NAME" \
  "PrefixoRelatorios=$S3_PREFIX" "NomeTopicoLocal=$SNS_TOPIC_NAME" "GestorId=$GESTOR_TESTE_ID" \
  "EmailGestor=$GESTOR_TESTE_EMAIL" "EmailEquipe=${EMAIL_EQUIPE_TESTE:-equipe@exemplo.local}"

awslocal cloudformation describe-stacks --stack-name relatorios-app \
  --query 'Stacks[0].Outputs' --output table
