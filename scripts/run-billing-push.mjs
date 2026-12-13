const secret = process.env.AUTOMATION_SECRET;
if (!secret) throw new Error('AUTOMATION_SECRET indisponível para o agendamento de notificações.');

try {
  const configured = process.env.AR_GESTOR_AUTOMATION_ORIGIN?.trim();
  const origin = new URL(configured || 'https://argestorpro.com.br');
  const sandbox = ['true', 'when-ready'].includes(process.env.EFI_PIX_ENABLED) && (process.env.EFI_PIX_ENV || 'sandbox') === 'sandbox';
  if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.username || origin.password || origin.search || origin.hash
    || sandbox && (!configured || ['argestorpro.com.br', 'www.argestorpro.com.br'].includes(origin.hostname))) {
    throw new Error('Configure a origem HTTPS do próprio ambiente de automação.');
  }
  const response = await fetch(new URL('/api/automation/billing-push', origin), {
    method: 'POST',
    headers: { 'x-ar-automation-secret': secret },
    redirect: 'error',
    signal: AbortSignal.timeout(55_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const result = await response.json();
  console.log(JSON.stringify(result));
} catch (error) {
  console.error('[billing-push] Agendamento não concluído.', error instanceof Error ? error.message : 'Falha de execução.');
  process.exitCode = 1;
}
