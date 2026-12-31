'use client';

import { type SyntheticEvent, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  AlarmClock, ArrowLeft, BarChart3, Bell, Building2, CalendarDays, ChevronDown, ChevronRight,
  CreditCard, Download, FileText, FileUp, Gem, Gift, Info, KeyRound, Landmark, LayoutDashboard, LogOut,
  Lock, MessageCircle, MessagesSquare, MoreHorizontal, Pencil, Plus, RefreshCw, Search, Settings,
  ShieldCheck, StickyNote, Tags, Trash2, Unlock, UserPlus, Users, WalletCards, X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel,
  SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem,
  SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, SidebarProvider, SidebarTrigger, useSidebar,
} from '@/components/ui/sidebar';
import WhatsAppPanel, { ClientCollectionSettings, NewCollectionConsent, type BillingClient } from '@/app/whatsapp-panel';
import FinancePanel from '@/app/finance-panel';
import SubscriptionDialog, { type SubscriptionView } from '@/app/subscription-dialog';
import ClientDevicesEditor from '@/app/client-devices-editor';
import ClientPhonesEditor from '@/app/client-phones-editor';
import ClientRegistrationBilling from '@/app/client-registration-billing';
import { CustomerDuplicateDialog, CustomerDuplicateReportDialog } from '@/app/customer-duplicate-dialog';
import { DashboardOverview } from '@/components/dashboard/dashboard-overview';
import { NotificationCenter } from '@/components/dashboard/notification-center';
import { NotificationPreferences } from '@/components/dashboard/notification-preferences';
import { PortfolioChart } from '@/components/finance/finance-charts';
import { BillingWhatsAppDialog, type BillingWhatsAppDraft } from '@/app/billing-whatsapp-dialog';
import { BrandLockup } from '@/components/brand-mark';
import { ClientRegistryTable } from '@/components/clients/client-registry-table';
import { AboutSystem, VersionLabel } from '@/components/release-info';
import { OperationalTable, compareTableText, type TableOrdering } from '@/components/operational-table';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { useTheme } from '@/components/theme/theme-provider';
import { saoPauloDateKey } from '@/lib/business-date';
import { emptyClientDevice, parseLegacyClientDevices, type ClientDeviceInput } from '@/lib/client-device';
import { emptyClientPhone, type ClientPhoneInput } from '@/lib/client-phone';
import { clientDueNoticeChoices, clientDueNoticeDays, clientDueNoticeKey, clientDueTiming, clientLastPaymentDate, listClientsByDueDate, type ClientDueFilter } from '@/lib/client-due-list';
import { clientDisplayStatus, dateKey, daysUntil, isBillingReliefActive, overdueDays, PAYMENT_GRACE_DAYS, type ClientBillingStatus, type ClientBlockStatus } from '@/lib/client-status';
import { canOpenDashboardView, dashboardPagePath, dashboardPath, parseDashboardPage, type DashboardView as View } from '@/lib/dashboard-navigation';
import { dashboardBuckets, type DashboardFilter } from '@/lib/dashboard-metrics';
import { billingAlertText, billingAlertType, summarizeBillingAlerts } from '@/lib/billing-alerts';
import { parseNotificationPath, type NotificationDestination } from '@/lib/system-notifications';
import { financeSections, type FinanceAccount, type FinanceSection } from '@/lib/enterprise-finance';
import type {
  CustomerDuplicateDetection,
  CustomerDuplicateMatch,
  CustomerDuplicateMatchedField,
  CustomerDuplicateReportItem,
} from '@/lib/customer-duplicate-detection';

export type CurrentUser = { id:number; organizationId:number; organizationName:string; name:string; email:string; role:'master'|'member'; platformAdmin:boolean; financeAccess:boolean };
type TeamUser = { id:number; name:string; email:string; role:string; status:string; platformAdmin:boolean; financeAccess:boolean; createdAt:string; lastLoginAt:string|null };
type AuditEntry = { id:number; action:string; entityType:string; details:string; createdAt:string; userName:string };
type TeamData = { users:TeamUser[]; audit:AuditEntry[] };
type ActivityFilter = 'all'|'clients'|'team';
type Category = { id:number; name:string };
type Client = BillingClient & {
  registryCode:number|null; email?:string|null;
  blockStatus:ClientBlockStatus; blockedAt:string|null; lastPaidAt:string|null;
  billingStatus:ClientBillingStatus; billingReason:string; billingStartedAt:string|null; billingEndsAt:string|null;
  phones:Array<ClientPhoneInput&{id:number}>;
  devices:Array<ClientDeviceInput&{id:number}>;
};
type BillingReliefMode = 'exempt_until'|'exempt_indefinite';
type Note = { id:number; title:string; content:string; createdAt:string };
type DataState = { clients:Client[]; categories:Category[]; notes:Note[]; settings:Record<string,string>; licenseAccounts?:FinanceAccount[]|null };
type ApprovedDuplicateResolution = { fingerprint:string; justification:string; conflictIds:number[] };
type Organization = { id:number; name:string; slug:string; status:string; plan:string; createdAt:string; users:number; clients:number };
type WebMcpTool = {
  name:string;
  description:string;
  inputSchema:Record<string,unknown>;
  execute:(input:Record<string,unknown>)=>unknown;
};
type WebMcpDocument = Document & {
  modelContext?: { registerTool:(tool:WebMcpTool,options?:{signal?:AbortSignal})=>Promise<void>|void };
};

const views: Array<{key:View; label:string; icon:typeof LayoutDashboard}> = [
  {key:'dashboard',label:'Dashboard',icon:LayoutDashboard},{key:'clients',label:'Meus Clientes',icon:Users},
  {key:'categories',label:'Categorias',icon:Tags},{key:'search',label:'Busca',icon:Search},
  {key:'due',label:'Vencimentos',icon:CalendarDays},{key:'notes',label:'Bloco de Notas',icon:StickyNote},
  {key:'reports',label:'Relatórios PDF',icon:FileText},{key:'charts',label:'Inteligência de Negócios',icon:BarChart3},
  {key:'reminders',label:'Dias de Cobrança',icon:AlarmClock},{key:'export',label:'Exportar',icon:FileUp},
  {key:'whatsapp',label:'Cobranças WhatsApp',icon:MessageCircle},{key:'messages',label:'Gerenciar Mensagens',icon:MessagesSquare},
  {key:'pix',label:'PIX',icon:Gem},{key:'finance',label:'Financeiro',icon:Landmark},{key:'billing',label:'Assinatura',icon:CreditCard},
  {key:'organizations',label:'Empresas',icon:Building2},
  {key:'team',label:'Equipe',icon:UserPlus},{key:'profile',label:'Perfil',icon:Settings},
  {key:'about',label:'Sobre o sistema',icon:Info},
];

const clientBillingOrdering: TableOrdering<Client>[] = [
  { key: 'due', label: 'Vencimento mais antigo', compare: (a, b) => compareTableText(a.dueDate, b.dueDate) },
  { key: 'amount', label: 'Maior valor', compare: (a, b) => (b.cycleAmount ?? b.amount) - (a.cycleAmount ?? a.amount) },
];
const dueBillingOrdering = clientBillingOrdering.filter(order => order.key !== 'due');
const registryFilters: Record<DashboardFilter, string> = {
  all: 'Todos', late: 'Vencidos', today: 'Vencendo hoje', next: 'Próximos 7 dias',
  ok: 'Em dia', relief: 'Cortesias e isentos',
};
const advancedClientStatuses = [
  'Todos', 'Cortesia', 'Isento', 'Pago', 'Cobertura paga', 'Pago antecipadamente',
  'Carência 1/5', 'Carência 2/5', 'Carência 3/5', 'Carência 4/5', 'Carência 5/5',
  'Bloqueio temporário', 'Bloqueio definitivo', 'Hoje', 'Próximo', 'Em dia',
];
const teamOrdering: TableOrdering<TeamUser>[] = [
  { key: 'name', label: 'Nome (A–Z)', compare: (a,b) => compareTableText(a.name,b.name) },
  { key: 'access', label: 'Acesso mais recente', compare: (a,b) => (b.lastLoginAt ?? '').localeCompare(a.lastLoginAt ?? '') },
];
const organizationOrdering: TableOrdering<Organization>[] = [
  { key: 'name', label: 'Empresa (A–Z)', compare: (a,b) => compareTableText(a.name,b.name) },
  { key: 'clients', label: 'Mais clientes', compare: (a,b) => b.clients-a.clients },
];

