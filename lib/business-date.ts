export const saoPauloTimeZone = 'America/Sao_Paulo';

export function saoPauloDateKey(date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: saoPauloTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));

  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function addDaysToDateKey(value: string, days: number) {
  const date = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) throw new Error('Data inválida.');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function isDateKey(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function dateKeyDifference(later: string, earlier: string) {
  return (Date.parse(`${later}T12:00:00Z`) - Date.parse(`${earlier}T12:00:00Z`)) / 86_400_000;
}

export function addMonthsToDateKey(value: string, months: number, anchorDay = Number(value.slice(8, 10))) {
  const date = new Date(`${value}T12:00:00Z`);
  if (!isDateKey(value) || !Number.isInteger(months) || !Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31) {
    throw new Error('Data inválida.');
  }
  date.setUTCMonth(date.getUTCMonth() + months + 1, 0);
  date.setUTCDate(Math.min(anchorDay, date.getUTCDate()));
  return date.toISOString().slice(0, 10);
}
