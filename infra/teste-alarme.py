"""Teste do alarme no contêiner LocalStack, com uma mensagem de aula inválida."""
import json
import os
import time
from datetime import datetime, timezone
from uuid import uuid4

import boto3


def cliente(servico):
    return boto3.client(servico, endpoint_url="http://127.0.0.1:4566", region_name="sa-east-1",
                        aws_access_key_id="test", aws_secret_access_key="test")


sqs = cliente("sqs")
dynamo = cliente("dynamodb")
cw = cliente("cloudwatch")
s3 = cliente("s3")
fila = sqs.get_queue_url(QueueName=os.getenv("SQS_QUEUE_NAME", "relatorios-fila"))["QueueUrl"]
atributos = sqs.get_queue_attributes(QueueUrl=fila, AttributeNames=["VisibilityTimeout", "RedrivePolicy"])["Attributes"]
assert int(json.loads(atributos["RedrivePolicy"])["maxReceiveCount"]) == 3
inicio = datetime.now(timezone.utc)
id_pedido = inicio.isoformat() + "#" + uuid4().hex[:8]
gestor = "teste-dlq"
chave = {"gestorId": {"S": gestor}, "relatorioId": {"S": id_pedido}}
tabela = os.getenv("DYNAMODB_TABLE_RELATORIOS", "Relatorios")
bucket = os.getenv("S3_BUCKET_RELATORIOS", "gerador-relatorios-local")
dynamo.put_item(TableName=tabela, Item={**chave, "status": {"S": "PROCESSANDO"}})
mensagem = {"gestorId": gestor, "relatorioId": id_pedido, "formato": "invalido",
            "filtros": {"mes": "2026-10", "departamento": "vendas"}}
msg_id = sqs.send_message(QueueUrl=fila, MessageBody=json.dumps(mensagem))["MessageId"]
print("Mensagem de teste na fila principal:", id_pedido, flush=True)
limite = time.monotonic() + 3 * int(atributos["VisibilityTimeout"]) + 240
estado = None
alarme = "relatorios-app-dlq"
while time.monotonic() < limite:
    item = dynamo.get_item(TableName=tabela, Key=chave, ConsistentRead=True)["Item"]
    estado = item["status"]["S"]
    alarmes = cw.describe_alarms(AlarmNames=[alarme])["MetricAlarms"]
    assert len(alarmes) == 1
    historico = cw.describe_alarm_history(AlarmName=alarme, HistoryItemType="StateUpdate", StartDate=inicio)
    disparou = any(json.loads(h["HistoryData"]).get("newState", {}).get("stateValue") == "ALARM"
                   for h in historico["AlarmHistoryItems"])
    estado_alarme = alarmes[0]["StateValue"]
    if estado == "ERRO" and (disparou or (estado_alarme == "ALARM" and alarmes[0]["StateUpdatedTimestamp"] >= inicio)):
        break
    time.sleep(5)
else:
    raise RuntimeError(f"Resultado observado: pedido {estado}, alarme {estado_alarme}")
objeto = s3.get_object(Bucket=bucket, Key=f"falhas/{msg_id}.json")
assert json.loads(objeto["Body"].read()) == mensagem
print("Pedido em ERRO, mensagem preservada no S3 e transição do CloudWatch para ALARM confirmada.")
