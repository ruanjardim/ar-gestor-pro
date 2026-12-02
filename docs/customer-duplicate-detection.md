# Detecção de duplicidade de clientes — relatório técnico

Data da implementação: 1º de dezembro de 2026

Branch local exclusiva: `codex/customer-duplicate-detection`

## Resultado

Foi implementado um fluxo preventivo e não destrutivo de identificação de clientes semelhantes usando exclusivamente:

- nome completo;
- telefone;
- WhatsApp.

A verificação ocorre durante o preenchimento do formulário, com debounce de 550 ms, e é obrigatoriamente repetida no backend no instante da criação ou edição. O backend não confia no resultado anterior exibido pela interface.

Operadores podem revisar os pares e confirmar que se trata de pessoas distintas. Nomes e contatos podem ser compartilhados.

## Critérios de normalização e similaridade

### Nome

- conversão para minúsculas em português;
- decomposição Unicode NFD e remoção de diacríticos;
- pontuação transformada em separadores;
- remoção de espaços duplicados;
- comparação da forma integral e da forma sem partículas comuns (`da`, `de`, `do`, `das`, `dos`, `e`);
- distância de Levenshtein para pequenos erros de digitação;
- alinhamento de palavras fora de ordem;
- reconhecimento de iniciais como abreviações.

Os limiares usados pelo motor são:

- `>= 0,84`: alta similaridade do nome;
- `>= 0,58 e < 0,84`: similaridade baixa, apenas informativa;
- `< 0,58`: sem correspondência relevante pelo nome.

### Telefone e WhatsApp

- remoção de máscaras e caracteres não numéricos;
- remoção do prefixo internacional `00`;
- normalização do DDI brasileiro `55`;
- equivalência entre versões de 10 e 11 dígitos quando o número antigo começa com 6, 7, 8 ou 9 após o DDD e a diferença é o acréscimo do nono dígito móvel;
- telefone × telefone;
- WhatsApp × WhatsApp;
- telefone × WhatsApp, nos dois sentidos.

Repetir o mesmo número como telefone e WhatsApp no próprio rascunho não gera conflito. Na edição, o próprio cliente é excluído da comparação.

## Níveis de risco

| Nível    | Regra                                                                                                         | Comportamento                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Baixo    | Similaridade parcial de nome, sem contato coincidente                                                         | Exibe informação discreta e permite salvar normalmente                           |
| Moderado | Nome idêntico/altamente semelhante sem contato, ou qualquer contato coincidente sem alta similaridade de nome | Exige conferência explícita; permite confirmar pessoa distinta com justificativa |
| Alto     | Nome idêntico/altamente semelhante e algum contato coincidente                                                | Impede o salvamento automático; exige confirmação explícita e justificativa      |

Uma confirmação exige justificativa com pelo menos 10 caracteres, a lista atual de conflitos moderados e altos e o identificador da revisão. Se o rascunho ou os registros comparados mudarem, o servidor solicita nova conferência.

## Concorrência, multitenancy e auditoria

- Todas as consultas usam `organization_id`; registros de outra empresa nunca entram na comparação.
- Criações e edições usam `GET_LOCK` do MySQL com uma chave específica por organização.
- A conexão que obtém a trava executa a consulta definitiva e a transação. A transação inclui a gravação do cliente, dos vínculos e da auditoria. Requisições para a mesma empresa verificam a base uma por vez.
- A tabela aditiva `client_duplicate_decisions` registra usuário, empresa, cliente, data/hora, risco, IDs conflitantes, motivos, decisão e justificativa.
- O `audit_logs` existente também recebe as decisões relevantes para a atividade da equipe.

## Interface

O modal “Possível duplicidade de cliente” apresenta:

- código interno;
- nome, telefones e WhatsApp lado a lado;
- campos coincidentes;
- motivos;
- nível de risco;
- ações para utilizar o existente, visualizar o existente, complementar informações, confirmar pessoa distinta ou cancelar.

Ao escolher “Complementar informações”, nome, telefone e/ou WhatsApp conflitantes são destacados no formulário. O layout possui adaptação específica para telas pequenas.

A tela “Meus Clientes” recebeu o botão “Verificar duplicidades”, que gera um relatório somente de leitura para a empresa atual. O relatório não executa correções automáticas.

## Banco de dados e preservação

A migração adiciona `clients.whatsapp` com valor padrão vazio e cria `client_duplicate_decisions`. Os números existentes continuam no telefone principal. As cobranças dão preferência ao WhatsApp explícito e usam o telefone principal quando o campo está vazio.

A consulta de possíveis duplicidades usa nome, telefones e WhatsApp da empresa autenticada. O relatório executa apenas leitura. A migração é executada separadamente pelo script de inicialização.

