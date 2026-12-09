const secret = process.env.AUTOMATION_SECRET;
if (!secret) throw new Error('AUTOMATION_SECRET indisponível para o agendamento de notificações.');

try {
  const response = await fetch('https://argestorpro.com.br/api/automation/billing-push', {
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
