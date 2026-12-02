export function customerDuplicateLockName(organizationId: number) {
  if (!Number.isInteger(organizationId) || organizationId <= 0) {
    throw new Error('Empresa inválida para a proteção contra duplicidades.');
  }
  return `ar_gestor_duplicate_client_${organizationId}`;
}

export class CustomerDuplicateLockTimeoutError extends Error {
  constructor() {
    super(
      'Outro cadastro de cliente está sendo concluído. Tente novamente em alguns segundos.',
    );
    this.name = 'CustomerDuplicateLockTimeoutError';
  }
}

export async function runWithCustomerDuplicateLock<T>({
  organizationId,
  acquire,
  release,
  callback,
}: {
  organizationId: number;
  acquire: (lockName: string) => Promise<boolean>;
  release: (lockName: string) => Promise<void>;
  callback: () => Promise<T>;
}) {
  const lockName = customerDuplicateLockName(organizationId);
  let acquired = false;
  try {
    acquired = await acquire(lockName);
    if (!acquired) throw new CustomerDuplicateLockTimeoutError();
    return await callback();
  } finally {
    if (acquired) await release(lockName);
  }
}
