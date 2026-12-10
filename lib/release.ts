type ReleaseEntry = { version: string; date: string; changes: string[] };
type ReleaseInfo = { version: string; build: string; publishedOn: string | null; history: ReleaseEntry[] };

export const release = JSON.parse(process.env.NEXT_PUBLIC_AR_RELEASE ?? '{"version":"desenvolvimento","build":"local","publishedOn":null,"history":[]}') as ReleaseInfo;

const publicationDate = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeZone: 'UTC' });

export function formatPublicationDate(date: string) {
  return publicationDate.format(new Date(`${date}T00:00:00Z`));
}