Quando a hospedagem inicia o Next.js diretamente, a listagem e o relatório continuam consultando os registros existentes antes da migração. A rotina de prontidão aplica as duas alterações aditivas sob a trava de esquema. O campo `checks.customerDuplicates` em `/api/health` confirma a disponibilidade da coluna e da tabela de auditoria.

## Arquivos principais

- `lib/customer-duplicate-detection.ts`: normalização, similaridade, classificação, confirmação e relatório.
- `lib/customer-duplicate-detection-service.ts`: acesso multitenant à base e auditoria estruturada.
- `lib/customer-duplicate-lock.ts`: contrato testável da trava de concorrência.
- `app/api/clients/duplicates/route.ts`: detecção assíncrona, relatório e registro de decisões.
- `app/api/data/route.ts`: validação definitiva dentro da trava antes de criar ou editar.
- `app/customer-duplicate-dialog.tsx`: modal de comparação e relatório.
- `app/gestor-app.tsx`: debounce, formulário, ações e integração visual.
- `db/schema.ts`, `db/index.ts`: WhatsApp, tabela de decisões e trava MySQL por empresa.
- `drizzle/0007_orange_korg.sql`: migração Drizzle aditiva.
- `scripts/run-migrations.mjs`: migração idempotente usada no início da aplicação.
- `tests/customer-duplicate-detection.test.ts`: cenários automatizados.
- `tests/customer-duplicate-detection.integration.mjs`: migração, relatório, concorrência, auditoria e isolamento com banco MariaDB local.

## Validações executadas

- `npx tsc --noEmit`: aprovado.
- `npm test`: 15 testes aprovados, 0 falhas.
- `npm run build`: aprovado com Next.js 16.3.4, incluindo a rota dinâmica `/api/clients/duplicates`.
- Integração local com MariaDB 10.4.32: aprovada. Em oito envios simultâneos na mesma empresa, houve uma gravação e sete respostas de conflito. Um envio idêntico de outra empresa foi aceito de forma independente.
- No teste de integração, a migração foi executada duas vezes. Telefones, dispositivos, categorias e lançamentos conservaram seus vínculos. A exceção com justificativa foi registrada e a edição preservou o WhatsApp omitido por um cliente da API.
- `npx oxlint` nos novos serviços, rotas, componentes e arquivos de banco: aprovado sem erros.
- `git diff --check`: aprovado.

O lint completo do repositório apresenta pendências preexistentes em componentes do Design System e rotas. Os novos módulos foram verificados separadamente.

Para repetir a integração, gere o build e configure `AR_GESTOR_DUPLICATE_TEST_DB_URL` com a URL de uma instância descartável em `127.0.0.1` que permita criar um esquema de teste. Deixe o nome do banco em branco na URL. Em seguida, execute `node --test tests/customer-duplicate-detection.integration.mjs`. O teste cria e remove seu próprio esquema.

## Análise da base existente

Na base fictícia de integração, o relatório encontrou um par de risco alto na primeira empresa e nenhum na segunda. A consulta preservou os registros.

O checkout local está sem conexão à base real. A consulta pelo navegador foi encerrada porque a ferramenta não conseguiu verificar o endereço do painel. A quantidade de conflitos em produção ainda não foi apurada. Com a versão instalada em um ambiente autorizado, o relatório fica em **Meus Clientes → Verificar duplicidades** e em `GET /api/clients/duplicates` para sessões autenticadas.

## Implantação autorizada

1. Criar um backup verificável do banco.
2. Revisar e integrar a branch aprovada.
3. Executar `npm ci --no-audit --no-fund`.
4. Executar `npm test`, `npx tsc --noEmit` e `npm run build`.
5. Em homologação, executar `node scripts/run-migrations.mjs` com as credenciais do banco.
6. Confirmar a coluna `clients.whatsapp` e a tabela `client_duplicate_decisions`.
7. Entrar com usuários de duas empresas e comprovar o isolamento dos resultados.
8. Testar criação, edição, homônimo, contato compartilhado e duas submissões simultâneas.
9. Gerar o relatório da base existente e revisar manualmente os pares encontrados.
10. Somente depois promover a mesma versão para produção.

O comando de inicialização já executa `scripts/run-migrations.mjs` antes de iniciar o servidor, mas a execução explícita em homologação facilita a conferência antes da publicação.

## Rollback

O rollback seguro recomendado é reverter a versão da aplicação e **manter** a coluna e a tabela aditivas. Versões antigas ignoram esses objetos, e mantê-los evita perder WhatsApps e trilhas de auditoria já gravadas.

Se uma remoção física vier a ser obrigatória, primeiro exporte `clients.whatsapp` e `client_duplicate_decisions`, interrompa gravações, confirme que a versão antiga está ativa e só então prepare uma migração destrutiva separada, revisada e autorizada. Essa remoção não faz parte desta implementação.
