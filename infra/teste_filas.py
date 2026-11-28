"""Demonstra o percurso de um pedido em filas SQS simuladas pelo Moto."""

import json
import unittest
from pathlib import Path

import boto3
from moto import mock_aws


INFRA = Path(__file__).resolve().parent


class TesteFilas(unittest.TestCase):
    @mock_aws
    def test_entrega_e_retentativas(self):
        sessao = boto3.Session(
            aws_access_key_id="teste",
            aws_secret_access_key="teste",
            region_name="sa-east-1",
        )
        cf = sessao.client("cloudformation")
        cf.create_stack(
            StackName="relatorios-aula",
            TemplateBody=(INFRA / "template.yaml").read_text(encoding="utf-8"),
        )
        pilha = cf.describe_stacks(StackName="relatorios-aula")["Stacks"][0]
        saidas = {item["OutputKey"]: item["OutputValue"] for item in pilha["Outputs"]}
        sqs = sessao.client("sqs")
        fila = saidas["UrlFilaPedidos"]
        dlq = saidas["UrlFilaFalhas"]
        corpo = (INFRA / "exemplos" / "pedido.json").read_text(encoding="utf-8")
        pedido = json.loads(corpo)

        sqs.send_message(QueueUrl=fila, MessageBody=corpo)
        mensagem, = sqs.receive_message(QueueUrl=fila)["Messages"]
        self.assertEqual(json.loads(mensagem["Body"]), pedido)
        sqs.delete_message(QueueUrl=fila, ReceiptHandle=mensagem["ReceiptHandle"])
        self.assertFalse(sqs.receive_message(QueueUrl=fila).get("Messages"))
        print(f"Pedido entregue e confirmado: {pedido['relatorioId']}")

        # Simula um consumidor que falha e libera a mensagem para nova leitura.
        sqs.send_message(QueueUrl=fila, MessageBody=corpo)
        for tentativa in range(1, 4):
            resposta = sqs.receive_message(
                QueueUrl=fila,
                VisibilityTimeout=0,
                MessageSystemAttributeNames=["ApproximateReceiveCount"],
            )
            mensagem, = resposta["Messages"]
            self.assertEqual(json.loads(mensagem["Body"]), pedido)
            self.assertEqual(mensagem["Attributes"]["ApproximateReceiveCount"], str(tentativa))
            self.assertFalse(sqs.receive_message(QueueUrl=dlq).get("Messages"))

        self.assertFalse(sqs.receive_message(QueueUrl=fila).get("Messages"))
        falha, = sqs.receive_message(QueueUrl=dlq)["Messages"]
        self.assertEqual(json.loads(falha["Body"]), pedido)
        print(f"Pedido localizado na fila de falhas após três recebimentos: {pedido['relatorioId']}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