const emptyData:DataState={clients:[],categories:[],notes:[],settings:{}};
export const clientRegistrationPath = '/dashboard/clientes/novo';
const defaults={
  dueMessage:'Olá {nome}, lembramos que sua cobrança vence em {vencimento}, no valor de {valor}.\n\nPIX: {pix_chave}\nRecebedor: {pix_recebedor}\nBanco: {pix_banco}\nConta: {pix_conta}',
  lateMessage:'Olá {nome}, sua cobrança venceu em {vencimento}, no valor de {valor}.\n\nPIX: {pix_chave}\nRecebedor: {pix_recebedor}\nBanco: {pix_banco}\nConta: {pix_conta}',
  renewMessage:'Olá {nome}, sua renovação foi registrada. Novo vencimento: {vencimento}. Valor: {valor}.\n\nPIX: {pix_chave}\nRecebedor: {pix_recebedor}',
};
const money=(value:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(value);
const diffDays=daysUntil;
function formText(form: FormData, key: string) {
  const value = form.get(key);
  return typeof value === 'string' ? value : '';
}
const hasAccessBenefit=(client:Client)=>isBillingReliefActive(client)
  || Boolean(client.coverage?.kind&&client.coverage.kind!=='paid'&&client.coverage.accessUntil&&client.coverage.accessUntil>=saoPauloDateKey());
const activityLabels:Record<string,string>={
  login:'Entrou no sistema',logout:'Saiu do sistema',change_password:'Alterou a própria senha',
  create_user:'Cadastrou colaborador',set_user_status:'Alterou o status do colaborador',
  set_user_role:'Alterou a permissão do colaborador',reset_user_password:'Redefiniu a senha do colaborador',
  set_finance_access:'Alterou o acesso ao financeiro',create_financial_transaction:'Criou lançamento financeiro',
  update_financial_transaction:'Editou lançamento financeiro',delete_financial_transaction:'Excluiu lançamento financeiro',
  settle_financial_transaction:'Baixou lançamento planejado',reconcile_financial_balance:'Conciliou o saldo financeiro',
  create_client:'Cadastrou cliente',update_client:'Editou cliente',delete_client:'Excluiu cliente',renew_client:'Renovou cliente',set_client_block:'Alterou bloqueio do cliente',
  customer_duplicate_blocked:'Cadastro bloqueado por possível duplicidade',customer_duplicate_confirmed_distinct:'Confirmou cliente distinto',
  customer_duplicate_use_existing:'Utilizou cliente existente',customer_duplicate_view_existing:'Visualizou cliente semelhante',customer_duplicate_complement_information:'Revisou informações de possível duplicidade',customer_duplicate_cancelled:'Cancelou cadastro com possível duplicidade',
  set_client_billing_relief:'Alterou cortesia ou isenção do cliente',
  subscription_advance:'Registrou pagamento antecipado',subscription_credit:'Concedeu crédito de acesso',
  subscription_cycle:'Alterou periodicidade da assinatura',subscription_due:'Alterou vencimento da assinatura',
  subscription_renew:'Registrou recebimento e renovou a assinatura',subscription_price:'Alterou valor mensal da assinatura',
  create_category:'Criou categoria',delete_category:'Excluiu categoria',create_note:'Criou nota',delete_note:'Excluiu nota',save_settings:'Salvou configurações',
  create_organization:'Criou empresa',set_organization_status:'Alterou status da empresa',set_organization_plan:'Alterou plano da empresa',
  save_whatsapp_connection:'Configurou WhatsApp',test_whatsapp_connection:'Testou conexão do WhatsApp',remove_whatsapp_connection:'Removeu conexão do WhatsApp',
  send_whatsapp:'Enviou cobrança pelo WhatsApp',send_whatsapp_test:'Enviou teste pelo WhatsApp',run_whatsapp_automation:'Executou automação de cobranças',
  confirm_whatsapp_manual:'Confirmou envio manual pelo WhatsApp',
};

function Heading({icon:Icon,title,subtitle,id}:{icon:typeof LayoutDashboard;title:string;subtitle?:string;id?:string}) {
  return <div className="page-heading"><div className="page-icon"><Icon/></div><h1 id={id} tabIndex={id ? -1 : undefined}>{title}</h1>{subtitle&&<p>{subtitle}</p>}</div>;
}
function Panel({children,className=''}:{children:React.ReactNode;className?:string}) {
  return <Card className={'content-card '+className}><CardContent>{children}</CardContent></Card>;
}
function Field({label,children}:{label:string;children:React.ReactNode}) {
  return <label className="field-label"><span>{label}</span>{children}</label>;
}
const deviceDescription=(device:ClientDeviceInput)=>[
  device.tv&&`Aparelho: ${device.tv}`,
  device.location&&`Ambiente: ${device.location}`,
  device.app&&`App: ${device.app}`,
  device.macAddress&&`MAC: ${device.macAddress}`,
  device.device&&`Chave: ${device.device}`,
].filter(Boolean).join(' · ');
const clientDisplayDevices=(client:Client):ClientDeviceInput[]=>client.devices.length?client.devices:parseLegacyClientDevices(client.observation);
const clientAdvancedSearchDetails = (client: Client) => [
  client.categoryName, client.observation, client.billingReason,
  ...client.phones.map(phone => phone.label + ' ' + phone.phone),
  ...clientDisplayDevices(client).map(deviceDescription),
].filter(Boolean).join(' ');
function ClientTechnicalDetails({client}:{client:Client}) {
  const devices=clientDisplayDevices(client);
  if(!devices.length) return <small className="client-technical-empty">Não cadastrado</small>;
  return <div className="client-technical-list">{devices.map((device,index)=><div className="client-technical-item" key={index}>
    {devices.length>1&&<strong>Dispositivo {index+1}</strong>}
    <div>{device.tv&&<span><b>APARELHO</b>{device.tv}</span>}{device.location&&<span><b>AMBIENTE</b>{device.location}</span>}{device.app&&<span><b>APP</b>{device.app}</span>}{device.macAddress&&<span><b>MAC</b><code>{device.macAddress}</code></span>}{device.device&&<span><b>CHAVE</b><code>{device.device}</code></span>}</div>
  </div>)}</div>;
}
function Navigation({view,onSelect,currentUser,financeSection,onFinance,financeExpanded,setFinanceExpanded}:{
  view:View;onSelect:(key:View)=>void;currentUser:CurrentUser;
  financeSection:FinanceSection;onFinance:(section:FinanceSection)=>void;
  financeExpanded:boolean;setFinanceExpanded:(expanded:boolean)=>void;
}) {
  const {isMobile,setOpenMobile,state,setOpen}=useSidebar();
  const select=(key:View)=>{
    onSelect(key);
    if(isMobile) setOpenMobile(false);
  };
  const allowed=views.filter(item=>canOpenDashboardView(item.key,currentUser));
  const groups:Array<{label:string;keys:View[]}>= [
    {label:'Visão geral',keys:['dashboard']},
    {label:'Operação',keys:['clients','categories','search','due','notes']},
    {label:'Comunicação',keys:['whatsapp','messages','reminders','pix']},
    {label:'Análises',keys:['finance','reports','charts','export']},
    {label:'Administração',keys:['billing','organizations','team','profile','about']},
  ];
  return <nav aria-label="Módulos do sistema">{groups.map(group=>{
    const items=allowed.filter(item=>group.keys.includes(item.key));
    if(!items.length)return null;
    return <SidebarGroup key={group.label}>
      <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
      <SidebarGroupContent><SidebarMenu className="nav-menu">
        {items.map(({key,label,icon:Icon})=>key==='finance' ? <SidebarMenuItem key={key}>
          <SidebarMenuButton isActive={view==='finance'||view==='whatsapp'} aria-expanded={financeExpanded} aria-controls={financeExpanded?'finance-navigation':undefined}
            tooltip={label} onClick={()=>{
              if (!isMobile && state==='collapsed') { setOpen(true); setFinanceExpanded(true); }
              else setFinanceExpanded(view!=='finance'||!financeExpanded);
              if(view!=='finance') {
                onFinance('overview');
                if(isMobile) setOpenMobile(false);
              }
            }}>
            <Icon aria-hidden="true"/><span>{label}</span><ChevronDown aria-hidden="true" className="finance-nav-chevron"/>
          </SidebarMenuButton>
          {financeExpanded && <SidebarMenuSub id="finance-navigation" className="finance-navigation">
            <SidebarMenuSubItem>
              <SidebarMenuSubButton render={<button type="button" aria-label="Central de Cobranças" />} isActive={view==='whatsapp'} aria-current={view==='whatsapp'?'page':undefined}
                onClick={()=>select('whatsapp')}>Central de Cobranças</SidebarMenuSubButton>
            </SidebarMenuSubItem>
            {(Object.entries(financeSections) as Array<[FinanceSection,string]>).map(([section,title])=>
              <SidebarMenuSubItem key={section}>
                <SidebarMenuSubButton render={<button type="button" aria-label={title}/>} isActive={view==='finance'&&financeSection===section}
                  aria-current={view==='finance'&&financeSection===section?'page':undefined}
                  onClick={()=>{onFinance(section);if(isMobile)setOpenMobile(false);}}>{title}</SidebarMenuSubButton>
              </SidebarMenuSubItem>)}
          </SidebarMenuSub>}
        </SidebarMenuItem> : <SidebarMenuItem key={key}>
          <SidebarMenuButton isActive={view===key} aria-current={view===key ? 'page' : undefined} tooltip={label} onClick={()=>select(key)}>
            <Icon aria-hidden="true"/><span>{label}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>)}
      </SidebarMenu></SidebarGroupContent>
    </SidebarGroup>;
  })}</nav>;
}

export default function GestorApp({currentUser,onLogout}:{currentUser:CurrentUser;onLogout:()=>void}) {
  const {theme,setTheme}=useTheme();
  const router = useRouter();
  const pathname = usePathname();
  const registeringClient = pathname === clientRegistrationPath;
  const registrationRequestId = useRef('');
  const financeAllowed = canOpenDashboardView('finance', currentUser);
  const [initialRoute] = useState(() => {
    const path = typeof window === 'undefined' ? '' : window.location.pathname + window.location.search;
    const page = parseDashboardPage(path);
    return { path, page, destination: page ? null : parseNotificationPath(path) };
  });
  const initialPage = initialRoute.page && canOpenDashboardView(initialRoute.page.view, currentUser) ? initialRoute.page : null;
  const initialDestination = initialRoute.destination;
  const fromBillingAlert = initialDestination?.page === 'pending-billing';
  const openedFinance = initialDestination?.page === 'finance' && financeAllowed ? initialDestination : null;
  let startingView: View = 'dashboard';
  if (initialPage) startingView = initialPage.view;
  else if (fromBillingAlert) startingView = 'due';
  else if (openedFinance) startingView = 'finance';
  else if (registeringClient || initialDestination?.page === 'client') startingView = 'clients';
  const [view,setView]=useState<View>(startingView);
  const [showNotificationPreferences,setShowNotificationPreferences]=useState(initialPage?.showNotificationPreferences ?? false);
  const [financeSection,setFinanceSection]=useState<FinanceSection>(initialPage?.financeSection ?? openedFinance?.section ?? 'overview');
  const [financeTarget,setFinanceTarget]=useState<number | null>(openedFinance?.transactionId ?? null);
  const [financeMenuOpen,setFinanceMenuOpen]=useState<boolean|null>(null);
  const [financeRevision,setFinanceRevision]=useState(0);
  const [pendingOnly,setPendingOnly]=useState(initialPage?.pendingOnly ?? fromBillingAlert);
  const pagePath = dashboardPagePath({ view, financeSection, pendingOnly, showNotificationPreferences });
  const firstPagePath = useRef(pagePath);
  useEffect(() => {
    if (pathname !== dashboardPath || window.location.pathname !== dashboardPath) return;
    const currentPath = window.location.pathname + window.location.search;
    if (currentPath === pagePath) return;
    // Preserve links to a specific record until the user navigates to another screen.
    if (initialDestination && initialRoute.path === currentPath && firstPagePath.current === pagePath) return;
    window.history.replaceState(null, '', pagePath + window.location.hash);
  }, [pathname, pagePath, initialDestination, initialRoute.path]);
  const [dueFilter, setDueFilter] = useState<ClientDueFilter>('all');
  const [savingDueNotice, setSavingDueNotice] = useState(false);
  const [whatsappDraft,setWhatsappDraft]=useState<BillingWhatsAppDraft|null>(null);
  const [clientFilter, setClientFilter] = useState<DashboardFilter>('all');
  const focusClientResults = useRef(false);
  useEffect(() => {
    if (view === 'clients' && focusClientResults.current) {
      focusClientResults.current = false;
      document.getElementById('client-list-title')?.focus();
    }
  }, [view]);
  useEffect(() => {
    if (view === 'profile' && showNotificationPreferences) document.getElementById('profile-notification-title')?.focus();
  }, [view, showNotificationPreferences]);
  const [data,setData]=useState<DataState>(emptyData);
  const [dataLoading,setDataLoading]=useState(true);
  const [customerOpen,setCustomerOpen]=useState(false);
  const [editingClient,setEditingClient]=useState<Client|null>(null);
  const [clientName,setClientName]=useState('');
  const [clientWhatsapp,setClientWhatsapp]=useState('');
  const [clientPhones,setClientPhones]=useState<ClientPhoneInput[]>([emptyClientPhone('Principal')]);
  const [clientDevices,setClientDevices]=useState<ClientDeviceInput[]>([emptyClientDevice()]);
  const [duplicateDetection,setDuplicateDetection]=useState<CustomerDuplicateDetection|null>(null);
  const [duplicateOpen,setDuplicateOpen]=useState(false);
  const [duplicateChecking,setDuplicateChecking]=useState(false);
  const [duplicateSelectedId,setDuplicateSelectedId]=useState<number|null>(null);
  const [duplicateJustification,setDuplicateJustification]=useState('');
  const [duplicateBusy,setDuplicateBusy]=useState(false);
  const [duplicateViewedClient,setDuplicateViewedClient]=useState<Client|null>(null);
  const [customerSaving,setCustomerSaving]=useState(false);
  const [customerFormError,setCustomerFormError]=useState('');
  const [duplicateHighlights,setDuplicateHighlights]=useState<CustomerDuplicateMatchedField[]>([]);
  const dismissedDuplicateFingerprint=useRef('');
  const [approvedDuplicateResolution,setApprovedDuplicateResolution]=useState<ApprovedDuplicateResolution|null>(null);
  const [duplicateReportOpen,setDuplicateReportOpen]=useState(false);
  const [duplicateReportLoading,setDuplicateReportLoading]=useState(false);
  const [duplicateReportGeneratedAt,setDuplicateReportGeneratedAt]=useState('');
  const [duplicateReport,setDuplicateReport]=useState<CustomerDuplicateReportItem[]>([]);
  const [blockingClient,setBlockingClient]=useState<Client|null>(null);
  const [billingClient,setBillingClient]=useState<Client|null>(null);
  const [billingReliefMode,setBillingReliefMode]=useState<BillingReliefMode>('exempt_until');
  const [subscription,setSubscription]=useState<{client:Client;view:SubscriptionView}|null>(null);
  const manageSubscriptions=currentUser.role==='master'||currentUser.platformAdmin||currentUser.financeAccess;
  const [notice,setNoticeState]=useState<{ id:number; message:string; kind:'info'|'error'; closing:boolean }|null>(null);
  const setNotice=useCallback((message:string,kind:'info'|'error'='info')=>{
    setNoticeState(previous=>({id:(previous?.id??0)+1,message,kind,closing:false}));
  },[]);
  const closeNotice=()=>{
    setNoticeState(previous=>previous&&!previous.closing?{...previous,closing:true}:previous);
  };
  useEffect(()=>{
    if(!notice)return;
    const timer=window.setTimeout(()=>{
      setNoticeState(current=>current!==notice?current:notice.closing?null:{...notice,closing:true});
    },notice.closing?300:notice.kind==='error'?6000:4000);
    return ()=>window.clearTimeout(timer);
  },[notice]);
  const [query,setQuery]=useState('');
  const [filterStatus,setFilterStatus]=useState('Todos');
  const [team,setTeam]=useState<TeamData>({users:[],audit:[]});
  const [activityFilter,setActivityFilter]=useState<ActivityFilter>('all');
  const [organizations,setOrganizations]=useState<Organization[]>([]);
  const resetDuplicateState=()=>{
    setDuplicateDetection(null);
    setDuplicateOpen(false);
    setDuplicateChecking(false);
    setDuplicateSelectedId(null);
    setDuplicateJustification('');
    setDuplicateBusy(false);
    setDuplicateViewedClient(null);
    setCustomerFormError('');
    setDuplicateHighlights([]);
    dismissedDuplicateFingerprint.current='';
    setApprovedDuplicateResolution(null);
  };
  const clearDuplicatePreview=()=>{
    setDuplicateDetection(null);
    setDuplicateChecking(false);
    setApprovedDuplicateResolution(null);
    setDuplicateJustification('');
    setCustomerFormError('');
  };
  const resetCustomerForm=()=>{registrationRequestId.current='';setEditingClient(null);setClientName('');setClientWhatsapp('');setClientPhones([emptyClientPhone('Principal')]);setClientDevices([emptyClientDevice()]);resetDuplicateState()};
  const selectView = (next: View) => {
    if (registeringClient) {
      if (customerSaving || duplicateBusy) return false;
      resetCustomerForm();
      router.replace('/dashboard');
    }
    if (next === 'clients') setClientFilter('all');
    if (next === 'due') {
      setPendingOnly(false);
      setDueFilter('all');
    }
    if (next === 'profile') setShowNotificationPreferences(false);
    setFinanceTarget(null);
    setView(next);
    return true;
  };
  const openNotificationPreferences = () => {
    if (selectView('profile')) setShowNotificationPreferences(true);
  };
  const openNewClient = () => {
    resetCustomerForm();
    setClientFilter('all');
    setView('clients');
    router.push(clientRegistrationPath);
  };
  const openEditClient=(client:Client)=>{const devices=clientDisplayDevices(client);resetDuplicateState();setEditingClient(client);setClientName(client.name);setClientWhatsapp(client.whatsapp||'');setClientPhones(client.phones?.length?client.phones.map(({label,phone})=>({label,phone})):[{label:'Principal',phone:client.phone}]);setClientDevices(devices.length?devices.map(item=>({...item})):[emptyClientDevice()]);setCustomerOpen(true)};
  function openNotificationClient(clientId: number, clientRows: Client[]) {
    const client = clientRows.find(item => item.id === clientId);
    if (!client) { setNotice('O cadastro vinculado a esta notificação está indisponível.','error'); return; }
    if (currentUser.role === 'master' || financeAllowed) setSubscription({ client, view: 'overview' });
    else openEditClient(client);
  }
  const showInitialDestination = useEffectEvent((destination: NotificationDestination) => {
    if (destination.page === 'client') openNotificationClient(destination.clientId, data.clients);
    if (destination.page === 'finance' && !financeAllowed) setNotice('Seu perfil não tem acesso ao lançamento financeiro vinculado.','error');
  });
  const followedInitialLink = useRef(false);
  useEffect(() => {
    if (initialDestination && !dataLoading && !followedInitialLink.current) {
      followedInitialLink.current = true;
      showInitialDestination(initialDestination);
    }
  }, [initialDestination, dataLoading]);
  const openBillingRelief=(client:Client)=>{
    const active=isBillingReliefActive(client);
    setBillingReliefMode(active&&client.billingStatus==='exempt'&&!client.billingEndsAt?'exempt_indefinite':'exempt_until');
    setBillingClient(client);
  };

  const load=useCallback(async()=>{
    try {
      const response=await fetch('/api/data',{cache:'no-store'});
      if(response.status===401){onLogout();return}
      if(!response.ok) throw new Error();
      const nextData=await response.json() as DataState;
      setData(nextData);
      return nextData;
    } catch { setNotice('Não foi possível carregar os dados agora.','error'); }
    finally { setDataLoading(false); }
  },[onLogout,setNotice]);
  useEffect(()=>{
    const timer=window.setTimeout(()=>void load(),0);
    return ()=>window.clearTimeout(timer);
  },[load]);
  useEffect(()=>{
    if (!registeringClient) return;
    const handleBack = () => {
      if (window.location.pathname !== clientRegistrationPath) resetCustomerForm();
    };
    window.addEventListener('popstate', handleBack);
    return () => window.removeEventListener('popstate', handleBack);
  }, [registeringClient]);
  useEffect(()=>{
    if(!customerOpen && !registeringClient) return;
    const hasName=clientName.trim().length>=3;
    const hasContact=[...clientPhones.map(item=>item.phone),clientWhatsapp].some(value=>value.replace(/\D/g,'').length>=10);
    if(!hasName&&!hasContact)return;
    const controller=new AbortController();
    const timeout=window.setTimeout(async()=>{
      setDuplicateChecking(true);
      try {
        const response=await fetch('/api/clients/duplicates',{method:'POST',headers:{'content-type':'application/json'},signal:controller.signal,body:JSON.stringify({mode:'detect',draft:{name:clientName,phones:clientPhones.map(item=>item.phone),whatsapp:clientWhatsapp,excludeClientId:editingClient?.id}})});
        const result=await response.json() as CustomerDuplicateDetection&{error?:string};
        if(controller.signal.aborted)return;
        if(!response.ok) throw new Error(result.error||'Não foi possível verificar possíveis duplicidades.');
        setDuplicateDetection(result);
        setApprovedDuplicateResolution(current=>current?.fingerprint===result.fingerprint?current:null);
        const firstActionable=result.matches.find(match=>match.risk!=='low');
        setDuplicateSelectedId(current=>result.matches.some(match=>match.id===current&&match.risk!=='low')?current:firstActionable?.id??null);
        if(result.requiresResolution&&result.fingerprint!==dismissedDuplicateFingerprint.current)setDuplicateOpen(true);
        if(!result.requiresResolution)setDuplicateOpen(false);
      } catch {
        if(!controller.signal.aborted)setCustomerFormError('A consulta prévia está indisponível. A verificação será repetida ao salvar.');
      } finally {
        if(!controller.signal.aborted)setDuplicateChecking(false);
      }
    },550);
    return()=>{window.clearTimeout(timeout);controller.abort()};
  },[customerOpen,registeringClient,clientName,clientPhones,clientWhatsapp,editingClient?.id]);
  const mutate=useCallback(async(action:string,payload:Record<string,unknown>)=>{
    const response=await fetch('/api/data',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...payload})});
    const result=await response.json() as {error?:string};
    if(!response.ok) throw new Error(result.error||'Não foi possível salvar.');
    await load();
  },[load]);
  const currentDuplicateDraft=()=>({name:clientName,phones:clientPhones.map(item=>item.phone),whatsapp:clientWhatsapp,excludeClientId:editingClient?.id});
  const recordDuplicateDecision=async(decision:'use_existing'|'view_existing'|'complement_information'|'cancelled',targetClientId?:number)=>{
    const response=await fetch('/api/clients/duplicates',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mode:'decision',decision,targetClientId,draft:currentDuplicateDraft()})});
    const result=await response.json() as {error?:string};
    if(!response.ok) throw new Error(result.error||'Não foi possível registrar a decisão.');
  };
  const saveCustomer=async(payload:Record<string,unknown>,duplicateResolution?:ApprovedDuplicateResolution)=>{
    const response=await fetch('/api/data',{
      method:'POST',
      headers:{'content-type':'application/json'},
      body:JSON.stringify({
        action:editingClient?'updateClient':'createClient',
        ...payload,
        duplicateResolution:duplicateResolution&&{...duplicateResolution,confirmedDistinct:true},
      }),
    });
    const result=await response.json() as {error?:string;code?:string;duplicate?:CustomerDuplicateDetection};
    if(!response.ok){
      if(result.code==='CUSTOMER_DUPLICATE'&&result.duplicate){
        setDuplicateDetection(result.duplicate);
        setDuplicateSelectedId(result.duplicate.matches.find(match=>match.risk!=='low')?.id??null);
        setApprovedDuplicateResolution(null);
        setDuplicateJustification('');
        dismissedDuplicateFingerprint.current='';
        setDuplicateOpen(true);
        return false;
      }
      throw new Error(result.error||'Não foi possível salvar.');
    }
    await load();
    return true;
  };
  const submitCustomer = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (customerSaving) return;
    const resolution = approvedDuplicateResolution ?? undefined;
    if (duplicateDetection?.requiresResolution && resolution?.fingerprint !== duplicateDetection.fingerprint) {
      setDuplicateSelectedId(duplicateDetection.matches.find(match => match.risk !== 'low')?.id ?? null);
      setDuplicateOpen(true);
      return;
    }

    const fields = new FormData(event.currentTarget);
    const wasEditing = Boolean(editingClient);
    const payload: Record<string, unknown> = {
      id: editingClient?.id, name: clientName, phone: clientPhones[0]?.phone, phones: clientPhones, whatsapp: clientWhatsapp,
      telegramChatId: fields.get('telegramChatId'), categoryId: fields.get('categoryId'), observation: fields.get('observation'),
      dueDate: fields.get('dueDate'), amount: fields.get('amount'),
      devices: clientDevices.map(({ id, tv, app, macAddress, device, location, appBilling })=>({ id:id??null, tv, app, macAddress, device, location, appBilling })),
    };
    if (!wasEditing) {
      registrationRequestId.current ||= crypto.randomUUID();
      const paymentMode = fields.get('initialPaymentMode');
      payload.registration = {
        requestId: registrationRequestId.current,
        whatsappConsent: fields.get('waConsent') === 'yes'
          ? { evidence: fields.get('waEvidence'), automatic: fields.get('waAutomatic') === 'yes' } : null,
        subscription: manageSubscriptions ? {
          planName: fields.get('planName'), cycle: fields.get('cycle'), nextRegularCycle: fields.get('nextRegularCycle') || null,
          manualDue: fields.get('manualDue') === 'yes',
        } : null,
        payment: paymentMode === 'first' || paymentMode === 'advance' ? {
          mode: paymentMode,
          amount: fields.get('paidAmount'), method: fields.get('paymentMethod'), paidOn: fields.get('paidOn'),
          months: fields.get('paymentMonths'), startsOn: fields.get('coverageStartsOn'), reason: fields.get('paymentReason'),
          accessUntil: fields.get('paymentAccessUntil'),
        } : null,
        benefit: fields.get('withBenefit') === 'yes' ? {
          creditKind: fields.get('benefitKind'), startsOn: fields.get('benefitStartsOn'), unit: fields.get('benefitUnit'),
          quantity: fields.get('benefitQuantity'), accessUntil: fields.get('benefitUntil'), reason: fields.get('benefitReason'),
        } : null,
      };
    }

    setCustomerSaving(true);
    setCustomerFormError('');
    try {
      if (!await saveCustomer(payload, resolution)) return;
      if (clientDevices.some(device=>device.appBilling)) setFinanceRevision(value=>value+1);
      setCustomerOpen(false);
      resetCustomerForm();
      if (!wasEditing) {
        setView('clients');
        router.replace('/dashboard');
      }
      setNotice(wasEditing ? 'Cliente atualizado com sucesso.' : 'Cliente cadastrado com sucesso.');
    } catch (error) {
      setCustomerFormError(error instanceof Error ? error.message : 'Não foi possível salvar o cliente.');
    } finally {
      setCustomerSaving(false);
    }
  };
  const loadDuplicateReport=async()=>{
    setDuplicateReportOpen(true);setDuplicateReportLoading(true);
    try {
      const response=await fetch('/api/clients/duplicates',{cache:'no-store'});
      const result=await response.json() as {error?:string;generatedAt?:string;conflicts?:CustomerDuplicateReportItem[]};
      if(!response.ok) throw new Error(result.error||'Não foi possível analisar a base.');
      setDuplicateReport(result.conflicts??[]);setDuplicateReportGeneratedAt(result.generatedAt??'');
    } catch(error) {setNotice(error instanceof Error?error.message:'Não foi possível analisar a base.','error');setDuplicateReportOpen(false)}
    finally {setDuplicateReportLoading(false)}
  };
  const duplicateMatch=()=>duplicateDetection?.matches.find(match=>match.id===duplicateSelectedId)??duplicateDetection?.matches.find(match=>match.risk!=='low');
  const selectExistingDuplicate=async(match:CustomerDuplicateMatch)=>{
    setDuplicateBusy(true);
    try {
      const existing=await findExistingClient(match.id);
      await recordDuplicateDecision('use_existing',match.id);
      setView('clients');
      if (registeringClient) router.replace('/dashboard');
      openEditClient(existing);
      setNotice(`Cadastro existente ${match.internalCode} selecionado.`);
    } catch(error) {setCustomerFormError((error as Error).message)}
    finally {setDuplicateBusy(false)}
  };
  const findExistingClient=async(id:number)=>{
    const client=data.clients.find(item=>item.id===id)??(await load())?.clients.find(item=>item.id===id);
    if(!client)throw new Error('Não foi possível localizar este cadastro. Atualize a lista de clientes.');
    return client;
  };
  const viewExistingDuplicate=async(match:CustomerDuplicateMatch)=>{
    setDuplicateBusy(true);
    try {
      const existing=await findExistingClient(match.id);
      await recordDuplicateDecision('view_existing',match.id);
      setDuplicateViewedClient(existing);
    } catch(error) {setCustomerFormError((error as Error).message)}
    finally {setDuplicateBusy(false)}
  };
  const complementDuplicate=()=>{
    const match=duplicateMatch();
    if(match){
      const fields=[...match.matchedFields];
      if(match.crossMatches.phoneToWhatsapp)fields.push('phone');
      if(match.crossMatches.whatsappToPhone)fields.push('whatsapp');
      if(!clientWhatsapp&&!clientPhones.some(item=>item.phone))fields.push('phone','whatsapp');
      setDuplicateHighlights(fields);
      void recordDuplicateDecision('complement_information',match.id).catch(error=>setNotice((error as Error).message,'error'));
    }
    if(duplicateDetection)dismissedDuplicateFingerprint.current=duplicateDetection.fingerprint;
    setDuplicateViewedClient(null);
    setDuplicateOpen(false);
  };
  const confirmDistinctDuplicate=()=>{
    if(!duplicateDetection||duplicateJustification.trim().length<10)return;
    setApprovedDuplicateResolution({fingerprint:duplicateDetection.fingerprint,justification:duplicateJustification.trim(),conflictIds:duplicateDetection.matches.filter(match=>match.risk!=='low').map(match=>match.id)});
    dismissedDuplicateFingerprint.current=duplicateDetection.fingerprint;
    setCustomerFormError('');
    setDuplicateOpen(false);
  };
  const cancelDuplicate=()=>{
    const match=duplicateMatch();
    if(match)void recordDuplicateDecision('cancelled',match.id).catch(error=>setNotice((error as Error).message,'error'));
    setDuplicateOpen(false);setCustomerOpen(false);resetCustomerForm();
    if (registeringClient) {
      setView('clients');
      router.replace('/dashboard');
    }
  };
  const loadTeam=useCallback(async()=>{
    if(currentUser.role!=='master') return;
    const response=await fetch('/api/users',{cache:'no-store'});
    const result=await response.json() as TeamData&{error?:string};
    if(!response.ok) throw new Error(result.error||'Não foi possível carregar a equipe.');
    setTeam(result);
  },[currentUser.role]);
  const manageUser=async(action:string,payload:Record<string,unknown>)=>{
    const response=await fetch('/api/users',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...payload})});
    const result=await response.json() as {error?:string};
    if(!response.ok) throw new Error(result.error||'Não foi possível atualizar a equipe.');
    await loadTeam();
  };
  const loadOrganizations=useCallback(async()=>{
    if(!currentUser.platformAdmin) return;
    const response=await fetch('/api/organizations',{cache:'no-store'});
    const result=await response.json() as {organizations?:Organization[];error?:string};
    if(!response.ok) throw new Error(result.error||'Não foi possível carregar as empresas.');
    setOrganizations(result.organizations||[]);
  },[currentUser.platformAdmin]);
  const manageOrganization=async(action:string,payload:Record<string,unknown>)=>{
    const response=await fetch('/api/organizations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...payload})});
    const result=await response.json() as {error?:string};
    if(!response.ok) throw new Error(result.error||'Não foi possível atualizar a empresa.');
    await loadOrganizations();
  };
  useEffect(()=>{
    if(view!=='team'&&view!=='organizations')return;
    const refresh=view==='team'?loadTeam:loadOrganizations;
    const timer=window.setTimeout(()=>void refresh().catch(error=>setNotice((error as Error).message,'error')),0);
    return ()=>window.clearTimeout(timer);
  },[view,loadTeam,loadOrganizations,setNotice]);
  useEffect(()=>{
    const modelContext=(document as WebMcpDocument).modelContext;
    if(!modelContext?.registerTool) return;
    const controller=new AbortController();
    const register=async()=>{
      await modelContext.registerTool({
        name:'get_ar_gestor_summary',
        description:'Retorna um resumo sem dados pessoais da situação atual da AR Gestor Pro.',
        inputSchema:{type:'object',properties:{},additionalProperties:false},
        execute:async()=>{
          const response=await fetch('/api/data',{cache:'no-store'});
          const current=await response.json() as DataState;
          return {
            totalClientes:current.clients.length,
            vencidos:current.clients.filter(client=>!hasAccessBenefit(client)&&diffDays(client.dueDate)<0).length,
            vencendoHoje:current.clients.filter(client=>!hasAccessBenefit(client)&&diffDays(client.dueDate)===0).length,
            vencendoEmSeteDias:current.clients.filter(client=>!hasAccessBenefit(client)&&diffDays(client.dueDate)>0&&diffDays(client.dueDate)<=7).length,
            cortesiasEIsencoes:current.clients.filter(hasAccessBenefit).length,
          };
        },
      },{signal:controller.signal});
      await modelContext.registerTool({
        name:'create_ar_gestor_client',
        description:'Cadastra um cliente e contabiliza a primeira mensalidade na base privada da AR Gestor Pro.',
        inputSchema:{
          type:'object',
          properties:{
            name:{type:'string',description:'Nome do cliente'},
            phone:{type:'string',description:'Telefone principal com DDD (opcional)'},
            whatsapp:{type:'string',description:'WhatsApp com DDD (opcional)'},
            phones:{type:'array',description:'Telefones adicionais com identificação',items:{type:'object',properties:{label:{type:'string'},phone:{type:'string'}},required:['phone'],additionalProperties:false}},
            dueDate:{type:'string',description:'Próximo vencimento no formato AAAA-MM-DD; se omitido, usa 30 dias após o cadastro'},
            amount:{type:'number',description:'Primeira mensalidade e valor recorrente; se omitido, usa R$ 30,00'},
            observation:{type:'string',description:'Observação opcional'},
          },
          required:['name'],
          additionalProperties:false,
        },
        execute:async input=>{
          await mutate('createClient',input);
          setView('clients');
          return {ok:true,message:'Cliente cadastrado e primeira mensalidade contabilizada.'};
        },
      },{signal:controller.signal});
    };
    void register().catch(()=>undefined);
    return ()=>controller.abort();
  },[mutate]);
  const total=useMemo(()=>data.clients.reduce((sum,c)=>sum+c.amount,0),[data.clients]);
  const counts=useMemo(()=>dashboardBuckets(
    data.clients,
    client=>diffDays(client.dueDate),
    hasAccessBenefit,
  ),[data.clients]);
  const billingToday = dateKey();
  const noticeDays = clientDueNoticeDays(data.settings[clientDueNoticeKey]);
  const pendingClients = useMemo(() => data.clients.filter(client =>
    billingAlertType(client.dueDate, billingToday, client.canSendCharge === true, client.cycleAmount ?? client.amount),
  ).sort((left, right) => left.dueDate.localeCompare(right.dueDate)), [data.clients, billingToday]);
  const pendingSummary = summarizeBillingAlerts(pendingClients.map(client => ({
    dueDate: client.dueDate, eligible: true, amount: client.cycleAmount ?? client.amount,
  })), billingToday);
  const advancedClients = useMemo(() => filterStatus === 'Todos' ? data.clients
    : data.clients.filter(client => clientDisplayStatus(client).label === filterStatus), [data.clients, filterStatus]);
  const dueResults = useMemo(() => {
    if (!pendingOnly) return listClientsByDueDate(data.clients, billingToday, dueFilter, noticeDays);
    if (dueFilter === 'all') return pendingClients;
    const allowed = new Set(counts[dueFilter].map(client => client.id));
    return pendingClients.filter(client => allowed.has(client.id));
  }, [billingToday, counts, data.clients, dueFilter, noticeDays, pendingClients, pendingOnly]);
  const filteredAudit=team.audit.filter(entry=>activityFilter==='all'||(activityFilter==='clients'&&entry.entityType==='client')||(activityFilter==='team'&&(entry.entityType==='user'||entry.entityType==='session')));
  const saveSettings=async(values:Record<string,string|boolean>)=>{try{await mutate('saveSettings',{values});setNotice('Configurações salvas.')}catch(e){setNotice((e as Error).message,'error')}};
  const saveDueNotice = async (value: string) => {
    setSavingDueNotice(true);
    try {
      await saveSettings({ [clientDueNoticeKey]: value });
    } finally {
      setSavingDueNotice(false);
    }
  };
  const openAssistedWhatsapp=async(client:BillingClient)=>{
    try {
      const response=await fetch(`/api/whatsapp?action=prepareClient&clientId=${client.id}`,{cache:'no-store'});
      const body=await response.json() as { phone?:string; message?:string; error?:string };
      if(!response.ok||!body.phone||!body.message) throw new Error(body.error||'Não foi possível preparar a cobrança.');
      setWhatsappDraft({clientId:client.id,clientName:client.name,phone:body.phone,message:body.message,confirmationId:crypto.randomUUID()});
    } catch(error) {
      setNotice((error as Error).message,'error');
    }
  };
  const changeClientBlock=async(client:Client,blockStatus:ClientBlockStatus)=>{
    try {
      await mutate('setClientBlock',{id:client.id,blockStatus});
      setBlockingClient(null);
      setNotice(blockStatus==='active'?'Cliente desbloqueado.':blockStatus==='temporary_blocked'?'Bloqueio temporário registrado.':'Bloqueio definitivo registrado.');
    } catch(error) {
      setNotice((error as Error).message,'error');
    }
  };
  const dashboard=<DashboardOverview
    clients={data.clients}
    counts={counts}
    onOpenClients={filter=>{
      setClientFilter(filter);
      focusClientResults.current = true;
      setView('clients');
    }}
    onNewClient={openNewClient}
    onOpenDue={()=>selectView('due')}
    onOpenWhatsApp={()=>setView('whatsapp')}
  />;

  const clientProfileActions = (client: Client, showBillingActions: boolean) => {
    const status = clientDisplayStatus(client);
    const hasBillingRelief = status.key === 'courtesy' || status.key === 'exempt';
    const closeProfile = () => setCustomerOpen(false);
    const openCharge = () => {
      closeProfile();
      void openAssistedWhatsapp(client);
    };
    const openSubscription = (mode: 'overview' | 'advance' | 'renew') => {
      closeProfile();
      setSubscription({ client, view: mode });
    };

    return <div className="customer-profile-toolbar">
      <div><span>Código cadastral</span><strong>{client.registryCode == null ? '—' : '#' + client.registryCode}</strong></div>
      <div className="client-name-actions">
        {showBillingActions && <Button size="sm" variant="outline" disabled={!client.whatsapp && !client.phone} onClick={openCharge}>
          <MessageCircle />WhatsApp
        </Button>}
        {showBillingActions && manageSubscriptions && <Button size="sm" variant="outline" onClick={() => openSubscription('renew')}>
          <CreditCard />Receber e renovar
        </Button>}
        <DropdownMenu>
          <DropdownMenuTrigger className="client-more-trigger" aria-label={'Mais ações para ' + client.name}><MoreHorizontal />Mais</DropdownMenuTrigger>
          <DropdownMenuContent className="client-actions-dropdown" align="end">
            {manageSubscriptions && <>
              <DropdownMenuItem onClick={() => openSubscription('overview')}><CreditCard />Gerenciar assinatura</DropdownMenuItem>
              <DropdownMenuItem onClick={() => openSubscription('advance')}><WalletCards />Registrar pagamento antecipado</DropdownMenuItem>
              <DropdownMenuItem disabled={isBillingReliefActive(client)} onClick={() => openSubscription('renew')}><RefreshCw />Receber e renovar</DropdownMenuItem>
              <DropdownMenuItem onClick={() => { closeProfile(); openBillingRelief(client); }}><Gift />Gerenciar isenção</DropdownMenuItem>
            </>}
            <DropdownMenuItem disabled={client.canSendCharge === false} onClick={openCharge}><MessageCircle />Preparar cobrança</DropdownMenuItem>
            <DropdownMenuItem disabled={hasBillingRelief || status.key === 'covered'} onClick={() => { closeProfile(); setBlockingClient(client); }}>
              <Lock />{client.blockStatus === 'active' && !status.isAutomaticBlock ? 'Bloqueio' : 'Gerenciar bloqueio'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => {
              if (confirm('Excluir ' + client.name + '?')) {
                closeProfile();
                void mutate('deleteClient', { id: client.id });
              }
            }}><Trash2 />Excluir cliente</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>;
  };

  const visibleClients = clientFilter === 'all' ? data.clients : counts[clientFilter];
  const clients = <>
    <Heading icon={Users} id="client-list-title" title="Meus Clientes" subtitle="Cadastro central de clientes desta empresa" />
    <div className="client-toolbar-actions client-registry-actions">
      <Button variant="outline" aria-label="Verificar duplicidades" onClick={() => void loadDuplicateReport()}>
        <ShieldCheck /><span className="client-registry-action-long">Verificar duplicidades</span>
        <span className="client-registry-action-short">Duplicidades</span>
      </Button>
      <Button onClick={openNewClient}><Plus />Cadastrar Cliente</Button>
    </div>
    <Panel className="client-registry-panel">
      <ClientRegistryTable<Client>
        key="clients"
        tableLabel="Cadastro de clientes"
        rows={visibleClients}
        initialOrder="id-asc"
        extraOrdering={clientBillingOrdering}
        filterKey={clientFilter}
        filters={<Field label="Filtrar por situação">
          <select value={clientFilter} onChange={event => setClientFilter(event.target.value as DashboardFilter)}>
            {Object.entries(registryFilters).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>}
        emptyMessage={clientFilter === 'all' ? 'Nenhum cliente cadastrado ainda.' : 'Nenhum cliente nesta situação.'}
        onOpen={openEditClient}
      />
    </Panel>
  </>;
  const categories=<><Heading icon={Tags} title="Categorias" subtitle="Organize seus clientes por serviço ou grupo"/><Panel><form className="inline-form" onSubmit={async e=>{e.preventDefault();const form=e.currentTarget;const f=new FormData(form);try{await mutate('createCategory',{name:f.get('name')});form.reset()}catch(x){setNotice((x as Error).message,'error')}}}><Input name="name" placeholder="Nome da categoria" required/><Button type="submit"><Plus/>Criar categoria</Button></form><div className="chip-list">{data.categories.length?data.categories.map(c=><span className="category-chip" key={c.id}>{c.name}<button aria-label={'Excluir '+c.name} onClick={()=>void mutate('deleteCategory',{id:c.id})}><X/></button></span>):<p className="empty-copy">Nenhuma categoria criada ainda.</p>}</div></Panel></>;
  const search = <>
    <Heading icon={Search} title="Busca Avançada" subtitle="Localize clientes por dados cadastrais ou técnicos" />
    <Panel className="client-registry-panel">
      <ClientRegistryTable<Client>
        key="advanced-search"
        tableLabel="Resultados da busca avançada"
        rows={advancedClients}
        searchLabel="Nome, ID, telefone, TV, app, MAC, chave ou observação"
        searchValue={query}
        onSearchChange={setQuery}
        searchDetails={clientAdvancedSearchDetails}
        extraOrdering={clientBillingOrdering}
        filterKey={filterStatus}
        filters={<Field label="Status">
          <select value={filterStatus} onChange={event => setFilterStatus(event.target.value)}>
            {advancedClientStatuses.map(status => <option key={status}>{status}</option>)}
          </select>
        </Field>}
        emptyMessage="Nenhum cliente encontrado."
        onOpen={openEditClient}
      />
    </Panel>
  </>;

  const due = <>
    <Heading icon={CalendarDays} title={pendingOnly ? 'Cobranças pendentes' : 'Vencimentos'}
      subtitle={pendingOnly ? 'Vencidos e cobranças de hoje ou amanhã, em ordem de vencimento' : 'Todos os clientes, do vencimento mais antigo ao mais recente'} />
    <div className="client-registry-due-toolbar">
      <div className="client-registry-due-actions">
        <Button variant={pendingOnly ? 'outline' : 'default'} aria-pressed={!pendingOnly} onClick={() => setPendingOnly(false)}>Todos os vencimentos</Button>
        <Button variant={pendingOnly ? 'default' : 'outline'} aria-pressed={pendingOnly} onClick={() => setPendingOnly(true)}>Cobranças pendentes</Button>
        {pendingOnly && <Button variant="ghost" onClick={() => selectView('messages')}>Editar modelo de cobrança</Button>}
        {!pendingOnly && manageSubscriptions && <label className="client-registry-due-settings">
          <span>Antecedência na lista</span>
          <select value={noticeDays} disabled={savingDueNotice} onChange={event => void saveDueNotice(event.target.value)}>
            {clientDueNoticeChoices.map(days => <option key={days} value={days}>{days} dias</option>)}
          </select>
        </label>}
      </div>
      {pendingOnly && pendingClients.length > 0 && <p>{billingAlertText(pendingSummary)} · Em atraso {money(pendingSummary.overdueCents / 100)}</p>}
    </div>
    <Panel className="client-registry-panel">
      <ClientRegistryTable<Client>
        key="due"
        tableLabel={pendingOnly ? 'Cobranças pendentes de clientes' : 'Vencimentos de clientes'}
        rows={dueResults}
        defaultOrderLabel="Por vencimento"
        extraOrdering={dueBillingOrdering}
        filterKey={String(pendingOnly) + dueFilter}
        filters={<Field label="Filtrar por situação">
          <select value={dueFilter} onChange={event => setDueFilter(event.target.value as ClientDueFilter)}>
            <option value="all">Todas</option>
            <option value="late">Vencidos</option>
            <option value="today">Vencendo hoje</option>
            <option value="next">{pendingOnly ? 'Vencendo amanhã' : `Próximos ${noticeDays} dias`}</option>
          </select>
        </Field>}
        emptyMessage={pendingOnly ? 'Nenhuma cobrança pendente até amanhã.' : 'Nenhum vencimento nesta situação.'}
        billing={{
          amountLabel: pendingOnly ? 'Valor pendente' : 'Valor do ciclo',
          lastPayment: pendingOnly ? undefined : client => clientLastPaymentDate(client.lastPaidAt),
          describe: client => {
            const timing = clientDueTiming(client, billingToday, noticeDays);
            const status = pendingOnly ? clientDisplayStatus(client)
              : clientDisplayStatus(client, undefined, timing.filter === 'next' ? noticeDays : 0);
            const remaining = timing.filter === 'next' && !pendingOnly ? timing.remaining : null;
            return {
              amount: money(client.cycleAmount ?? client.amount),
              status: {
                key: status.key,
                label: status.label,
                title: status.isAutomaticBlock ? 'Bloqueio automático após o período de carência' : client.billingReason || undefined,
              },
              overdueDays: pendingOnly ? status.overdueDays : undefined,
              dueNotice: remaining === null ? undefined
                : `${status.key === 'next' ? 'Em' : 'Próximo · em'} ${remaining} ${remaining === 1 ? 'dia' : 'dias'}`,
            };
          },
        }}
        onOpen={openEditClient}
      />
    </Panel>
  </>;

  const notes=<><Heading icon={StickyNote} title="Bloco de Notas" subtitle="Notas particulares da equipe"/><Panel><form className="stack-form" onSubmit={async e=>{e.preventDefault();const form=e.currentTarget;const f=new FormData(form);try{await mutate('createNote',{title:f.get('title'),content:f.get('content')});form.reset()}catch(x){setNotice((x as Error).message,'error')}}}><Input name="title" placeholder="Nome da nota" required/><Textarea name="content" placeholder="Escreva sua nota" required/><Button type="submit"><Plus/>Criar e salvar nota</Button></form></Panel><div className="note-grid">{data.notes.length?data.notes.map(n=><Panel key={n.id}><div className="card-title-row"><h3>{n.title}</h3><Button size="icon-sm" variant="destructive" onClick={()=>void mutate('deleteNote',{id:n.id})}><Trash2/></Button></div><p className="note-content">{n.content}</p></Panel>):<Panel><p className="empty-copy">Nenhuma nota salva ainda.</p></Panel>}</div></>;

  const reportCards=[
    ['Relatório Mensal','Visão geral completa do mês',['Lista completa de clientes','Estatísticas de vencimentos','Valores totais e médios']],
    ['Relatório de Vencimentos','Análise detalhada por período',['Clientes vencidos','Vencimentos próximos','Valores em atraso']],
    ['Relatório Financeiro','Análise financeira completa',['Receitas e inadimplência','Projeções de recebimento','Gráficos financeiros']],
  ];
  const reports=<><Heading icon={FileText} title="Relatórios PDF" subtitle="Gere relatórios da sua base privada"/><div className="summary-strip"><span><strong>{data.clients.length}</strong>Total de Clientes</span><span><strong>{counts.late.length}</strong>Clientes Vencidos</span><span><strong>{money(total)}</strong>Valor Total</span><span><strong>{new Date().toLocaleDateString('pt-BR',{month:'long',year:'numeric'})}</strong>Mês Atual</span></div><div className="three-grid">{reportCards.map(([title,sub,items])=><Panel key={title as string}><div className="panel-icon"><FileText/></div><h3>{title as string}</h3><p>{sub as string}</p><ul>{(items as string[]).map(i=><li key={i}>✓ {i}</li>)}</ul><Button onClick={()=>window.print()}><FileText/>Gerar PDF</Button></Panel>)}</div></>;
  const financialWorkspace=(section:FinanceSection|'bi')=>financeAllowed?<FinancePanel section={section} revision={financeRevision}
    notificationTarget={view === 'finance' ? financeTarget : null} onDismissNotification={() => setFinanceTarget(null)}
    onNotice={message=>{setNotice(message);void load();}} onSubscription={clientId=>{
      const client=data.clients.find(item=>item.id===clientId);
      if(client)setSubscription({client,view:'overview'});
      else setNotice('Atualize a lista de clientes para abrir esta assinatura.','error');
    }}/>:null;
  const charts=financeAllowed?financialWorkspace('bi'):<>
    <Heading icon={BarChart3} title="Inteligência de Negócios"/>
    <PortfolioChart counts={[
      {name:'Vencidos',total:counts.late.length},{name:'Hoje',total:counts.today.length},
      {name:'Próximos',total:counts.next.length},{name:'Em dia',total:counts.ok.length},{name:'Cortesias e isentos',total:counts.relief.length},
    ]}/>
  </>;

  const settingsForm=(kind:'pix'|'messages')=>{
    if(kind==='pix') return <Panel><form key={'pix-'+data.settings.pixKey} className="stack-form" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void saveSettings({pixType:formText(f,'pixType'),pixKey:formText(f,'pixKey'),pixName:formText(f,'pixName'),pixBank:formText(f,'pixBank'),pixAccount:formText(f,'pixAccount'),pixCity:formText(f,'pixCity')})}}><Field label="Tipo de chave"><select name="pixType" defaultValue={data.settings.pixType||''}><option value="">Selecione</option><option>CPF</option><option>CNPJ</option><option>Telefone</option><option>E-mail</option><option>Chave aleatória</option></select></Field><Field label="Chave PIX"><Input name="pixKey" defaultValue={data.settings.pixKey||''}/></Field><Field label="Nome do recebedor"><Input name="pixName" defaultValue={data.settings.pixName||''}/></Field><Field label="Banco / instituição"><Input name="pixBank" defaultValue={data.settings.pixBank||''}/></Field><Field label="Agência e conta (opcional)"><Input name="pixAccount" defaultValue={data.settings.pixAccount||''}/></Field><Field label="Cidade"><Input name="pixCity" defaultValue={data.settings.pixCity||''}/></Field><Button type="submit"><WalletCards/>Salvar PIX</Button></form><p className="security-note"><ShieldCheck/>Estes dados pertencem somente à empresa {currentUser.organizationName} e podem ser inseridos automaticamente nas mensagens.</p></Panel>;
    return <form key={'messages-'+data.settings.dueMessage} className="message-grid" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void saveSettings({dueMessage:formText(f,'dueMessage'),lateMessage:formText(f,'lateMessage'),renewMessage:formText(f,'renewMessage')})}}>{[['dueMessage','Mensagem de Vencimento'],['lateMessage','Mensagem de Vencido'],['renewMessage','Mensagem de Renovação']].map(([key,label])=><Panel key={key}><h3>{label}</h3><Textarea name={key} defaultValue={data.settings[key]||defaults[key as keyof typeof defaults]}/><small>Variáveis: {'{nome} {empresa} {vencimento} {valor} {pix_chave} {pix_tipo} {pix_recebedor} {pix_banco} {pix_conta}'}</small></Panel>)}<Button type="submit" className="settings-save">Salvar mensagens</Button></form>;
  };
  const openCollectionClient=(id:number)=>{
    const client=data.clients.find(item=>item.id===id);
    if(client)openEditClient(client);
    else setNotice('Este cadastro não está mais disponível.','error');
  };
  const reminders=<WhatsAppPanel key="whatsapp-rules" initialTab="settings" allowed={manageSubscriptions}
    isMaster={currentUser.role==='master'} onClient={openCollectionClient} onAssisted={()=>{if(selectView('due'))setPendingOnly(true);}}/>;

  const exportCsv=()=>{const header=['Nome','Telefones','WhatsApp','Categoria','TVs / aparelhos','Aplicativos','MAC Addresses','Chaves / Device Keys','Observação','Vencimento','Valor','Situação','Motivo do benefício','Benefício até'];const lines=data.clients.map(c=>{const devices=clientDisplayDevices(c);const phones=(c.phones?.length?c.phones:[{id:0,label:'Principal',phone:c.phone}]).map((item,index)=>`${index===0?'Principal':item.label}: ${item.phone}`).join(' | ');return [c.name,phones,c.whatsapp,c.categoryName||'',devices.map(item=>item.tv).filter(Boolean).join(' | '),devices.map(item=>item.app).filter(Boolean).join(' | '),devices.map(item=>item.macAddress).filter(Boolean).join(' | '),devices.map(item=>item.device).filter(Boolean).join(' | '),c.observation,c.dueDate,c.amount.toFixed(2),clientDisplayStatus(c).label,c.billingReason,c.billingEndsAt||''].map(v=>'"'+String(v).replaceAll('"','""')+'"').join(';')});const blob=new Blob(['\uFEFF'+[header.join(';'),...lines].join('\n')],{type:'text/csv;charset=utf-8'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='clientes.csv';a.click();URL.revokeObjectURL(a.href)};
  const exportView=<><Heading icon={FileUp} title="Exportação de Dados" subtitle="Exporte seus dados sem enviá-los a outro serviço"/><div className="summary-strip"><span><strong>{data.clients.length}</strong>Total de Clientes</span><span><strong>{money(total)}</strong>Valor Total</span></div><Panel><h2>Exportar Dados</h2><p>O arquivo é gerado diretamente a partir desta base.</p><Button onClick={exportCsv}><Download/>Exportar CSV</Button></Panel></>;
  const whatsapp=<WhatsAppPanel key="whatsapp-center" allowed={manageSubscriptions} isMaster={currentUser.role==='master'}
    onClient={openCollectionClient} onAssisted={()=>{if(selectView('due'))setPendingOnly(true);}}/>;
  const messages=<><Heading icon={MessagesSquare} title="Configuração de Mensagens" subtitle="Personalize os textos das cobranças"/>{settingsForm('messages')}</>;
  const pix=<><Heading icon={Gem} title="Configurar PIX" subtitle="Cadastre o PIX usado nas cobranças desta equipe"/>{settingsForm('pix')}</>;
  const finance=financialWorkspace(financeSection);
  const billing=<><Heading icon={CreditCard} title="Acesso do Gestor" subtitle={`Ambiente de ${currentUser.organizationName}`}/><Panel><div className="ownership-card"><ShieldCheck/><div><h2>Dados separados por empresa</h2><p>Usuários desta empresa compartilham os mesmos clientes. Outras empresas não conseguem acessar estes dados.</p></div></div></Panel></>;
  const organizationsView=<><Heading icon={Building2} title="Empresas" subtitle="Crie ambientes separados para novos clientes do AR Gestor Pro"/><div className="team-grid"><Panel><h2>Nova empresa</h2><p>Ao criar, o responsável recebe uma conta Master para administrar seus próprios colaboradores.</p><form className="stack-form" onSubmit={e=>{e.preventDefault();const form=e.currentTarget;const f=new FormData(form);void manageOrganization('createOrganization',{name:f.get('name'),masterName:f.get('masterName'),masterEmail:f.get('masterEmail'),password:f.get('password')}).then(()=>{form.reset();setNotice('Empresa e acesso Master criados com sucesso.')}).catch(error=>setNotice((error as Error).message,'error'))}}><Field label="Nome da empresa"><Input name="name" required minLength={2}/></Field><Field label="Nome do responsável"><Input name="masterName" required minLength={2}/></Field><Field label="E-mail do Master"><Input name="masterEmail" type="email" required/></Field><Field label="Senha temporária"><Input name="password" type="password" required minLength={10}/></Field><Button type="submit"><Building2/>Criar empresa e acesso</Button></form></Panel><Panel><h2>Como funciona</h2><div className="team-explainer"><ShieldCheck/><p>Cada empresa possui clientes, equipe, PIX, mensagens e WhatsApp separados.</p></div><div className="team-explainer"><Users/><p>O Master da empresa cria colaboradores que enxergam somente o ambiente daquela empresa.</p></div></Panel></div><Panel><div className="section-toolbar"><span>{organizations.length} empresa(s)</span><Button variant="outline" onClick={()=>void loadOrganizations()}><RefreshCw/>Atualizar</Button></div><OperationalTable rows={organizations} ordering={organizationOrdering} searchLabel="Buscar empresa" searchText={org=>[org.name,org.slug].join(' ')}>{visible=><Table className="responsive-table"><TableHeader><TableRow><TableHead>Empresa</TableHead><TableHead>Plano</TableHead><TableHead>Usuários</TableHead><TableHead>Clientes</TableHead><TableHead>Status</TableHead><TableHead>Ações</TableHead></TableRow></TableHeader><TableBody>{visible.map(org=><TableRow key={org.id}><TableCell data-label="Empresa"><strong>{org.name}</strong><small>{org.slug}</small></TableCell><TableCell data-label="Plano"><select value={org.plan} onChange={e=>void manageOrganization('setOrganizationPlan',{id:org.id,plan:e.target.value}).catch(error=>setNotice((error as Error).message,'error'))}><option value="standard">Padrão</option><option value="pro">Pro</option><option value="internal">Interno</option></select></TableCell><TableCell data-label="Usuários">{org.users}</TableCell><TableCell data-label="Clientes">{org.clients}</TableCell><TableCell data-label="Status"><span className={'status '+(org.status==='active'?'status-em-dia':'status-vencido')}>{org.status==='active'?'Ativa':'Bloqueada'}</span></TableCell><TableCell data-label="Ações"><Button size="sm" variant="outline" disabled={org.id===currentUser.organizationId} onClick={()=>void manageOrganization('setOrganizationStatus',{id:org.id,status:org.status==='active'?'blocked':'active'}).catch(error=>setNotice((error as Error).message,'error'))}>{org.status==='active'?'Bloquear':'Ativar'}</Button></TableCell></TableRow>)}</TableBody></Table>}</OperationalTable></Panel></>;
  const teamView=<><Heading icon={UserPlus} title="Equipe" subtitle="Contas individuais com acesso aos mesmos dados"/>
    <div className="team-grid"><Panel><h2>Cadastrar pessoa</h2><p>Crie uma senha temporária e envie diretamente ao colega.</p><form className="stack-form" onSubmit={async e=>{e.preventDefault();const form=e.currentTarget;const f=new FormData(form);try{await manageUser('createUser',{name:f.get('name'),email:f.get('email'),password:f.get('password'),role:f.get('role')});form.reset();setNotice('Conta criada com sucesso.')}catch(error){setNotice((error as Error).message,'error')}}}><Field label="Nome"><Input name="name" required minLength={2}/></Field><Field label="E-mail"><Input name="email" type="email" required/></Field><Field label="Senha temporária"><Input name="password" type="password" required minLength={10}/></Field><Field label="Permissão"><select name="role" defaultValue="member"><option value="member">Colaborador</option><option value="master">Master</option></select></Field><Button type="submit"><UserPlus/>Criar conta</Button></form></Panel>
    <Panel><h2>Como funciona</h2><div className="team-explainer"><ShieldCheck/><p><strong>Master</strong> acessa tudo e administra a equipe.</p></div><div className="team-explainer"><Users/><p><strong>Colaborador</strong> acessa clientes, notas, cobranças e configurações compartilhadas.</p></div><p>As ações ficam registradas para você saber quem alterou cada item.</p></Panel></div>
    <Panel><div className="section-toolbar"><span>{team.users.length} conta(s)</span><Button variant="outline" onClick={()=>void loadTeam()}><RefreshCw/>Atualizar</Button></div><OperationalTable rows={team.users} ordering={teamOrdering} searchLabel="Buscar pessoa na equipe" searchText={person=>[person.name,person.email].join(' ')}>{visible=><Table className="responsive-table"><TableHeader><TableRow><TableHead>Pessoa</TableHead><TableHead>Permissão</TableHead><TableHead>Status</TableHead><TableHead>Financeiro</TableHead><TableHead>Último acesso</TableHead><TableHead>Ações</TableHead></TableRow></TableHeader><TableBody>{visible.map(person=><TableRow key={person.id}><TableCell data-label="Pessoa"><strong>{person.name}</strong><small>{person.email}</small></TableCell><TableCell data-label="Permissão"><span className="role-pill">{person.role==='master'?'Master':'Colaborador'}</span></TableCell><TableCell data-label="Status"><span className={'status '+(person.status==='active'?'status-em-dia':'status-vencido')}>{person.status==='active'?'Ativo':'Bloqueado'}</span></TableCell><TableCell data-label="Financeiro"><span className={'status '+((person.financeAccess||person.platformAdmin)?'status-em-dia':'status-vencido')}>{person.financeAccess||person.platformAdmin?'Liberado':'Sem acesso'}</span></TableCell><TableCell data-label="Último acesso">{person.lastLoginAt?new Date(person.lastLoginAt).toLocaleString('pt-BR'):'Nunca entrou'}</TableCell><TableCell data-label="Ações"><div className="team-actions"><Button size="sm" variant="outline" disabled={person.id===currentUser.id} onClick={()=>void manageUser('setRole',{id:person.id,role:person.role==='master'?'member':'master'}).catch(error=>setNotice((error as Error).message,'error'))}>{person.role==='master'?'Tornar colaborador':'Tornar Master'}</Button><Button size="sm" variant="outline" disabled={person.id===currentUser.id} onClick={()=>void manageUser('setStatus',{id:person.id,status:person.status==='active'?'blocked':'active'}).catch(error=>setNotice((error as Error).message,'error'))}>{person.status==='active'?'Bloquear':'Ativar'}</Button>{currentUser.platformAdmin&&!person.platformAdmin&&<Button size="sm" variant="outline" disabled={person.id===currentUser.id} onClick={()=>void manageUser('setFinanceAccess',{id:person.id,financeAccess:!person.financeAccess}).then(()=>setNotice(person.financeAccess?'Acesso financeiro removido.':'Acesso financeiro liberado.')).catch(error=>setNotice((error as Error).message,'error'))}>{person.financeAccess?'Retirar financeiro':'Liberar financeiro'}</Button>}<Button size="sm" variant="outline" onClick={()=>{const password=prompt('Digite a nova senha temporária (mínimo 10 caracteres):');if(password)void manageUser('resetPassword',{id:person.id,password}).then(()=>setNotice('Senha redefinida.')).catch(error=>setNotice((error as Error).message,'error'))}}><KeyRound/>Nova senha</Button></div></TableCell></TableRow>)}</TableBody></Table>}</OperationalTable></Panel>
    <Panel><div className="activity-heading"><div><h2>Atividade recente</h2><p>Acompanhe separadamente as alterações em clientes e colaboradores.</p></div><fieldset className="activity-filters"><legend className="sr-only">Filtrar atividades</legend><Button className={activityFilter==='all'?'activity-filter-active':''} size="sm" variant={activityFilter==='all'?'default':'outline'} onClick={()=>setActivityFilter('all')}>Ver todas <span>{team.audit.length}</span></Button><Button className={activityFilter==='clients'?'activity-filter-active':''} size="sm" variant={activityFilter==='clients'?'default':'outline'} onClick={()=>setActivityFilter('clients')}>Clientes <span>{team.audit.filter(entry=>entry.entityType==='client').length}</span></Button><Button className={activityFilter==='team'?'activity-filter-active':''} size="sm" variant={activityFilter==='team'?'default':'outline'} onClick={()=>setActivityFilter('team')}>Colaboradores <span>{team.audit.filter(entry=>entry.entityType==='user'||entry.entityType==='session').length}</span></Button></fieldset></div><div className="audit-list">{filteredAudit.length?filteredAudit.map(entry=><div key={entry.id}><strong>{entry.userName}</strong><span>{activityLabels[entry.action]??entry.action.replaceAll('_',' ')}{entry.details?' · '+entry.details:''}</span><time>{new Date(entry.createdAt).toLocaleString('pt-BR')}</time></div>):<p className="empty-copy">Nenhuma atividade nesta categoria.</p>}</div></Panel>
  </>;
  const profile = showNotificationPreferences ? <>
    <Heading icon={Bell} id="profile-notification-title" title="Notificações" subtitle="Horários, tipos de alerta e dispositivos"/>
    <NotificationPreferences />
  </> : <>
    <Heading icon={Settings} title="Gerenciar Perfil" subtitle="Sua conta e preferências"/>
    <div className="team-grid">
      <Panel>
        <h2>{currentUser.name}</h2>
        <p>{currentUser.email}</p>
        <span className="role-pill">{currentUser.role==='master'?'Master':'Colaborador'}</span>
        <div className="profile-setting"><VersionLabel/><Button size="sm" variant="outline" onClick={()=>selectView('about')}><Info/>Sobre o sistema</Button></div>
      </Panel>
      <Panel>
        <h2>Preferências</h2>
        <div className="profile-setting"><div><h3>Modo escuro</h3><p>Preferência salva neste dispositivo.</p></div>
          <button className="profile-theme-switch" type="button" role="switch" aria-label="Ativar ou desativar o modo escuro" aria-checked={theme==='dark'} onClick={()=>setTheme(theme==='dark'?'light':'dark')}><span/></button>
        </div>
        <Button className="profile-notification-link" variant="ghost" onClick={openNotificationPreferences}>
          <Bell aria-hidden="true"/>Notificações<ChevronRight aria-hidden="true"/>
        </Button>
      </Panel>
      <Panel><h2>Alterar senha</h2><form className="stack-form" onSubmit={async e=>{e.preventDefault();const f=new FormData(e.currentTarget);try{const response=await fetch('/api/auth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'changePassword',currentPassword:f.get('currentPassword'),newPassword:f.get('newPassword')})});const result=await response.json() as {error?:string};if(!response.ok)throw new Error(result.error||'Não foi possível alterar a senha.');alert('Senha alterada. Entre novamente com a nova senha.');onLogout()}catch(error){setNotice((error as Error).message,'error')}}}><Field label="Senha atual"><Input name="currentPassword" type="password" required/></Field><Field label="Nova senha"><Input name="newPassword" type="password" minLength={10} required/></Field><Button type="submit"><KeyRound/>Alterar senha</Button></form></Panel>
    </div>
  </>;
  const about=<><Heading icon={Info} title="Sobre o sistema"/><AboutSystem/></>;
  const viewContent:{[K in View]:React.ReactNode}={dashboard,clients,categories,search,due,notes,reports,charts,reminders,export:exportView,whatsapp,messages,pix,finance,billing,team:teamView,organizations:organizationsView,profile,about};

  const customerContacts = <>
    <div className="client-form-grid">
      <Field label="Nome completo"><Input name="name" required maxLength={191} placeholder="Nome do cliente" value={clientName} onChange={event=>{setClientName(event.currentTarget.value);clearDuplicatePreview()}} className={duplicateHighlights.includes('name')?'duplicate-input-highlight':''}/></Field>
      <Field label="WhatsApp (opcional)"><Input name="whatsapp" type="tel" inputMode="tel" maxLength={40} placeholder="+55 (21) 99163-5584" value={clientWhatsapp} onChange={event=>{setClientWhatsapp(event.currentTarget.value);clearDuplicatePreview()}} className={duplicateHighlights.includes('whatsapp')?'duplicate-input-highlight':''}/></Field>
      <Field label="Chat ID do Telegram (opcional)"><Input name="telegramChatId" defaultValue={editingClient?.telegramChatId??''}/></Field>
      <Field label="Categoria"><select name="categoryId" defaultValue={editingClient?.categoryId??''}><option value="">Sem categoria</option>{data.categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
    </div>
    <div className={duplicateHighlights.includes('phone')?'duplicate-editor-highlight':''}>
      <ClientPhonesEditor phones={clientPhones} onChange={phones=>{setClientPhones(phones);clearDuplicatePreview()}}/>
    </div>
    {(duplicateChecking||duplicateDetection||approvedDuplicateResolution)&&<div className="duplicate-check-status" aria-live="polite">
      {approvedDuplicateResolution?'Cliente distinto confirmado. A justificativa será registrada ao salvar.':
        duplicateChecking?'Verificando nomes e contatos semelhantes…':
        duplicateDetection?.requiresResolution?<Button type="button" size="sm" variant="outline" onClick={()=>setDuplicateOpen(true)}>Rever possíveis duplicidades</Button>:
        duplicateDetection?.matches.length?'Há nomes parcialmente semelhantes. Você pode salvar normalmente.':'Nenhum conflito moderado ou alto encontrado.'}
    </div>}
  </>;
  const customerNotes = <Field label="Observações do cliente"><Textarea className="client-notes" name="observation" rows={4} defaultValue={editingClient?.observation??''}/></Field>;
  const customerError = customerFormError && !duplicateOpen && <p className="duplicate-form-error" role="alert">{customerFormError}</p>;
  const registration = <div className="client-registration">
    <Button type="button" variant="ghost" size="sm" onClick={() => selectView('clients')} disabled={customerSaving}>
      <ArrowLeft />Meus Clientes
    </Button>
    <Heading icon={UserPlus} title="Cadastrar cliente" />
    <form className="client-registration-form" onSubmit={submitCustomer}>
      <fieldset className="client-registration-grid" disabled={customerSaving}>
        <section className="client-registration-card stack-form" aria-labelledby="registration-client-title">
          <h2 id="registration-client-title">Dados do cliente</h2>
          {customerContacts}
          {manageSubscriptions && <NewCollectionConsent />}
          {customerNotes}
        </section>
        <ClientDevicesEditor devices={clientDevices} onChange={setClientDevices} licenseAccounts={data.licenseAccounts}/>
        <ClientRegistrationBilling canManage={manageSubscriptions} />
      </fieldset>
      <div className="client-registration-actions">
        {customerError}
        <Button type="submit" disabled={customerSaving}><UserPlus />{customerSaving?'Salvando…':'Salvar cadastro'}</Button>
      </div>
    </form>
  </div>;

  const notificationPreferencesView = !registeringClient && view === 'profile' && showNotificationPreferences;
  const operationalClientsView = !registeringClient && (view === 'clients' || view === 'search' || view === 'due');
  const currentPage = registeringClient ? 'Cadastrar cliente'
    : view === 'due' && pendingOnly ? 'Cobranças pendentes'
      : notificationPreferencesView ? 'Notificações'
        : view === 'finance' ? financeSections[financeSection] : views.find(item => item.key === view)?.label;

  return <div className="gestor-root">
    <a className="skip-link" href="#workspace-content">Ir para o conteúdo</a>
    <SidebarProvider defaultOpen>
      <Sidebar className="gestor-sidebar" collapsible="icon">
        <SidebarHeader className="brand-block"><BrandLockup subtitle="Enterprise Edition" /></SidebarHeader>
        <SidebarContent><Navigation view={registeringClient?'clients':view} onSelect={selectView} currentUser={currentUser}
          financeSection={financeSection} financeExpanded={financeMenuOpen??view==='finance'} setFinanceExpanded={setFinanceMenuOpen}
          onFinance={section=>{setFinanceMenuOpen(true);setFinanceSection(section);selectView('finance');}}/></SidebarContent>
        <SidebarFooter className="sidebar-footer">
          <strong>{currentUser.organizationName}</strong>
          <button className="sidebar-version" type="button" onClick={()=>selectView('about')} aria-label="Sobre o sistema e versão instalada"><VersionLabel /></button>
        </SidebarFooter>
      </Sidebar>
      <SidebarInset className={'app-shell' + (operationalClientsView ? ' client-registry-shell' : '')}>
        <header className="topbar">
          <SidebarTrigger />
          <div className="topbar-context" title={currentUser.organizationName}>{currentUser.organizationName}</div>
          <div className="topbar-actions">
            <button className="user-chip" type="button" aria-label={`Perfil de ${currentUser.name}`} onClick={()=>selectView('profile')}>
              <span aria-hidden="true">{currentUser.name.slice(0,1).toUpperCase()}</span>
              <div><strong>{currentUser.name}</strong><small>{currentUser.role==='master'?'Master':'Colaborador'}</small></div>
            </button>
            <NotificationCenter onOpenPreferences={openNotificationPreferences} onNavigate={async destination => {
              if (destination.page === 'dashboard') {
                selectView('dashboard');
                return;
              }
              if (destination.page === 'pending-billing') {
                if (selectView('due')) setPendingOnly(true);
                return;
              }
              if (destination.page === 'finance') {
                if (!financeAllowed) { setNotice('Seu perfil não tem acesso ao lançamento financeiro vinculado.','error'); return; }
                if (selectView('finance')) {
                  setFinanceSection(destination.section);
                  setFinanceTarget(destination.transactionId ?? null);
                }
                return;
              }
              if (!selectView('clients')) return;
              const available = dataLoading ? await load() : data;
              openNotificationClient(destination.clientId, available?.clients ?? []);
            }}/>
            <ThemeToggle/>
            <Button variant="outline" size="lg" aria-label="Sair" onClick={onLogout}><LogOut aria-hidden="true"/><span className="logout-text">Sair</span></Button>
          </div>
        </header>
        {notice&&<div key={notice.id} className={notice.closing?'notice is-closing':'notice'}><output role={notice.kind==='error'?'alert':'status'}>{notice.message}</output><Button variant="ghost" size="icon-sm" aria-label="Fechar mensagem" onClick={closeNotice}><X aria-hidden="true"/></Button></div>}
        <main
          id="workspace-content"
          className={'dashboard-content' + (operationalClientsView ? ' client-registry-workspace' : '') +
            (!registeringClient && (view === 'finance' || view === 'charts') ? ' workspace-finance-content' : '')}
          tabIndex={-1}
        >
          {(registeringClient||view!=='dashboard')&&<nav className="workspace-breadcrumb" aria-label="Caminho da página">
            <ol>
              <li><button type="button" onClick={()=>selectView('dashboard')}>Dashboard</button></li>
              <li aria-hidden="true"><ChevronRight/></li>
              {registeringClient&&<>
                <li><button type="button" onClick={()=>selectView('clients')}>Meus Clientes</button></li>
                <li aria-hidden="true"><ChevronRight/></li>
              </>}
              {notificationPreferencesView && <>
                <li><button type="button" onClick={() => selectView('profile')}>Perfil</button></li>
                <li aria-hidden="true"><ChevronRight/></li>
                <li>Preferências</li>
                <li aria-hidden="true"><ChevronRight/></li>
              </>}
              <li aria-current="page">{currentPage}</li>
            </ol>
          </nav>}
          {dataLoading ? <output className="module-loading">Carregando dados da empresa…</output>
            : registeringClient&&!customerOpen ? registration : viewContent[view]}
        </main>
    </SidebarInset>
    {whatsappDraft && <BillingWhatsAppDialog key={whatsappDraft.confirmationId} draft={whatsappDraft} onClose={()=>setWhatsappDraft(null)}
      onConfirmed={()=>{setWhatsappDraft(null);setNotice('Envio manual confirmado no histórico de cobranças.')}}/>}
    <Dialog open={customerOpen} onOpenChange={open=>{if(customerSaving||duplicateBusy)return;setCustomerOpen(open);if(!open)resetCustomerForm()}}>
      <DialogContent className="customer-dialog">
        {operationalClientsView && editingClient ? <>
          <DialogHeader>
            <DialogTitle>{editingClient.name}</DialogTitle>
            <DialogDescription>Consulte os dados completos ou faça as alterações permitidas.</DialogDescription>
          </DialogHeader>
          {clientProfileActions(editingClient, view === 'due' && pendingOnly)}
        </> : <DialogHeader>
          <DialogTitle>Editar Cliente</DialogTitle>
          <DialogDescription>Atualize os dados do cliente e salve as alterações.</DialogDescription>
        </DialogHeader>}
        {editingClient && <form key={editingClient.id} className="stack-form" onSubmit={submitCustomer}>
          {customerContacts}
          {manageSubscriptions && <ClientCollectionSettings key={editingClient.id} id={editingClient.id} draftPhone={clientWhatsapp} />}
          <ClientDevicesEditor devices={clientDevices} onChange={setClientDevices} licenseAccounts={data.licenseAccounts}/>
          {customerNotes}
          <div className="client-form-grid">
            <Field label="Data de vencimento"><Input type="date" name="dueDate" required readOnly defaultValue={editingClient.dueDate}/>{manageSubscriptions&&<small>Altere em Gerenciar assinatura.</small>}</Field>
            <Field label="Valor mensal (R$)"><Input type="number" name="amount" min="0" step="0.01" required readOnly={!manageSubscriptions} defaultValue={editingClient.amount}/></Field>
          </div>
          <div className="billing-access-card"><div><span>Cobrança e acesso</span><strong>{clientDisplayStatus(editingClient).label}</strong>{editingClient.billingReason&&<small>{editingClient.billingReason}</small>}</div>{manageSubscriptions&&<Button type="button" variant="outline" onClick={()=>{setCustomerOpen(false);setSubscription({client:editingClient,view:'overview'})}}><CreditCard/>Gerenciar assinatura</Button>}</div>
          {customerError}
          <Button type="submit" disabled={customerSaving}><Pencil/>{customerSaving?'Salvando…':'Salvar alterações'}</Button>
        </form>}
      </DialogContent>
    </Dialog>
    <CustomerDuplicateDialog
      open={duplicateOpen}
      detection={duplicateDetection}
      selectedClientId={duplicateSelectedId}
      current={{id:editingClient?.id,name:clientName,phones:clientPhones.map(item=>item.phone),whatsapp:clientWhatsapp}}
      justification={duplicateJustification}
      busy={duplicateBusy||customerSaving}
      error={customerFormError}
      existingDetails={duplicateViewedClient&&<div className="duplicate-existing-details">
        <h3>#{duplicateViewedClient.id} {duplicateViewedClient.name}</h3>
        <dl>
          <dt>Telefones</dt><dd>{duplicateViewedClient.phones.map(item=>item.phone).filter(Boolean).join(' · ')||duplicateViewedClient.phone||'Não informado'}</dd>
          <dt>WhatsApp</dt><dd>{duplicateViewedClient.whatsapp||'Não informado'}</dd>
          <dt>Categoria</dt><dd>{duplicateViewedClient.categoryName||'Sem categoria'}</dd>
          <dt>Vencimento</dt><dd>{new Date(duplicateViewedClient.dueDate+'T12:00:00').toLocaleDateString('pt-BR')}</dd>
        </dl>
        <ClientTechnicalDetails client={duplicateViewedClient}/>
        {duplicateViewedClient.observation&&<p>{duplicateViewedClient.observation}</p>}
      </div>}
      onBack={()=>{setDuplicateViewedClient(null);setCustomerFormError('')}}
      onSelectClient={setDuplicateSelectedId}
      onJustificationChange={setDuplicateJustification}
      onUseExisting={match=>void selectExistingDuplicate(match)}
      onViewExisting={match=>void viewExistingDuplicate(match)}
      onComplement={complementDuplicate}
      onConfirmDistinct={confirmDistinctDuplicate}
      onCancel={cancelDuplicate}
    />
    <CustomerDuplicateReportDialog
      open={duplicateReportOpen}
      loading={duplicateReportLoading}
      generatedAt={duplicateReportGeneratedAt}
      conflicts={duplicateReport}
      onOpenChange={setDuplicateReportOpen}
    />
    {subscription&&<SubscriptionDialog key={subscription.client.id} client={subscription.client} initialView={subscription.view}
      onClose={()=>setSubscription(null)} onSaved={async message=>{await load();setFinanceRevision(value=>value+1);setNotice(message??'Assinatura atualizada. Consulte o histórico para ver a operação.')}}/>}
    <Dialog open={Boolean(billingClient)} onOpenChange={open=>{if(!open)setBillingClient(null)}}>
      <DialogContent className="relief-dialog">
        <DialogHeader><DialogTitle>Gerenciar isenção</DialogTitle><DialogDescription>{billingClient?.name}</DialogDescription></DialogHeader>
        {billingClient&&<form className="stack-form" onSubmit={async event=>{
          event.preventDefault();
          const button=(event.nativeEvent as SubmitEvent).submitter;
          const mode=button?.getAttribute('value')==='normal'?'normal':billingReliefMode;
          const fields=new FormData(event.currentTarget);
          try{
            await mutate('setClientBillingRelief',{id:billingClient.id,mode,reason:fields.get('reason'),endsAt:fields.get('endsAt')});
            setBillingClient(null);
            setNotice(mode==='normal'?'Cobrança normal retomada.':'Isenção registrada.');
          }catch(error){setNotice((error as Error).message,'error')}
        }}>
          <Field label="Tipo de isenção"><select value={billingReliefMode} onChange={event=>setBillingReliefMode(event.target.value as BillingReliefMode)}>
            <option value="exempt_until">Isento até uma data</option><option value="exempt_indefinite">Isento sem prazo</option>
          </select></Field>
          {billingReliefMode==='exempt_until'&&<Field label="Isento até"><Input type="date" name="endsAt" min={dateKey()} required defaultValue={billingClient.billingEndsAt&&billingClient.billingEndsAt>=dateKey()?billingClient.billingEndsAt:dateKey()}/></Field>}
          <Field label="Motivo"><Textarea name="reason" required maxLength={500} rows={3}/></Field>
          <div className="subscription-actions">
            <Button type="submit"><Gift/>Aplicar isenção</Button>
            {isBillingReliefActive(billingClient)&&<Button type="submit" value="normal" variant="outline"><RefreshCw/>Retomar cobrança normal</Button>}
          </div>
        </form>}
      </DialogContent>
    </Dialog>
    <Dialog open={Boolean(blockingClient)} onOpenChange={open=>{if(!open)setBlockingClient(null)}}><DialogContent className="block-dialog"><DialogHeader><DialogTitle>Gerenciar bloqueio</DialogTitle><DialogDescription>{blockingClient?`Escolha o estado de acesso de ${blockingClient.name}.`:''}</DialogDescription></DialogHeader>{blockingClient&&(()=>{const status=clientDisplayStatus(blockingClient);const canBlockPermanently=overdueDays(blockingClient.dueDate)>PAYMENT_GRACE_DAYS;return <div className="block-options"><div className="block-current"><span className={'status status-'+status.key}>{status.label}</span>{status.isAutomaticBlock&&<small>Aplicado automaticamente porque a carência de 5 dias terminou.</small>}</div><Button variant="outline" disabled={blockingClient.blockStatus==='temporary_blocked'||status.isAutomaticBlock} onClick={()=>void changeClientBlock(blockingClient,'temporary_blocked')}><Lock/>Bloqueio temporário</Button><Button variant="destructive" disabled={!canBlockPermanently||blockingClient.blockStatus==='permanently_blocked'} title={canBlockPermanently?'':'Disponível a partir do 6º dia de atraso'} onClick={()=>void changeClientBlock(blockingClient,'permanently_blocked')}><Lock/>Bloqueio definitivo</Button>{blockingClient.blockStatus!=='active'&&<Button variant="outline" onClick={()=>void changeClientBlock(blockingClient,'active')}><Unlock/>Desbloquear manualmente</Button>}<p>{canBlockPermanently?'O prazo de carência terminou. O bloqueio definitivo está liberado.':`O bloqueio definitivo ficará disponível após ${PAYMENT_GRACE_DAYS} dias de atraso. Durante a carência, a legenda permanece amarela.`}</p>{status.isAutomaticBlock&&<p>Para liberar um bloqueio automático por atraso, use “Receber e renovar”.</p>}</div>})()}</DialogContent></Dialog>
  </SidebarProvider></div>;
}
