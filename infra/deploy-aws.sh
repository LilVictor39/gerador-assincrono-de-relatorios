#!/usr/bin/env bash
# Uso a partir da raiz, após gerar build/lambdas.zip.
set -euo pipefail
export AWS_DEFAULT_REGION=sa-east-1
export AWS_REGION=sa-east-1
pacote=build/lambdas.zip
test -s "$pacote" || { echo "Gere build/lambdas.zip primeiro." >&2; exit 1; }
if [[ -n "${AWS_ENDPOINT_URL:-}" ]]; then
  echo "Use o Compose para LocalStack. Para AWS, remova AWS_ENDPOINT_URL." >&2
  exit 1
fi
aws cloudformation deploy --stack-name relatorios-aula --template-file infra/template.yaml \
  --no-fail-on-empty-changeset
saida() {
  aws cloudformation describe-stacks --stack-name relatorios-aula \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text
}
bucket=$(saida NomeBucket)
chave="codigo/$(sha256sum "$pacote" | cut -d' ' -f1).zip"
aws s3 cp "$pacote" "s3://$bucket/$chave" --only-show-errors
aws cloudformation deploy --stack-name relatorios-app --template-file infra/aplicacao.yaml \
  --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset --parameter-overrides \
  "BucketCodigo=$bucket" "ChaveCodigo=$chave" "NomeBucket=$bucket" \
  "NomeTabela=$(saida NomeTabela)" "UrlFilaPedidos=$(saida UrlFilaPedidos)" \
  "ArnFilaPedidos=$(saida ArnFilaPedidos)" "ArnFilaFalhas=$(saida ArnFilaFalhas)" \
  "NomeFilaFalhas=$(saida NomeFilaFalhas)" "EmailGestor=${EMAIL_GESTOR:-}" \
  "GestorId=${GESTOR_ID:-gestor-042}" "EmailEquipe=${EMAIL_EQUIPE:-}"
aws cloudformation describe-stacks --stack-name relatorios-app --query 'Stacks[0].Outputs' --output table
