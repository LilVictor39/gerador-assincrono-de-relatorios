# Gerador Assíncrono de Relatórios

Sistema para geração assíncrona de relatórios mensais de vendas em **CSV** ou **PDF** na arquitetura AWS (`sa-east-1`), com suporte a execução local via **LocalStack**.

## Problema resolvido

Gerar relatórios com filtragem e formatação de arquivos diretamente dentro de uma requisição HTTP pode causar lentidão e *timeout* para o usuário. Para evitar isso, o sistema desacopla a **solicitação imediata** da **geração em segundo plano**: o gestor recebe um identificador na hora e é avisado por e-mail com um link temporário assim que o arquivo fica pronto.

## Integrantes

- Gabriel Lopes
- Gabriel Alves
- Victor da Mata

O [guia da infraestrutura do Victor](infra/README.md) explica como empacotar as funções, testar o fluxo completo no LocalStack e implantar as pilhas em São Paulo. A [divisão de tarefas do trio](docs/plano-de-trabalho.md) acompanha os critérios de entrega.

## Arquitetura e fluxo de comunicação

O ambiente está configurado para a região **`sa-east-1`** e alterna entre **LocalStack** (`http://localhost:4566`) e a **AWS real** apenas pela variável de ambiente `AWS_ENDPOINT_URL`.

### 1. Fluxo síncrono (solicitação e consulta)

1. O **API Gateway** expõe as rotas `POST /relatorios/solicitar` e `GET /relatorios/{id}` (na consulta por URL, o caractere `#` do identificador é codificado como `%23`).
2. A **Lambda de solicitação** valida o pedido, grava o registro inicial com status `PROCESSANDO` na tabela **DynamoDB** `Relatorios` (chave de partição `gestorId` e chave de ordenação `relatorioId`), publica a tarefa na fila **SQS** e retorna **HTTP 202** imediatamente com o identificador do relatório.
3. Pela rota de consulta (`GET /relatorios/{id}`), o gestor acompanha o status do pedido e pode obter um novo link temporário enquanto o arquivo estiver disponível no S3.

### 2. Fluxo assíncrono (processamento e notificação)

1. A fila principal do **SQS** (configurada com *visibility timeout* superior ao tempo máximo da geradora, limite de 3 recebimentos e **DLQ** para falhas persistentes) aciona a **Lambda geradora**.
2. A **Lambda geradora** filtra as vendas por mês (`YYYY-MM`) e departamento, produz o relatório em `.csv` ou `.pdf` e grava o arquivo no bucket **S3 privado** em `relatorios/<relatorioId>.<formato>` (com regra de expiração automática após 7 dias).
3. Após salvar o arquivo, atualiza o registro no **DynamoDB** para `CONCLUIDO` com os campos `arquivoS3` e `concluidoEm`.
4. Por fim, gera uma **Presigned URL** (link temporário de download) e publica a notificação no tópico **SNS** com o atributo `gestorId` para entrega por e-mail filtrada ao gestor correspondente.

## Estrutura do repositório

```text
.
├── .env.example             # Variáveis de ambiente de exemplo (LocalStack / AWS)
├── docker-compose.yml       # Container LocalStack (sa-east-1, porta 4566)
├── package.json             # Dependências AWS SDK v3 e scripts locais
├── fixtures/                # Vendas fictícias e mensagem SQS de exemplo
├── frontend/                # Espaço reservado para interface web simples (opcional)
├── infra/
│   └── init-aws.sh          # Provisionamento base dos serviços AWS no LocalStack
├── src/
│   ├── geradora/            # Filtro de vendas, geradores CSV/PDF, clientes AWS e handler
│   ├── shared/              # Utilitários compartilhados
│   └── solicitar/           # Lambdas de solicitação e consulta
└── tests/                   # Testes automatizados
```

## Como rodar localmente

### Pré-requisitos

- Node.js (v20+ recomendado)
- Docker e Docker Compose (para o LocalStack)

### Passos

1. **Instale as dependências:**

   ```bash
   npm install
   ```

2. **Configure as variáveis de ambiente:**

   ```bash
   cp .env.example .env
   ```

   > Para apontar para a AWS real futuramente, basta remover ou deixar vazia a variável `AWS_ENDPOINT_URL`.

3. **Execute os testes automatizados:**

   ```bash
   npm test
   ```

