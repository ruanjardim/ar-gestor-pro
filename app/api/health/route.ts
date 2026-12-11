import { ensureAppLicenseSchema, ensureBillingPushSchema, ensureClientDevicesSchema, ensureClientPhonesSchema, ensureCustomerDuplicateSchema, ensureEnterpriseFinanceSchema, ensureFinancialPlanningSchema, ensureNotificationReadSchema, ensureSubscriptionBillingSchema } from '@/db';
import { billingVapidDetails } from '@/lib/billing-push-transport';
import { release } from '@/lib/release';

export const dynamic = 'force-dynamic';

export async function GET() {
  const [clientDevicesReady, clientPhonesReady, financialPlanningReady, customerDuplicatesReady, subscriptionsReady, pushTablesReady, enterpriseFinanceReady, appLicensesReady, notificationReadsReady] = await Promise.all([
    ensureClientDevicesSchema(),
    ensureClientPhonesSchema(),
    ensureFinancialPlanningSchema(),
    ensureCustomerDuplicateSchema(),
    ensureSubscriptionBillingSchema(),
    ensureBillingPushSchema(),
    ensureEnterpriseFinanceSchema(),
    ensureAppLicenseSchema(),
    ensureNotificationReadSchema(),
  ]);
  const ready = clientDevicesReady && clientPhonesReady && financialPlanningReady && customerDuplicatesReady && subscriptionsReady && enterpriseFinanceReady && appLicensesReady && notificationReadsReady;
  return Response.json({
    status: ready ? 'ok' : 'degraded',
    release: 'flexible-subscription-billing',
    version: release.version,
    build: release.build,
    publishedOn: release.publishedOn,
    checks: {
      clientDevices: clientDevicesReady,
      clientPhones: clientPhonesReady,
      financialPlanning: financialPlanningReady,
      enterpriseFinance: enterpriseFinanceReady,
      appLicenses: appLicensesReady,
      notificationReads: notificationReadsReady,
      customerDuplicates: customerDuplicatesReady,
      subscriptions: subscriptionsReady,
      billingPush: pushTablesReady && Boolean(billingVapidDetails() && process.env.AUTOMATION_SECRET),
    },
  }, { status: ready ? 200 : 503 });
}
