# Plano de trabalho do trio

Cada etapa termina com uma entrega que os três conseguem conferir. As tarefas da etapa 2 podem começar em paralelo assim que o grupo combinar o exemplo da etapa 1.

## Etapa 1 — Combinar o que cada parte recebe e devolve

- [ ] **Gabriel Lopes** prepara um exemplo de chamada a `POST /relatorios/solicitar` e da mensagem que a Lambda envia à SQS. O identificador do gestor vem do contexto da requisição. Para a aula, usar um gestor de teste.
- [ ] **Gabriel Alves** prepara três vendas fictícias. Uma pertence a outubro de 2026 e ao departamento de vendas, outra pertence a setembro e a terceira pertence a outro departamento. Anotar qual linha deve aparecer no fechamento de outubro.
- [ ] **Victor da Mata** define com o trio as chaves da tabela `Relatorios`, o prefixo do bucket e o atributo `gestorId` que o SNS usará para filtrar notificações.

**Exemplo comum.** O gestor `gestor-042` envia o corpo abaixo. A API responde com HTTP 202, um `id` e o estado `PROCESSANDO`. O mesmo identificador acompanha o pedido até o download.

```json
{"mes":"2026-10","departamento":"vendas","formato":"csv"}
```

Mensagem proposta para reproduzir esse pedido na fila:

```json
{
  "gestorId": "gestor-042",
  "relatorioId": "2026-11-16T20:40:00Z#a1b2",
  "filtros": {"mes": "2026-10", "departamento": "vendas"},
  "formato": "csv"
}
```

**Etapa concluída quando** Gabriel Alves consegue gerar o relatório esperado a partir da mensagem de Gabriel Lopes, ainda que use dados locais, e Victor confirma que as chaves identificam o mesmo pedido na tabela. Na URL de consulta, codificar o caractere `#` do identificador como `%23`.

## Etapa 2 — Implementar as três frentes em paralelo

| Responsável | Tarefas | Como conferir |
| --- | --- | --- |
| Gabriel Lopes | Validar mês, departamento e formato. Registrar o pedido, enviar a mensagem à SQS e responder 202. Implementar `GET /relatorios/{id}` no contexto do gestor. Consultar o histórico do gestor em ordem decrescente pela chave de ordenação. | Enviar um pedido com o consumidor pausado e obter o ID imediatamente. Consultar o ID e ver `PROCESSANDO`. Enviar um mês inválido e verificar que nenhum pedido entrou na fila. |
| Gabriel Alves | Consumir a mensagem, selecionar as vendas pelos dois filtros e gerar CSV e PDF. Salvar em `relatorios/<id>.<formato>`, atualizar `arquivoS3`, `concluidoEm` e o status. Publicar no SNS o link assinado com o atributo `gestorId`. | Processar a mesma amostra nos dois formatos. Abrir os arquivos e conferir as linhas. Confirmar que o banco guarda o caminho do objeto e que o link recebido abre o arquivo esperado. |
| Victor da Mata | Definir em `sa-east-1` as rotas, Lambdas, tabela, fila com gatilho, DLQ, bucket privado e tópico SNS. Configurar expiração de sete dias em `relatorios/`, permissões por função, logs e alarme da DLQ no CloudWatch. Configurar o filtro por gestor nas assinaturas de e-mail. | Conferir o bloqueio de acesso público, a regra de expiração, a assinatura confirmada, o limite de três recebimentos e o tempo de invisibilidade da fila superior ao tempo máximo da geradora. |

**Acordo entre API e infraestrutura.** A consulta de um pedido concluído precisa emitir um novo link temporário. Gabriel Lopes e Victor definem quem assina o download e concedem ao assinante a permissão `s3:GetObject` limitada a `relatorios/*`. Uma opção é usar uma função de consulta com papel próprio e manter a Lambda de solicitação restrita à tabela e à fila. O prazo sugerido do link é uma hora. O histórico conserva os filtros, o formato, as datas e o caminho do arquivo.

## Etapa 3 — Integrar e testar falhas

- [x] **Gabriel Lopes** envia um pedido com a geradora pausada, anota o ID e consulta o estado. Depois do processamento, repete a consulta e abre o link recém-gerado. Confere o histórico com dois pedidos do mesmo gestor. [Execução no LocalStack, com CSV e PDF](https://github.com/LilVictor39/gerador-assincrono-de-relatorios/actions/runs/46328484863).
- [ ] **Gabriel Alves** processa um pedido entregue novamente e verifica se o histórico e o arquivo continuam associados ao mesmo ID. Provoca uma falha persistente de geração e implementa, com Victor, a atualização para `ERRO` ao esgotar as tentativas.
- [ ] **Victor da Mata** liga o gatilho da fila, acompanha o ID nos logs e verifica a chegada do e-mail ao gestor correto. No teste de falha, confere a mensagem na DLQ e o alarme. Envia um pedido válido em seguida para verificar que a fila continua andando.
- **Evidência do ensaio do Victor:** os logs da demonstração registram os IDs, o recebimento das notificações nas caixas emuladas do gestor e da equipe, o estado `ALARM` e a conclusão do próximo pedido. [Abrir a execução completa](https://github.com/LilVictor39/gerador-assincrono-de-relatorios/actions/runs/46328898326).

**Etapa concluída quando** o trio consegue repetir dois percursos com seus próprios dados de teste. No primeiro, o gestor recebe um arquivo que contém apenas as vendas solicitadas. No segundo, o pedido com falha chega a `ERRO` após três tentativas e o pedido seguinte termina normalmente.

## Etapa 4 — Apresentar em sala

1. **Gabriel Lopes** faz o POST ao vivo, mostra o 202 e consulta o pedido pelo ID.
2. **Gabriel Alves** mostra a mensagem consumida e compara o relatório baixado com as vendas de exemplo.
3. **Victor da Mata** abre o e-mail de teste, explica a diferença entre a fila SQS e o aviso SNS e mostra a evidência do teste com a DLQ.

**Entrega do trio.** Registrar no README os comandos reais para reproduzir a demonstração e um exemplo dos resultados. Cada integrante revisa a parte que recebe do colega antes da apresentação.