4. **Gere os relatórios de amostra localmente (CSV e PDF em `output/`):**

   ```bash
   npm run geradora:local
   ```

5. **Suba o ambiente LocalStack (provisiona automaticamente DynamoDB, SQS/DLQ, S3, SNS e rotas base do API Gateway):**

   ```bash
   python infra/empacotar.py build/lambdas.zip
   docker compose up -d
   ```

   Para acompanhar os logs do provisionamento:

   ```bash
   docker compose logs localstack
   ```

## Lambdas de solicitação e consulta (frente Gabriel Lopes)

Código em `src/solicitar/`. São duas funções, cada uma com seu papel IAM:

| Função | Handler | Rotas | Permissões mínimas |
| --- | --- | --- | --- |
| Solicitação | `src/solicitar/handler.handler` | `POST /relatorios/solicitar` | `dynamodb:PutItem` e `dynamodb:UpdateItem` na tabela `Relatorios`; `sqs:SendMessage` na fila principal |
| Consulta | `src/solicitar/consultar.handler` | `GET /relatorios/{id}` e `GET /relatorios` | `dynamodb:GetItem` e `dynamodb:Query` na tabela `Relatorios`; `s3:GetObject` em `relatorios/*` |

O template de aplicação publica as três rotas no stage `aula`.

Variáveis usadas: `DYNAMODB_TABLE_RELATORIOS`, `SQS_QUEUE_URL` (solicitação), `S3_BUCKET_RELATORIOS` e `PRESIGNED_URL_EXPIRES_SECONDS` (consulta), além de `AWS_ENDPOINT_URL` para o LocalStack.

### Como o gestor é identificado

O `gestorId` nunca vem do corpo da requisição. A função lê, nesta ordem: o authorizer do API Gateway, o cabeçalho `X-Gestor-Id` e, só com `PERMITIR_GESTOR_TESTE=true`, o `GESTOR_TESTE_ID`. Sem gestor, a resposta é `401`. A consulta usa o gestor como chave de partição, então um gestor que tenta abrir o pedido de outro recebe `404`.

### Comportamento

- **Pedido válido:** grava o item com status `PROCESSANDO` e `criadoEm`, envia à fila a mesma mensagem de `fixtures/mensagem-sqs-exemplo.json` e responde `202` com o `id`.
- **Pedido inválido** (mês fora de `YYYY-MM`, departamento vazio ou formato diferente de `csv`/`pdf`): responde `400`, sem gravar nada e sem enviar nada à fila.
- **Falha da SQS:** o pedido gravado é marcado como `ERRO` e a resposta é `503`.
- **Consulta de pedido `CONCLUIDO`:** gera um link temporário novo a cada chamada (1 hora). O banco guarda só o caminho `arquivoS3`.
- **Histórico:** ordem decrescente pela chave de ordenação, `?limite=` de 1 a 50 (padrão 20) e paginação por `?proximo=`.

Na pilha AWS, a identidade vem da chamada assinada com IAM. O guia de infraestrutura detalha as permissões.

### Exemplos de chamada no LocalStack

Os exemplos abaixo também podem ser executados pelo roteiro de apresentação ao final desta página.

```bash
# Solicitar (troque <API> pela URL do stage do API Gateway)
curl -X POST "<API>/relatorios/solicitar" \
  -H "Content-Type: application/json" -H "X-Gestor-Id: gestor-042" \
  -d '{"mes":"2026-10","departamento":"vendas","formato":"csv"}'
# -> 202 {"id":"2026-11-16T20:40:00Z#a1b2c3d4","status":"PROCESSANDO", "consulta":"/relatorios/2026-11-16T20%3A40%3A00Z%23a1b2c3d4", ...}

# Consultar: use o caminho do campo "consulta" (o # vai como %23)
curl "<API>/relatorios/2026-11-16T20%3A40%3A00Z%23a1b2c3d4" -H "X-Gestor-Id: gestor-042"

# Histórico do gestor
curl "<API>/relatorios" -H "X-Gestor-Id: gestor-042"
```

Os testes ficam em `tests/solicitar.test.js` (`npm test`). Um deles confirma o contrato da Etapa 1: a mensagem gerada pela solicitação é aceita e processada pela geradora.

## Apresentação ao vivo no emulador

