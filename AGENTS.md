<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## AR Enterprise Design System

- Use os tokens de `app/tokens.css` e os componentes compartilhados. Consulte [o guia do design system](docs/design-system.md).
- A paleta institucional combina preto `#161616`, azul de ação `#0F62FE`, hover `#0353E9`, pressionado `#002D9C`, branco `#FFFFFF`, fundo `#F4F4F4`, cinza `#525252` e bordas `#E0E0E0`. Sucesso, erro e atenção usam `#198038`, `#DA1E28` e `#F1C21B`, com os tons de contraste definidos para cada tema.
- Use IBM Plex Sans local sob OFL, bordas de até 4 px, números tabulares e componentes sólidos. Evite degradês, neon, glassmorphism, sombras decorativas e emojis de ornamentação.
- Carbon orienta cor e tipografia, SAP Fiori orienta a organização operacional e Oracle Redwood orienta a apresentação de indicadores. Use a marca e os componentes do próprio AR Gestor Pro.
- Garanta áreas de toque, funcionamento das tabelas em telas estreitas, áreas seguras do iPhone, foco visível, navegação por teclado, labels, texto para estados financeiros e respeito a movimento reduzido. Use WCAG 2.2 AA como meta verificável.
- Indicadores e comparações devem usar dados autorizados e lançamentos reais. Use intervalos equivalentes, formatação pt-BR e a regra de cálculo existente.

## Releases e produção

- Use Conventional Commits e SemVer. Atualize a versão do pacote apenas na preparação de uma release, sincronize o lockfile pelo npm e atualize o CHANGELOG. O build gera a versão exibida e o identificador público.
- Antes de publicar, execute `npm run release:check`, `npm test`, `npm run lint`, a checagem de tipos e o build de produção. Rode as integrações em banco descartável e valide as telas afetadas em desktop e mobile nos dois temas.
- Use o GitHub e o deploy Git existente da Hostinger. Confira o commit do ambiente ativo e preserve a revisão anterior. Após validar produção, publique a tag `vMAJOR.MINOR.PATCH` e a Release correspondente.
- Preserve autenticação, permissões, isolamento por empresa, dados e configurações do PWA. Não inclua segredos no Git, não use force push, não realize migrações destrutivas e não contrate serviços pagos sem autorização específica.
