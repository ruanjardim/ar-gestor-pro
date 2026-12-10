export function requestText(value: unknown, fallback = '') {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value) : fallback;
}
