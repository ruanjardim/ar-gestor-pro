# Histórico de atualizações

## [0.12.5] - 2027-01-02

### Corrigido

- Os filtros de categoria e centro de custo em Contas a pagar e Contas a receber mostram as opções vinculadas aos títulos da situação e do período selecionados.

## [0.12.4] - 2026-12-31

### Corrigido

- Vencimentos lista toda a carteira em ordem de data, mostra o último pagamento e destaca a próxima cobrança com antecedência de três ou cinco dias.

## [0.12.3] - 2026-12-28

### Corrigido

- Atualizar o navegador mantém a tela aberta, inclusive as subseções do Financeiro e a Central de Cobranças.

## [0.12.2] - 2026-12-27

### Corrigido

- Contas bancárias e caixas podem ser arquivados e reativados. O arquivamento retira a conta da lista ativa e das opções de novos lançamentos, com saldo e extrato disponíveis no histórico financeiro.
- A seleção de texto em campos e páginas usa cores com contraste visível nos temas claro e escuro.

## [0.12.1] - 2026-12-26

### Alterado

- Lembretes individuais seguem o horário original de cadastro, sem concentrar o Web Push às 08h; cadastros antigos sem horário são distribuídos ao longo do dia. As réguas de vencimento, o histórico e a prevenção de duplicidade são preservados.

### Corrigido

- Mensagens temporárias desaparecem automaticamente após quatro segundos ou seis segundos para erros, preservando a central de notificações.
- A leitura fiscal corrige inclinação residual, reconhece cabeçalhos fragmentados e códigos alfanuméricos, e preserva dados das leituras anteriores.
- A conferência matemática sinaliza divergências entre itens, totais e parcelas sem inventar campos ou alterar lançamentos automaticamente.

## [0.12.0] - 2026-12-20

### Adicionado

- Central de Documentos Fiscais com originais privados, fila para revisão, histórico de alterações, filtros e exportação dos documentos e itens.
- Revisão de dados fiscais, produtos, tributos e parcelas. A leitura local aceita imagens WEBP e XML fiscal estruturado.
- Arquivamento sem movimentação, vínculo a pagamentos existentes e lançamento de parcelas confirmadas no livro financeiro.

### Corrigido

- O reconhecimento de DANFE usa posição dos campos, correção de perspectiva, contraste local e leitura de códigos para conferir os dados extraídos.
- Para registrar pagamento a partir de uma nota fiscal ou boleto, o operador precisa conferir e anexar um comprovante separado.

## [0.11.0] - 2026-12-19

### Adicionado

- Gerenciar assinatura distingue o ciclo de cobrança, a situação financeira e o estado operacional. Pagamento inicial, mensalidade, anuidade e pagamento avulso usam o histórico financeiro da assinatura.
- Cortesia e isenção podem ser registradas no ciclo sem lançar receita.

### Corrigido

- A reversão auditada aceita o primeiro pagamento e recompõe o vencimento, as cobranças planejadas e o caixa quando aplicável. Recebimentos conciliados seguem o procedimento do Financeiro.

## [0.10.0] - 2026-12-19

### Alterado

- Meus Clientes usa uma tabela cadastral compacta com ID, nome, CPF/CNPJ, telefone principal, e-mail e vencimento. A ausência de um dado é indicada por um traço.
- O nome e a linha abrem o cadastro individual, onde ficam a edição, os dados completos e as ações disponíveis para cada perfil.
- A busca da carteira aceita nome, ID, telefone e, quando disponíveis, CPF/CNPJ e e-mail. Os filtros e a ordenação existentes continuam disponíveis.

## [0.9.0] - 2026-12-13

### Adicionado

- A digitalização confere os dígitos da linha digitável e do código de barras do boleto e lê as parcelas de notas fiscais.
- O reconhecimento de PDFs digitais, digitalizações e fotos organiza os campos do documento para a conferência no Financeiro.

### Corrigido

- A digitalização identifica comprovantes de Pix já conciliados e exige comprovação e confirmação para registrar pagamentos ou recebimentos.

## [0.8.1] - 2026-12-13

### Corrigido

- Estornos de pagamentos de assinatura geram aviso no sino e Web Push após a confirmação.

### Adicionado

- Operações de clientes, assinaturas, Financeiro, cobranças e administração entram na central de notificações conforme as permissões de cada perfil.

## [0.8.0] - 2026-12-12

### Adicionado

- Correção de recebimentos lançados por engano em Gerenciar assinatura, com prévia, motivo e confirmação.
- O estorno corrige o caixa, reabre o débito e restaura o vencimento e a situação de acesso anteriores com registro no histórico.

## [0.7.1] - 2026-12-12

### Corrigido

- O envio Web Push à Apple omite o cabeçalho opcional `Topic` e conserva a identificação da notificação no aparelho.

