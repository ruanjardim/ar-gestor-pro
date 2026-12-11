export async function requestNotification<T>(
  url: string, options?: { body?: Record<string, unknown>; signal?: AbortSignal },
): Promise<T> {
  const response = await fetch(url, {
    cache: 'no-store',
    signal: options?.signal,
    ...(options?.body ? {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body),
    } : {}),
  });
  const payload = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || 'Não foi possível atualizar as notificações.');
  return payload;
}
