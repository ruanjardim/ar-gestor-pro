# Central de Cobranças por WhatsApp

O AR Gestor Pro usa o cron existente de `scripts/run-billing-push.mjs` para processar a fila. O cron faz uma chamada autenticada ao próprio AR Gestor Pro. As tarefas de outros sites da hospedagem seguem independentes.

## Configurar a conta

No ambiente do AR Gestor Pro na Hostinger, cadastre `WHATSAPP_ORGANIZATION_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` e `WHATSAPP_BUSINESS_ACCOUNT_ID` para o número comercial da empresa. O token da Meta precisa das permissões `whatsapp_business_messaging` e `whatsapp_business_management`. Uma conexão oficial já salva e criptografada pelo AR Gestor Pro pode ser validada pela mesma empresa.

Cadastre `META_APP_SECRET` e `WHATSAPP_WEBHOOK_VERIFY_TOKEN` no servidor. Se usar `META_APP_ID`, a verificação consulta se esse aplicativo específico está inscrito na conta do WhatsApp Business. Na Meta, configure o callback `https://argestorpro.com.br/api/whatsapp/webhook`, inscreva o campo `messages` e vincule o aplicativo à conta do WhatsApp Business.

Abra **Financeiro → Central de Cobranças → Configurações**. Os textos, nomes e exemplos posicionais dos modelos estão na seção **Modelos de utilidade**. Cadastre-os na Meta como utilidade, em Português (Brasil). Quando a Meta concluir a aprovação, clique em **Verificar conexão e modelos**. Registre a autorização de cada cliente no cadastro e habilite a automação na empresa e no cliente.

## Horários e retorno de entrega

- Os lembretes seguem D−3, D−2, D−1 e o dia do vencimento. Cada regra começa configurada para 09h00 no horário de Brasília. Vencimentos antigos permanecem consultáveis.
- Confirmações de pagamento usam o lançamento efetivamente registrado, a partir do horário configurado. A nova data é incluída quando a renovação está registrada na assinatura. Ocorrências anteriores à autorização ou ativação ficam fora da fila.
- A resposta da Meta à tentativa de envio aparece como **Aceita pela Meta**. As confirmações assinadas do webhook atualizam a linha para enviada, entregue, lida ou com falha. Uma resposta indefinida aguarda reconciliação pelo webhook. Recusas por limite têm novas tentativas espaçadas e com limite de quantidade.
- Quando o cliente pede **SAIR**, o AR Gestor Pro registra a revogação e cancela os envios pendentes para o número associado. A autorização também pode ser revogada pelo cadastro.

[Cloud API da Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/) · [Assinatura do webhook](https://developers.facebook.com/docs/graph-api/webhooks/getting-started) · [Política de mensagens do WhatsApp](https://business.whatsapp.com/policy)
