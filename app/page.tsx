import Link from 'next/link';
import { ArrowRight, BarChart3, Bell, CalendarCheck2, Building2, MessageCircleMore, ShieldCheck, UsersRound, WalletCards } from 'lucide-react';
import { BrandLockup } from '@/components/brand-mark';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import styles from './landing.module.css';

const modules = [
  { title: 'Clientes', detail: 'Cadastros, contatos, dispositivos e assinaturas', Icon: UsersRound },
  { title: 'Cobranças', detail: 'Vencimentos, renovações e histórico', Icon: CalendarCheck2 },
  { title: 'Financeiro', detail: 'Receitas, despesas e fluxo de caixa', Icon: WalletCards },
  { title: 'Análises', detail: 'Indicadores e relatórios da operação', Icon: BarChart3 },
];

const capabilities = [
  { title: 'Carteira de clientes', detail: 'Concentre cadastros, etapas da assinatura e períodos de acesso em uma única operação.', Icon: UsersRound },
  { title: 'Central de cobranças', detail: 'Acompanhe pendências e receba alertas de vencimento no dispositivo autorizado.', Icon: Bell },
  { title: 'Mensagens de cobrança', detail: 'Prepare, revise e envie cobranças manualmente pelo WhatsApp.', Icon: MessageCircleMore },
  { title: 'Gestão financeira', detail: 'Consulte lançamentos realizados e planejados, contas a pagar e contas a receber.', Icon: WalletCards },
  { title: 'Equipe e empresas', detail: 'Organize o acesso individual por perfil e mantenha os dados separados por empresa.', Icon: Building2 },
  { title: 'Relatórios e gráficos', detail: 'Acompanhe a situação da carteira e use os relatórios existentes para consultar ou exportar informações.', Icon: BarChart3 },
];

export default function Home() {
  return (
    <div className={styles.page}>
      <a className="skip-link" href="#conteudo">Ir para o conteúdo</a>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link className={styles.brand} href="/" aria-label="AR Gestor Pro, página inicial"><BrandLockup /></Link>
          <nav className={styles.nav} aria-label="Navegação institucional">
            <a href="#plataforma">Plataforma</a>
            <a href="#recursos">Recursos</a>
            <a href="#sobre">Sobre</a>
          </nav>
          <div className={styles.headerActions}>
            <ThemeToggle />
            <Link className={styles.primaryButton} href="/login">Entrar <ArrowRight aria-hidden="true" /></Link>
          </div>
        </div>
      </header>
      <main id="conteudo">
        <section className={styles.hero} id="plataforma" aria-labelledby="home-title">
          <div className={styles.heroCopy}>
            <p className={styles.productName}>AR Gestor Pro Enterprise</p>
            <h1 id="home-title">Gestão de clientes, cobranças e financeiro.</h1>
            <p className={styles.lead}>Acompanhe vencimentos, assinaturas e o fluxo de caixa da sua empresa no mesmo ambiente de trabalho.</p>
            <div className={styles.heroActions}>
              <Link className={styles.primaryButton} href="/login">Acessar plataforma <ArrowRight aria-hidden="true" /></Link>
              <a className={styles.secondaryButton} href="#recursos">Conhecer recursos</a>
            </div>
            <p className={styles.accessNote}><ShieldCheck aria-hidden="true" /> Acesso individual por perfil e por empresa</p>
          </div>
          <section className={styles.modules} aria-labelledby="module-title">
            <h2 id="module-title">Módulos da plataforma</h2>
            <ul>
              {modules.map(({ title, detail, Icon }) => <li key={title}>
                <span className={styles.moduleIcon}><Icon aria-hidden="true" /></span>
                <span><strong>{title}</strong><small>{detail}</small></span>
              </li>)}
            </ul>
          </section>
        </section>
        <section className={styles.resources} id="recursos" aria-labelledby="resources-title">
          <h2 id="resources-title">Recursos do AR Gestor Pro</h2>
          <div className={styles.featureGrid}>
            {capabilities.map(({ title, detail, Icon }) => <article key={title}>
              <Icon aria-hidden="true" /><h3>{title}</h3><p>{detail}</p>
            </article>)}
          </div>
        </section>
        <section className={styles.about} id="sobre" aria-labelledby="studio-title">
          <div><h2 id="studio-title">AR Dev Studio</h2><p>O AR Gestor Pro é uma plataforma de gestão empresarial desenvolvida pela AR Dev Studio.</p></div>
          <Link className={styles.secondaryButton} href="/login">Área do cliente <ArrowRight aria-hidden="true" /></Link>
        </section>
      </main>
      <footer className={styles.footer}><strong>AR Gestor Pro</strong><span>© AR Dev Studio. Todos os direitos reservados.</span></footer>
    </div>
  );
}
