"""Executa os handlers Node com o SDK real contra uma AWS temporária em memória."""
import logging
import os
from pathlib import Path
import subprocess

import boto3
from moto.server import ThreadedMotoServer


def testar():
    raiz = Path(__file__).resolve().parents[1]
    servidor = ThreadedMotoServer(ip_address="127.0.0.1", port=0, verbose=False)
    servidor.start()
    try:
        host, porta = servidor.get_host_and_port()
        endpoint = f"http://{host}:{porta}"
        sessao = boto3.Session(region_name="sa-east-1", aws_access_key_id="teste",
                               aws_secret_access_key="teste")
        cf = sessao.client("cloudformation", endpoint_url=endpoint)
        cf.create_stack(StackName="aula", TemplateBody=(raiz / "infra/template.yaml").read_text("utf8"))
        pilha = cf.describe_stacks(StackName="aula")["Stacks"][0]
        saidas = {o["OutputKey"]: o["OutputValue"] for o in pilha["Outputs"]}
        sns = sessao.client("sns", endpoint_url=endpoint)
        sqs = sessao.client("sqs", endpoint_url=endpoint)
        topico = sns.create_topic(Name="relatorios-prontos")["TopicArn"]
        env = dict(os.environ, AWS_REGION="sa-east-1", AWS_ENDPOINT_URL=endpoint,
                   AWS_ACCESS_KEY_ID="teste", AWS_SECRET_ACCESS_KEY="teste",
                   S3_BUCKET_RELATORIOS=saidas["NomeBucket"], SNS_TOPIC_ARN=topico,
                   DYNAMODB_TABLE_RELATORIOS=saidas["NomeTabela"], SQS_QUEUE_URL=saidas["UrlFilaPedidos"],
                   DLQ_URL=saidas["UrlFilaFalhas"], EXIGIR_IDENTIDADE_IAM="false")
        for chave, gestor in [("AVISOS_GESTOR", "gestor-042"), ("AVISOS_OUTRO", "gestor-777")]:
            url = sqs.create_queue(QueueName=gestor)["QueueUrl"]
            arn = sqs.get_queue_attributes(QueueUrl=url, AttributeNames=["QueueArn"])["Attributes"]["QueueArn"]
            sns.subscribe(TopicArn=topico, Protocol="sqs", Endpoint=arn,
                          Attributes={"FilterPolicy": '{"gestorId":["' + gestor + '"]}'})
            env[chave] = url
        subprocess.run(["node", "infra/verificar-handlers.mjs"], cwd=raiz, env=env, check=True)
    finally:
        servidor.stop()


if __name__ == "__main__":
    logging.getLogger("werkzeug").setLevel(logging.ERROR)
    testar()
