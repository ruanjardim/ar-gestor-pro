import { ensureClientDevicesSchema, ensureClientPhonesSchema, ensureCustomerDuplicateSchema, ensureFinancialPlanningSchema } from '@/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  const [clientDevicesReady, clientPhonesReady, financialPlanningReady, customerDuplicatesReady] = await Promise.all([
    ensureClientDevicesSchema(),
    ensureClientPhonesSchema(),
    ensureFinancialPlanningSchema(),
    ensureCustomerDuplicateSchema(),
  ]);
  const ready = clientDevicesReady && clientPhonesReady && financialPlanningReady && customerDuplicatesReady;
  return Response.json({
    status: ready ? 'ok' : 'degraded',
    release: 'customer-duplicate-detection',
    checks: {
      clientDevices: clientDevicesReady,
      clientPhones: clientPhonesReady,
      financialPlanning: financialPlanningReady,
      customerDuplicates: customerDuplicatesReady,
    },
  }, { status: ready ? 200 : 503 });
}
