# Infraestrutura e integração do Victor

A [base](template.yaml) define SQS, DLQ, DynamoDB e o bucket privado. A [aplicação](aplicacao.yaml) conecta o código do trio ao API Gateway REST e cria quatro Lambdas, seus papéis IAM, os grupos de logs com retenção de 14 dias, o tópico de relatórios e o alarme operacional. A região da demonstração é `sa-east-1`.

| Entrada | Função | Permissões de dados |
| --- | --- | --- |
| `POST /relatorios/solicitar` | Solicitar | Registrar o pedido e falhas de envio na tabela, enviar à fila principal. |
| `GET /relatorios/{id}` e `GET /relatorios` | Consultar | Ler a tabela por gestor e assinar downloads em `relatorios/*`. |
| Fila principal, lote de uma mensagem | Geradora | Consumir a fila, gravar e assinar o relatório, atualizar o pedido e publicar no SNS. |
| DLQ, lote de uma mensagem | Falhas | Consumir a DLQ, arquivar a mensagem em `falhas/*` e atualizar pedidos que ainda estão em processamento. |

## Demonstração no LocalStack

Use Node.js 22+, Docker com contêineres Linux e Python 3. A região, os nomes dos recursos e os dados fictícios estão em `.env.example`. Na raiz do repositório, no PowerShell:

```powershell
npm ci
npm test
py -3 infra/empacotar.py build/lambdas.zip
docker compose up -d
docker compose logs -f localstack
```

O LocalStack 3.8 da equipe usa o runtime Node.js 20 apenas na simulação. Na AWS, a pilha usa Node.js 22.

Aguarde a saída `UrlApi` da pilha `relatorios-app`. O ZIP precisa incluir o SDK, os módulos ES e as vendas fictícias. O script de inicialização usa o hash do ZIP como chave, para que uma alteração de código seja reconhecida pelo CloudFormation. Após editar as funções, gere o ZIP novamente e execute `docker compose restart localstack`.

```powershell
$api = docker compose exec -T localstack awslocal cloudformation describe-stacks --stack-name relatorios-app --query "Stacks[0].Outputs[?OutputKey=='UrlApi'].OutputValue | [0]" --output text
node infra/teste-api.mjs $api.Trim()
```

O teste solicita CSV e PDF, consulta o ID até obter `CONCLUIDO`, baixa os arquivos e confere que apenas a venda `VND-001` entrou no fechamento. Também consulta o histórico e verifica o 404 para outro gestor. Anote o ID impresso para localizá-lo nos logs. No emulador, o cabeçalho `X-Gestor-Id` identifica o gestor de teste.

## Falha persistente e aviso à equipe

Cada pedido pode ser recebido três vezes na fila principal. Ao chegar à DLQ, a função Falhas arquiva o corpo original em `falhas/<messageId>.json` antes de confirmar o consumo. O arquivo de diagnóstico permanece por 14 dias. O histórico passa de `PROCESSANDO` para `ERRO` mediante atualização condicional. Uma entrega duplicada preserva o estado final existente. Uma falha no arquivamento ou na atualização do banco deixa a mensagem disponível para nova tentativa.

O alarme considera mensagens visíveis e recebidas na DLQ, inclusive quando a função consome a falha antes da próxima medição de profundidade. O tópico da equipe recebe a transição para alarme. Os relatórios expiram após sete dias. Seus links seguem pelo tópico de relatórios com o filtro de assinatura `gestorId`.

Para demonstrar apenas o redirecionamento em memória, instale as dependências de teste e execute:

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python -m pip install -r infra/requirements-teste.txt
.\.venv\Scripts\cfn-lint -t infra/template.yaml infra/aplicacao.yaml -r sa-east-1
.\.venv\Scripts\python infra/teste_filas.py
.\.venv\Scripts\python infra/teste_integracao.py
```

O último comando exercita os quatro handlers e o SDK da AWS contra um servidor Moto na máquina. O teste injeta três falhas, verifica o arquivo de diagnóstico e o estado `ERRO`, e em seguida processa um CSV e um PDF válidos. Duas filas de teste representam gestores diferentes e permitem conferir o filtro do SNS. A execução no Moto chama os handlers diretamente. O teste com `teste-api.mjs` cobre o stage HTTP e o acionamento automático no LocalStack. A entrega na caixa de e-mail depende de uma assinatura confirmada na AWS.

## Implantação na conta AWS da aula

A partir da raiz, com o ZIP gerado, AWS CLI e Git Bash ou Bash, execute `bash infra/deploy-aws.sh`. O script cria ou atualiza as pilhas `relatorios-aula` e `relatorios-app` em São Paulo e exibe o endereço do stage `aula`.

Na AWS, as três rotas exigem assinatura SigV4 e a permissão `execute-api:Invoke` do chamador. A função usa o ARN autenticado presente em `requestContext.identity.userArn` como identificador do gestor. Para repetir a demonstração com histórico estável, use a mesma identidade e, ao assumir um papel, o mesmo nome de sessão. O sistema que chama a API pode assinar a requisição com seu SDK AWS.

Configure `GESTOR_ID` com esse ARN e `EMAIL_GESTOR` com o endereço de teste para criar a assinatura filtrada. Use `EMAIL_EQUIPE` para os alertas operacionais. O titular de cada endereço confirma a assinatura no e-mail enviado pelo SNS. Sem endereço, a pilha cria os tópicos e o alarme e permite configurar assinaturas depois. Para outro gestor, crie outra assinatura com um filtro para seu próprio ID.
