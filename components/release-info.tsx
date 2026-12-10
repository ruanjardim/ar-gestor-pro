import { formatPublicationDate, release } from '@/lib/release';

export function VersionLabel() {
  return <span className="release-version">Versão {release.version}</span>;
}

export function AboutSystem() {
  return <section className="about-system content-card" aria-labelledby="about-product">
    <h2 id="about-product">AR Gestor Pro Enterprise</h2>
    <dl className="release-details">
      <div><dt>Versão instalada</dt><dd>{release.version}</dd></div>
      <div><dt>Publicação</dt><dd>{release.publishedOn
        ? <time dateTime={release.publishedOn}>{formatPublicationDate(release.publishedOn)}</time>
        : 'Ambiente de desenvolvimento'}</dd></div>
      <div><dt>Identificador do build</dt><dd><code>{release.build}</code></dd></div>
      <div><dt>Desenvolvedora</dt><dd>AR Dev Studio</dd></div>
    </dl>
    <h3>Histórico de atualizações</h3>
    {release.history.length
      ? release.history.map(entry => <details key={entry.version} className="release-history" open={entry.version === release.version}>
        <summary>Versão {entry.version} · <time dateTime={entry.date}>{formatPublicationDate(entry.date)}</time></summary>
        <ul>{entry.changes.map(change => <li key={change}>{change}</li>)}</ul>
      </details>)
      : <p>O histórico estará disponível na publicação desta versão.</p>}
    <p className="release-copyright">© AR Dev Studio. Todos os direitos reservados.</p>
  </section>;
}
