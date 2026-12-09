import { ensureBillingPushSchema, ensureClientDevicesSchema, ensureClientPhonesSchema, ensureCustomerDuplicateSchema, ensureFinancialPlanningSchema, ensureSubscriptionBillingSchema } from '@/db';
import { billingVapidDetails } from '@/lib/billing-push-transport';

export const dynamic = 'force-dynamic';

export async function GET() {
  const [clientDevicesReady, clientPhonesReady, financialPlanningReady, customerDuplicatesReady, subscriptionsReady, pushTablesReady] = await Promise.all([
    ensureClientDevicesSchema(),
    ensureClientPhonesSchema(),
    ensureFinancialPlanningSchema(),
    ensureCustomerDuplicateSchema(),
    ensureSubscriptionBillingSchema(),
    ensureBillingPushSchema(),
  ]);
  const ready = clientDevicesReady && clientPhonesReady && financialPlanningReady && customerDuplicatesReady && subscriptionsReady;
  return Response.json({
    status: ready ? 'ok' : 'degraded',
    release: 'flexible-subscription-billing',
    checks: {
      clientDevices: clientDevicesReady,
      clientPhones: clientPhonesReady,
      financialPlanning: financialPlanningReady,
      customerDuplicates: customerDuplicatesReady,
      subscriptions: subscriptionsReady,
      billingPush: pushTablesReady && Boolean(billingVapidDetails() && process.env.AUTOMATION_SECRET),
    },
  }, { status: ready ? 200 : 503 });
}
