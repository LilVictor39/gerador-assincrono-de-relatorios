"""Teste do alarme no contêiner LocalStack, com uma mensagem de aula inválida."""
import json
import os
import time
from datetime import datetime, timezone
from urllib.request import Request, urlopen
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
disparou = False
while time.monotonic() < limite:
    item = dynamo.get_item(TableName=tabela, Key=chave, ConsistentRead=True)["Item"]
    estado = item["status"]["S"]
    alarmes = cw.describe_alarms(AlarmNames=[alarme])["MetricAlarms"]
    assert len(alarmes) == 1
    estado_alarme = alarmes[0]["StateValue"]
    if estado_alarme == "ALARM" and alarmes[0]["StateUpdatedTimestamp"] >= inicio:
        disparou = True
    if estado == "ERRO" and disparou:
        break
    time.sleep(5)
else:
    raise RuntimeError(f"Resultado observado: pedido {estado}, alarme {estado_alarme}")
objeto = s3.get_object(Bucket=bucket, Key=f"falhas/{msg_id}.json")
assert json.loads(objeto["Body"].read()) == mensagem
print("Pedido em ERRO, mensagem preservada no S3 e transição do CloudWatch para ALARM confirmada.")

equipe = os.getenv("EMAIL_EQUIPE_TESTE", "equipe@exemplo.local")
for tentativa in range(30):
    with urlopen("http://127.0.0.1:4566/_aws/ses", timeout=10) as caixa:
        emails = json.load(caixa)["messages"]
    avisos = [json.loads(m["Body"]["text_part"]) for m in emails
              if equipe in m["Destination"]["ToAddresses"] and alarme in m["Body"]["text_part"]]
    if any(a["AlarmName"] == alarme and a["NewStateValue"] == "ALARM"
           and datetime.fromisoformat(a["StateChangeTime"].replace("Z", "+00:00")) >= inicio for a in avisos):
        break
    time.sleep(2)
else:
    raise RuntimeError("O aviso do alarme não chegou à caixa da equipe no emulador.")
print("Aviso do alarme encontrado na caixa da equipe:", equipe)

saidas = cliente("cloudformation").describe_stacks(StackName="relatorios-app")["Stacks"][0]["Outputs"]
api = next(s["OutputValue"] for s in saidas if s["OutputKey"] == "UrlApi")
headers = {"X-Gestor-Id": gestor, "Content-Type": "application/json"}
corpo = json.dumps({"mes": "2026-10", "departamento": "vendas", "formato": "csv"}).encode()
with urlopen(Request(api + "/relatorios/solicitar", data=corpo, headers=headers), timeout=60) as resposta:
    assert resposta.status == 202
    novo = json.load(resposta)
for tentativa in range(60):
    with urlopen(Request(api + novo["consulta"], headers=headers), timeout=30) as consulta:
        status = json.load(consulta)["status"]
    if status == "CONCLUIDO":
        break
    assert status == "PROCESSANDO"
    time.sleep(2)
else:
    raise RuntimeError("O pedido após a falha ficou pendente.")
print("POST posterior à falha → HTTP 202 → CONCLUIDO:", novo["id"])
