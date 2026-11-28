# Primeira entrega de infraestrutura

A pilha CloudFormation define a fila de pedidos, sua fila de falhas (DLQ), a tabela de histórico e o bucket dos relatórios. Os nomes físicos são gerados por pilha. As saídas do template identificam os recursos que os colegas vão usar.

## Demonstração local no Windows

Na raiz do repositório, com Python 3.12 instalado, execute no PowerShell:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python -m pip install -r infra/requirements-teste.txt
.\.venv\Scripts\cfn-lint -t infra/template.yaml -r sa-east-1
.\.venv\Scripts\python infra/teste_filas.py
```

O teste carrega o template em memória com Moto e usa o [pedido de exemplo](exemplos/pedido.json). Primeiro, um consumidor recebe e confirma o pedido. Depois, outro envio simula três falhas com o mesmo conteúdo. O teste procura o pedido na DLQ e termina com `OK`. A simulação usa credenciais fictícias e zera a invisibilidade apenas nas leituras de teste, para você ver as tentativas na hora.

## O que entregar aos colegas

| Quem vai usar | Saídas da pilha | Uso previsto na integração |
| --- | --- | --- |
| Gabriel Lopes, solicitação | `NomeTabela`, `UrlFilaPedidos` | Gravar o pedido com `dynamodb:PutItem` e enfileirar com `sqs:SendMessage`. |
| Gabriel Lopes, consulta | `NomeTabela`, `NomeBucket` | Usar `GetItem` e `Query` no histórico por gestor. O papel que assina o download precisa de `s3:GetObject` em `relatorios/*`. |
| Gabriel Alves, geração | `ArnFilaPedidos`, `NomeTabela`, `NomeBucket` | O gatilho usa a fila com `ReceiveMessage`, `DeleteMessage` e `GetQueueAttributes`. A geradora grava e assina o objeto com `PutObject` e `GetObject`, e atualiza o pedido com `UpdateItem`. |
| Victor, teste de falhas | `UrlFilaFalhas` | Verificar que o corpo original chega à DLQ. Na integração, tratar a falha definitiva para atualizar o histórico para `ERRO`. |

A tabela usa `gestorId` como chave de partição e `relatorioId` como chave de ordenação. O bucket bloqueia acesso público e programa a expiração do prefixo `relatorios/` após sete dias. A fila usa 360 segundos de invisibilidade, previstos para uma geradora de até 60 segundos sem janela de lote. Ao integrar a função, ajustar esse valor ao tempo configurado. [Orientação da AWS sobre SQS e Lambda](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html)

## Implantação na conta de aula

Quando o grupo for usar AWS, o comando a seguir cria os recursos na conta configurada na AWS CLI. Execute na raiz do repositório:

```powershell
aws cloudformation deploy --template-file infra/template.yaml --stack-name relatorios-aula --region sa-east-1
aws cloudformation describe-stacks --stack-name relatorios-aula --region sa-east-1 --query "Stacks[0].Outputs" --output table
```

A próxima entrega conecta as Lambdas e suas permissões, o API Gateway, as notificações SNS por gestor e o alarme da DLQ.
