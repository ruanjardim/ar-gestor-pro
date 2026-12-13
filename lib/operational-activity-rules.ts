import type { NotificationAudience } from './notification-audience.ts';

type ActivityRule = { title: string; audience: NotificationAudience; destination: 'client' | 'finance' | 'dashboard' };

const client = (title: string): ActivityRule => ({ title, audience: 'organization', destination: 'client' });
const subscription = (title: string): ActivityRule => ({ title, audience: 'subscription', destination: 'client' });
const finance = (title: string): ActivityRule => ({ title, audience: 'finance', destination: 'finance' });
const workspace = (title: string, audience: NotificationAudience = 'organization'): ActivityRule =>
  ({ title, audience, destination: 'dashboard' });

// Only completed business actions are eligible. Audit details can contain private data.
const rules: Readonly<Record<string, ActivityRule>> = {
  create_client: client('Cliente cadastrado'),
  update_client: client('Cadastro de cliente atualizado'),
  delete_client: workspace('Cliente excluído'),
  set_client_block: client('Acesso do cliente atualizado'),
  set_client_billing_relief: subscription('Isenção da assinatura atualizada'),
  subscription_price: subscription('Valor da assinatura atualizado'),
  subscription_renew: subscription('Assinatura renovada'),
  subscription_advance: subscription('Cobertura da assinatura atualizada'),
  subscription_due: subscription('Vencimento da assinatura alterado'),
  subscription_cycle: subscription('Periodicidade da assinatura alterada'),
  subscription_credit: subscription('Crédito concedido na assinatura'),
  subscription_reverse_payment: subscription('Pagamento estornado'),
  create_financial_transaction: finance('Lançamento financeiro registrado'),
  update_financial_transaction: finance('Lançamento financeiro atualizado'),
  settle_financial_transaction: finance('Baixa financeira registrada'),
  delete_financial_transaction: finance('Lançamento financeiro excluído'),
  finance_schedule: finance('Conta agendada'),
  finance_revise: finance('Conta revisada'),
  finance_postMovement: finance('Movimentação financeira registrada'),
  finance_settle: finance('Baixa financeira registrada'),
  finance_cancel: finance('Conta cancelada'),
  finance_reverse: finance('Estorno financeiro registrado'),
  finance_transfer: finance('Transferência registrada'),
  finance_reconcile: finance('Conciliação financeira atualizada'),
  finance_adjustBalance: finance('Ajuste de saldo registrado'),
  finance_account: finance('Conta financeira atualizada'),
  finance_classification: finance('Classificação financeira atualizada'),
  finance_reclassify: finance('Lançamento financeiro reclassificado'),
  finance_attach: finance('Comprovante anexado'),
  finance_linkAppExpense: finance('Custo de aplicativo vinculado'),
  finance_appLicense: finance('Licença de aplicativo atualizada'),
  finance_document_schedule: finance('Conta agendada por documento'),
  finance_document_postMovement: finance('Movimentação registrada por documento'),
  finance_document_settle: finance('Baixa registrada por documento'),
  finance_document_link: finance('Documento vinculado ao lançamento'),
  finance_document_replace: finance('Comprovante substituído'),
  finance_document_delete: finance('Comprovante excluído'),
  efi_pix_review: finance('Pagamento Pix requer revisão'),
  efi_pix_link: finance('Recebimento Pix conciliado'),
  efi_pix_unallocated: finance('Recebimento Pix registrado para conciliação'),
  efi_pix_fee: finance('Tarifa Pix conciliada'),
  create_category: workspace('Categoria cadastrada'),
  delete_category: workspace('Categoria excluída'),
  create_note: workspace('Nota registrada'),
  delete_note: workspace('Nota excluída'),
  save_settings: workspace('Configurações do sistema atualizadas', 'master'),
  create_user: workspace('Colaborador cadastrado', 'master'),
  set_user_status: workspace('Status de colaborador alterado', 'master'),
  set_user_role: workspace('Permissão de colaborador alterada', 'master'),
  set_finance_access: workspace('Acesso ao Financeiro alterado', 'platform'),
  reset_user_password: workspace('Senha de colaborador redefinida', 'master'),
  change_password: workspace('Sua senha foi alterada', 'personal'),
  create_organization: workspace('Empresa cadastrada', 'platform'),
  set_organization_status: workspace('Status da empresa alterado', 'platform'),
  set_organization_plan: workspace('Plano da empresa alterado', 'platform'),
  confirm_whatsapp_manual: client('Envio de cobrança pelo WhatsApp confirmado'),
  whatsapp_collection_manual: subscription('Envio de cobrança pelo WhatsApp programado'),
  whatsapp_collection_rules: workspace('Regras de cobrança pelo WhatsApp atualizadas', 'subscription'),
  whatsapp_collection_verify: workspace('Conexão de cobrança pelo WhatsApp verificada', 'subscription'),
  whatsapp_collection_grant: subscription('Autorização para cobrança registrada'),
  whatsapp_collection_revoke: subscription('Autorização para cobrança revogada'),
  whatsapp_collection_automatic: subscription('Cobrança automática atualizada'),
};

export function operationalActivityRule(action: string) {
  return Object.hasOwn(rules, action) ? rules[action] : undefined;
}
