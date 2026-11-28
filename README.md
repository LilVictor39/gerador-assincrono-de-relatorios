# Gerador assíncrono de relatórios

Projeto de sala de aula de Gabriel Lopes, Gabriel Alves e Victor da Mata. O gestor solicita o fechamento mensal das vendas de um departamento e recebe um identificador na hora. Quando o arquivo CSV ou PDF fica pronto, recebe por e-mail um link temporário para download.

## Divisão proposta para o trio

| Responsável | Frente | Primeira entrega |
| --- | --- | --- |
| Gabriel Lopes | Solicitação e consulta | Um pedido de exemplo que retorna HTTP 202 e a mensagem correspondente enviada à fila. |
| Gabriel Alves | Geração de relatórios | Um CSV e um PDF produzidos com as mesmas vendas de exemplo, filtradas por mês e departamento. |
| Victor da Mata | Infraestrutura e integração | A definição dos recursos AWS e o mapeamento de quais recursos cada função precisa acessar. |

O [plano de trabalho](docs/plano-de-trabalho.md) contém as tarefas de cada integrante, os pontos de integração e o roteiro da apresentação.

## Fluxo previsto

1. O API Gateway recebe o pedido. A Lambda de solicitação registra o estado `PROCESSANDO` no DynamoDB, envia o trabalho à SQS e devolve o identificador.
2. A SQS aciona a Lambda geradora. Ela filtra as vendas, produz o arquivo, grava no S3 privado e atualiza o pedido para `CONCLUIDO`.
3. A geradora publica no SNS o link temporário e o identificador do gestor. O gestor recebe o e-mail e pode consultar o pedido pela API para obter outro link enquanto o arquivo existir.

A [infraestrutura inicial e a demonstração local](infra/README.md) permitem testar a entrega de pedidos e as tentativas de processamento antes da integração com as Lambdas. Para os testes em sala, o trio pode usar vendas fictícias e um identificador de gestor de teste. O sistema da empresa já fornece a interface, a identidade do gestor e a base de vendas.