O [ensaio completo no GitHub Actions](https://github.com/LilVictor39/gerador-assincrono-de-relatorios/actions/runs/46328898326) registra o que mostrar em sala. No passo **Apresentar o fluxo pela API**, os dois pedidos retornaram HTTP 202, aguardaram na fila e apareceram no histórico depois do download por links renovados. No passo **Observar o alarme após três falhas**, o pedido inválido chegou a `ERRO`, a caixa da equipe recebeu o aviso e o pedido seguinte chegou a `CONCLUIDO`.

Na aba **Actions** do GitHub, abra **Demonstração da aula**, clique em **Run workflow** na branch `main` e abra o passo **Apresentar o fluxo pela API**. Cada execução sobe um LocalStack novo e envia pedidos HTTP novos. Os IDs aparecem no log durante o ensaio.

**Para mostrar o relatório no seu Gmail**, configure uma vez os [secrets de Actions do repositório](https://github.com/LilVictor39/gerador-assincrono-de-relatorios/settings/secrets/actions). Clique em **New repository secret** para cada item.

| Nome | Valor |
| --- | --- |
| `DEMO_GMAIL` | Seu endereço completo do Gmail. Essa conta envia e recebe o PDF. |
| `DEMO_GMAIL_APP_PASSWORD` | Uma [senha de app do Google](https://myaccount.google.com/apppasswords), criada na mesma conta com a verificação em duas etapas ativada. |

Na hora da aula, abra [Demonstração da aula](https://github.com/LilVictor39/gerador-assincrono-de-relatorios/actions/workflows/demonstracao.yml), clique em **Run workflow**, selecione `main`, marque **Enviar o PDF desta execução ao meu Gmail** e inicie. Em **Apresentar o fluxo pela API**, mostre o ID da linha `HTTP 202 pdf`. O LocalStack registra o aviso na caixa simulada. O passo seguinte envia uma cópia do PDF pelo Gmail. Quando aparecer **Gmail aceitou o PDF do pedido**, abra a mensagem **Relatório de vendas** no seu Gmail, compare o ID do assunto com o do log e abra o PDF para mostrar a venda `VND-001`. Com a opção desmarcada, os avisos ficam apenas no emulador.

Para apresentar pelo PowerShell, com o LocalStack pronto conforme o [guia da infraestrutura](infra/README.md), execute:

```powershell
$api = (docker compose exec -T localstack awslocal cloudformation describe-stacks --stack-name relatorios-app --query "Stacks[0].Outputs[?OutputKey=='UrlApi'].OutputValue | [0]" --output text).Trim()
node infra/teste-api.mjs $api
```

**Etapa 3.** O teste pausa o gatilho da geradora e espera o estado `Disabled`. Envia um POST para CSV e outro para PDF, consulta cada ID e mostra `PROCESSANDO`. Depois reativa o gatilho, aguarda `CONCLUIDO`, consulta outra vez para obter um novo link e baixa cada arquivo. O histórico deve mostrar os dois IDs, do mais recente ao mais antigo.

**Etapa 4.** Para fazer o POST você mesmo enquanto apresenta, use o comando abaixo no mesmo PowerShell. Mostre o HTTP 202 e guarde o caminho de consulta devolvido pelo servidor.

```powershell
$headers = @{ 'X-Gestor-Id' = 'gestor-042' }
$body = @{ mes = '2026-10'; departamento = 'vendas'; formato = 'csv' } | ConvertTo-Json
$resposta = Invoke-WebRequest -Method Post -Uri "$api/relatorios/solicitar" -Headers $headers -ContentType 'application/json' -Body $body
$resposta.StatusCode
$pedido = $resposta.Content | ConvertFrom-Json
$pedido
$detalhe = Invoke-RestMethod "$api$($pedido.consulta)" -Headers $headers
$detalhe
```

Repita a consulta até aparecer `CONCLUIDO`. Para mostrar o arquivo, o histórico e os e-mails do emulador:

```powershell
$detalhe = Invoke-RestMethod "$api$($pedido.consulta)" -Headers $headers
if ($detalhe.link) { Start-Process $detalhe.link }
(Invoke-RestMethod "$api/relatorios?limite=2" -Headers $headers).pedidos | Format-Table id, status, formato
(Invoke-RestMethod 'http://localhost:4566/_aws/ses').messages | Where-Object { $_.Body.text_part -like "*$($pedido.id)*" } | Select-Object Destination, Body
```