### Adicionado

- As preferências mostram a versão e o escopo do Service Worker, o registro do aparelho, a sincronização e o resultado dos disparos.
- É possível ressincronizar a inscrição do aparelho e consultar a resposta do serviço após um teste real.

## [0.7.0] - 2026-12-12

### Adicionado

- Central de Cobranças no Financeiro com programação, regras por horário de Brasília e acompanhamento das mensagens de utilidade da Meta.
- Autorização de WhatsApp por cliente, registro de revogação, resposta SAIR e envio manual pela Cloud API.
- Fila persistente com conferência do saldo antes do envio, prevenção de duplicidade e confirmação de entrega por webhook assinado.

### Alterado

- Os disparos automáticos usam a Meta Cloud API e exigem conexão validada, modelos aprovados e autorização registrada. Os históricos anteriores continuam disponíveis no cadastro.

## [0.6.2] - 2026-12-12

### Corrigido

- O pedido de autorização Web Push começa no toque de ativação, com ação para recriar inscrições expiradas.
- As notificações usam o formato declarativo nas versões compatíveis do iOS e mantêm a exibição pelo Service Worker nos demais navegadores.

### Adicionado

- Envio de teste para outro aparelho da mesma conta, inclusive para conferir a tela bloqueada.

## [0.6.1] - 2026-12-12

### Corrigido

- O leitor de PDF e seu worker usam arquivos JavaScript com o tipo de conteúdo aceito pelos navegadores na Hostinger.

## [0.6.0] - 2026-12-12

### Adicionado

- Digitalização no Financeiro com reconhecimento de imagens e PDFs no aparelho, importação de XML de NF-e e conferência antes de confirmar.
- Associação de comprovantes privados a lançamentos, com verificação de duplicidade, substituição e histórico de auditoria.
- Avisos individuais de contas a pagar, contas a receber, licenças e pagamentos confirmados, com entrega Web Push aos aparelhos autorizados.
- Diagnóstico de inscrições e envio de teste pelo serviço Web Push.

### Alterado

- O resumo financeiro diário complementa os avisos individuais. A central oferece filtros visuais e mantém a leitura por usuário.
- Atualizadas dependências do framework e das ferramentas de interface com correções de segurança.

## [0.5.0] - 2026-12-10

### Alterado

- O sino abre um histórico compacto com resumo, data e ação para marcar cada aviso como lido. Os filtros ficam no menu de opções.
- Horário, tipos de alerta e controles do aparelho ficam em Perfil → Preferências → Notificações.
- O contador inclui os avisos de cobrança e de licenças. A leitura dos avisos de licença é registrada por usuário.

## [0.4.0] - 2026-12-10

### Adicionado

- Cobrança anual de aplicativos por dispositivo com valor editável, isenção, recebimento, vencimento e renovação manual.
- Integração das licenças com contas a receber, contas bancárias, baixas, estornos e auditoria do Financeiro.
- Indicadores de recuperação do investimento com vínculo de lançamentos existentes e dedução de custos associados.
- Alertas internos de licenças vencidas e a vencer na Central de Notificações.

## [0.3.0] - 2026-12-09

### Adicionado

- Gestão de contas a pagar e receber com baixas parciais, juros, multas, descontos, estornos, comprovantes e histórico auditado.
- Contas bancárias, caixas, transferências, conciliação manual, fornecedores, categorias e centros de custo por empresa.
- Visão executiva com acesso aos lançamentos, fluxo de caixa, DRE Gerencial por caixa ou competência e relatórios em CSV.
- Central de Inteligência de Negócios com gráficos sobre o livro financeiro, a carteira, os vencimentos e as projeções.

### Alterado

- Mensalidades e recebimentos de assinaturas passam a compor o contas a receber com as proteções de cobertura e prevenção de duplicidade existentes.

## [0.2.1] - 2026-12-09

### Corrigido

- Favicon, Apple Touch Icon e ícones do PWA com o fundo preto institucional e a silhueta original do Core.
- Referências dos ícones e cores de abertura do app alinhadas à identidade Enterprise.

## [0.2.0] - 2026-12-09

### Adicionado

- AR Enterprise Design System, com IBM Plex Sans local e temas claro e escuro.
- Seção Sobre o sistema com versão, publicação, identificador do build e histórico.
- Comparação entre períodos financeiros com lançamentos realizados.
- Busca, ordenação e paginação nas listagens operacionais.

### Alterado

- Identidade visual das telas públicas, da navegação, dos indicadores, dos formulários e da Central Inteligente de Cobranças.
- Organização do dashboard, das tabelas financeiras e da navegação em telas menores.

A produção anterior usava a versão de pacote `0.1.0` e o commit `346e566`, sem uma tag ou Release formal.
