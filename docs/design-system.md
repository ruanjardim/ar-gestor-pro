# AR Enterprise Design System

A AR Dev Studio mantém o padrão visual do AR Gestor Pro. Os tokens de cor, espaçamento, borda, foco e superfície ficam em `app/tokens.css`. As telas compartilham os componentes de `components/ui/` e usam `app/modern.css` para navegação, tabelas operacionais, indicadores e telas de acesso.

## Identidade e componentes

- **Paleta** — use preto institucional, branco, cinzas e azul de ação conforme os tokens. Use verde, vermelho e amarelo para estados operacionais identificados também por texto. No modo escuro, use `#161616`, `#262626` e `#393939` com texto `#F4F4F4` ou `#C6C6C6`.
- **Tipografia** — IBM Plex Sans variável, distribuição oficial IBM `@ibm/plex-sans-variable@1.0.0`, arquivo Roman Latin1 e licença OFL em `app/fonts/`. Use títulos semibold, texto de 14 a 16 px e figuras tabulares para dinheiro, datas e contagens.
- **Layout** — use cabeçalho institucional, módulos agrupados, navegação recolhível, ações primárias e secundárias, busca, ordenação e paginação. Tabelas se adaptam à largura do conteúdo e o PWA respeita as áreas seguras do aparelho.
- **Dados** — calcule comparações sobre movimentações efetivamente realizadas, respeite a data efetiva e exiba os dois recortes. Use valores em reais e omita a variação percentual quando a base anterior estiver zerada.
- **Acessibilidade** — mantenha o foco visível, labels, nomes acessíveis, contraste nos dois temas e alvos de toque adequados. Use animação somente como feedback e respeite movimento reduzido.

[IBM Carbon](https://carbondesignsystem.com/) · [SAP Fiori](https://www.sap.com/design-system/fiori-design-web/v1-154/discover/sap-products/sap-s4hana-only/best-practices-for-designing-sap-fiori-apps) · [Oracle Redwood](https://redwood.oracle.com/) · [WCAG 2.2](https://www.w3.org/TR/WCAG22/)

## Publicação e rollback

1. Compare a versão de `package.json`, as tags, as Releases e o commit ativo na Hostinger. A primeira release formal, `0.2.0`, parte do pacote `0.1.0` publicado no commit `346e566`. É uma atualização compatível com novos recursos de interface e versionamento.
2. Prepare a release com `npm version <versão> --no-git-tag-version` e uma entrada datada no CHANGELOG. Rode `npm run release:check`, lint, testes, tipos, build e validação de navegador. O build lê a versão do pacote e a data e o histórico do changelog, e registra a revisão Git no identificador.
3. Envie a alteração à branch de produção pelo fluxo normal do Git. Aguarde o deploy existente e verifique a versão em `/api/health`, o acesso às telas, os assets do PWA, a Central de Cobranças e a execução do cron. Publique a tag anotada e a GitHub Release apontando para o commit validado.
4. Em caso de regressão crítica, volte à revisão estável pelo histórico da Hostinger ou reverta a publicação com um novo commit. Confirme o ambiente ativo e o cron após a recuperação. Preserve os registros financeiros e as configurações de produção.
