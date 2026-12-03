import { ensureClientDevicesSchema, ensureClientPhonesSchema, ensureCustomerDuplicateSchema, ensureFinancialPlanningSchema, ensureSubscriptionBillingSchema } from '@/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  const [clientDevicesReady, clientPhonesReady, financialPlanningReady, customerDuplicatesReady, subscriptionsReady] = await Promise.all([
    ensureClientDevicesSchema(),
    ensureClientPhonesSchema(),
    ensureFinancialPlanningSchema(),
    ensureCustomerDuplicateSchema(),
    ensureSubscriptionBillingSchema(),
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
    },
  }, { status: ready ? 200 : 503 });
}
