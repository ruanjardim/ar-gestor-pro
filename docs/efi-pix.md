# Pix Efí no AR Gestor Pro

## Infraestrutura e escopos

Em **Financeiro → Central de Cobranças → Pix Efí**, os usuários com acesso ao Financeiro podem emitir cobranças e consultar os recebimentos. A integração vincula o TXID à empresa, ao cliente e ao ciclo. A baixa usa a regra de renovação existente, registra o crédito na conta escolhida, cancela o lembrete daquele ciclo e enfileira o aviso no sino e no Web Push. Os recebimentos manuais continuam disponíveis. O Pix funciona independentemente da configuração do WhatsApp.

- Os escopos atuais cobrem cobrança imediata, consulta do Pix, QR Code e gerenciamento do webhook. O diagnóstico verifica `cob.write`, `cob.read`, `pix.read` e `payloadlocation.read`. O webhook usa também `webhook.read` e `webhook.write`. [Credenciais e escopos](https://dev.efipay.com.br/docs/api-pix/credenciais/) · [Cobranças imediatas](https://dev.efipay.com.br/docs/api-pix/cobrancas-imediatas/) · [QR Code](https://dev.efipay.com.br/docs/api-pix/payload-locations/)
- O vencimento exibido é o do ciclo no AR Gestor Pro. A validade do QR Code vai até o fim do quinto dia após o vencimento, com pelo menos 24 horas a partir da emissão. O vencimento no título bancário CobV exige `cobv.write`, `cobv.read` e dados do devedor. [Cobranças com vencimento](https://dev.efipay.com.br/docs/api-pix/cobrancas-com-vencimento/)
- A tarifa pode vir da Efí em `gnExtras.tarifa` quando disponível. Na ausência dela, o valor líquido fica **a conciliar**. Abra **Conciliar tarifa pelo extrato** e informe a tarifa efetiva, a data e a referência, inclusive R$ 0,00 quando o extrato confirmar isenção. O extrato automatizado de conciliação da Efí exige `gn.reports.write` e `gn.reports.read`. [Tarifa no callback](https://dev.efipay.com.br/docs/api-pix/webhooks/) · [Extrato de conciliação](https://dev.efipay.com.br/docs/api-pix/endpoints-exclusivos-efi/)

O Node.js 22 usa o P12 no OAuth e nas chamadas HTTPS à Efí. A consulta agendada usa o cron e os recursos já disponíveis no plano Business. Uma tarifa bancária depende do contrato da conta Efí. [Consulta de Pix](https://dev.efipay.com.br/docs/api-pix/gestao-de-pix/) · [Cron da Hostinger](https://www.hostinger.com/support/how-to-run-cron-jobs-for-node-js-websites-at-hostinger/)

## Configuração da homologação

Use um aplicativo de homologação do AR Gestor Pro com **banco MySQL separado e clientes fictícios**. Vincule esse aplicativo à branch `codex/efi-pix-homologacao`. Cadastre a conta de teste em **Financeiro → Contas bancárias e caixas**. Confira os identificadores da empresa e da conta em `organizations.id` e `finance_accounts.id`, no banco da homologação.

1. No hPanel, abra **Sites → Gerenciar** no aplicativo de homologação. Em **Avançado → Acesso SSH**, obtenha os dados para SFTP. Crie um diretório privado persistente, por exemplo `/home/<usuario>/domains/<dominio-de-homologacao>/efi-pix-private`, fora de `public_html`, `hbuilds` e do código implantado. Envie o P12 de homologação por SFTP. Restrinja o diretório a modo 700 e o arquivo a 600. [Gerenciamento de arquivos na Hostinger](https://www.hostinger.com/support/files-management/)
2. No dashboard desse aplicativo, abra **Variáveis de ambiente**. Preencha os campos diretamente a partir do Bitwarden e use o caminho absoluto do certificado exibido no SSH. Aplique as alterações depois de conferir o banco e a conta de destino. [Variáveis de ambiente no hPanel](https://www.hostinger.com/support/how-to-edit-or-add-environment-variables-after-deployment/)

| Variável | Valor na homologação |
| --- | --- |
| `EFI_PIX_ENABLED` | `when-ready` no site temporário da Hostinger preparado para a homologação, ou `true` em homologação configurada |
| `EFI_PIX_ENV` | `sandbox` |
| `EFI_PIX_ALLOW_PRODUCTION` | `false` |
| `EFI_PIX_SANDBOX_DATABASE` | Nome exato do banco de teste, igual ao usado em `DATABASE_URL` ou `DB_NAME` |
| `EFI_PIX_ORGANIZATION_ID` | ID numérico da empresa de teste |
| `EFI_PIX_ACCOUNT_ID` | ID numérico da conta bancária Efí da empresa de teste |
| `EFI_PIX_CLIENT_ID` | Client ID de homologação da aplicação Efí |
| `EFI_PIX_CLIENT_SECRET` | Client Secret de homologação guardado no Bitwarden |
| `EFI_PIX_KEY` | Chave Pix aleatória reconhecida pela Efí para a conta e o ambiente |
| `EFI_PIX_P12_PATH` | Caminho absoluto do arquivo P12 privado de homologação |
| `EFI_PIX_P12_PASSPHRASE` | Senha do P12 quando o arquivo tiver uma |
| `EFI_PIX_LINK_SECRET` | 32 bytes aleatórios em hexadecimal, total de 64 caracteres. A troca invalida os links emitidos |
| `AR_GESTOR_AUTOMATION_ORIGIN` | Origem HTTPS exclusiva da homologação, por exemplo `https://<dominio-de-homologacao>` |
| `EFI_PIX_WEBHOOK_SECRET` | Vazio para consulta por cron. Para relay mTLS, use um segundo segredo de 64 caracteres hexadecimais, idêntico nos dois serviços |
| `EFI_PIX_WEBHOOK_PUBLIC_URL` | Vazio para consulta por cron. Use `https://<host-do-relay>/efi` somente após validar o mTLS de entrada |

Gere os segredos aleatórios com `openssl rand -hex 32` em um terminal seu e guarde-os no Bitwarden. Mantenha o certificado, Client Secret e chaves fora do Git, dos logs, do navegador e dos arquivos públicos.

## Cron e webhook

Na Hostinger Business, use por padrão a consulta pelo cron. Em **Sites → Gerenciar → Avançado → Cron Jobs**, mantenha a execução do script `scripts/run-billing-push.mjs` no aplicativo correspondente. A rotina usa a origem e o `AUTOMATION_SECRET` do mesmo ambiente. O script de homologação exige uma origem própria. Use a frequência existente do AR Gestor Pro, de um minuto, e confira os resultados do processamento. O intervalo observado depende do volume de cobranças e dos limites da Efí. [Cron na Hostinger](https://www.hostinger.com/support/how-to-run-cron-jobs-for-node-js-websites-at-hostinger/)

Em um site temporário preparado com `scripts/efi-pix-homologation.mjs`, o cron cria apenas cadastros fictícios no banco dedicado, confere a pasta privada e ajusta o P12 do próprio usuário do serviço para modo 600. A opção `--smoke` prepara as cobranças da homologação oficial da Efí depois de confirmar a conexão. O agendamento normal confere os pagamentos. O teste registra somente estados e quantidades, sem dados de credenciais ou do certificado.

O webhook da Efí exige autenticação do certificado na entrada TLS. O Next.js da Hostinger recebe HTTP já processado pelo proxy HTTPS do serviço gerenciado. A documentação do plano não oferece um listener dedicado para exigir o certificado da Efí. O receptor interno aceita apenas a indicação assinada pelo relay e consulta a Efí antes de baixar a cobrança. [Limites do Node.js na Hostinger](https://www.hostinger.com/support/hostinger-node-js-limits-for-web-and-cloud-plans/) · [Webhook mTLS da Efí](https://dev.efipay.com.br/docs/api-pix/webhooks/)

Se já houver uma entrada HTTPS dedicada que suporte mTLS, use `scripts/efi-pix-webhook-relay.mjs`. Configure `EFI_PIX_RELAY_TLS_CERT_PATH`, `EFI_PIX_RELAY_TLS_KEY_PATH`, `EFI_PIX_RELAY_CA_PATH` com a cadeia pública da Efí do mesmo ambiente, `EFI_PIX_RELAY_PORT` e `EFI_PIX_RELAY_BIND` quando aplicáveis, `EFI_PIX_RELAY_TARGET=https://<aplicativo>/api/finance/pix/webhook` e `EFI_PIX_WEBHOOK_SECRET`. Depois de confirmar a exigência de certificado do cliente, use **Pix Efí → Testar conexão → Cadastrar webhook mTLS**. O cadastro preserva um webhook diferente já existente para a chave.

## Conferência da homologação

1. Em **Pix Efí → Testar conexão**, confirme o ambiente, a conta de destino e os escopos retornados pelo OAuth.
2. Emita uma mensalidade fictícia entre R$ 0,01 e R$ 10,00 para a confirmação pelo sandbox e outra acima de R$ 10,00 para o cenário pendente. Confira QR Code, Pix Copia e Cola, status e link público. [Simulação na Efí](https://dev.efipay.com.br/docs/api-pix/cobrancas-imediatas/)
3. Confira a baixa, o crédito na conta, a renovação, o cancelamento do lembrete e o aviso ao administrador. Em caso de valor divergente ou pagamento manual, consulte o EndToEnd na cobrança. Vincule um lançamento da mesma conta e cliente, ou registre o valor sem renovar quando a assinatura exigir revisão. O histórico registra cobrado, recebido, tarifa e líquido.

## Publicação e recuperação

As migrações criam três tabelas Pix e podem ser repetidas. Antes de aprovar o deploy, guarde uma cópia do banco **do AR Gestor Pro** em **Backups → Restaurar e baixar → Backups do banco** e confira a restauração em um banco separado. Registre a revisão ativa. A referência anterior à integração é `v0.8.1`. Após aprovação específica, a ativação usa a conta e credenciais do ambiente real e exige `EFI_PIX_ENV=production` e `EFI_PIX_ALLOW_PRODUCTION=true`. [Backups na Hostinger](https://www.hostinger.com/support/5981435-how-to-download-backups-at-hostinger/)

Para interromper novas emissões e a automação, desative `EFI_PIX_ENABLED` no ambiente afetado. Antes de voltar a uma revisão anterior, confira na Efí os títulos ativos e os Pix recebidos desde a última consulta. A reversão de código preserva as tabelas Pix e os lançamentos gravados. Use uma restauração separada para recuperação pontual e preserve os registros posteriores ao backup.
