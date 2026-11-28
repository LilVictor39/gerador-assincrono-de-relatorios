# Gerador Assíncrono de Relatórios

Sistema para geração assíncrona de relatórios mensais de vendas em **CSV** ou **PDF** na arquitetura AWS (`sa-east-1`), com suporte a execução local via **LocalStack**.

## Problema resolvido

Gerar relatórios com filtragem e formatação de arquivos diretamente dentro de uma requisição HTTP pode causar lentidão e *timeout* para o usuário. Para evitar isso, o sistema desacopla a **solicitação imediata** da **geração em segundo plano**: o gestor recebe um identificador na hora e é avisado por e-mail com um link temporário assim que o arquivo fica pronto.

## Integrantes

- Gabriel Lopes
- Gabriel Alves
- Victor da Mata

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
   docker compose up -d
   ```

   Para acompanhar os logs do provisionamento:

   ```bash
   docker compose logs localstack
   ```
