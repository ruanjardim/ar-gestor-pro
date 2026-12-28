'use client';

import { type ReactNode, type SyntheticEvent, useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { dashboardPagePath, parseDashboardPage } from '@/lib/dashboard-navigation';
import { notificationPath, parseNotificationPath } from '@/lib/system-notifications';
import Link from 'next/link';
import {
  Check,
  Eye,
  EyeOff,
  LoaderCircle,
  LockKeyhole,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { BrandLockup, BrandMark } from '@/components/brand-mark';
import { VersionLabel } from '@/components/release-info';
import GestorApp, { clientRegistrationPath, type CurrentUser } from './gestor-app';

type AuthMode = 'login' | 'app';

function safeAppPath(path: string | null) {
  if (!path) return null;
  if (path === clientRegistrationPath) return path;
  const page = parseDashboardPage(path);
  if (page) return dashboardPagePath(page);
  const target = parseNotificationPath(path);
  return target ? notificationPath(target) : null;
}

function pathAfterLogin() {
  return safeAppPath(new URLSearchParams(window.location.search).get('next')) ?? '/dashboard';
}

export default function AuthGate({ mode, children }: { mode: AuthMode; children?: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/auth', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => await response.json() as { user?: CurrentUser | null })
      .then((result) => {
        const authenticatedUser = result.user ?? null;
        setUser(authenticatedUser);
        if (mode === 'login' && authenticatedUser) router.replace(pathAfterLogin());
        if (mode === 'app' && !authenticatedUser) {
          const requestedPath = window.location.pathname + window.location.search;
          const next = window.location.pathname === clientRegistrationPath ? clientRegistrationPath : safeAppPath(requestedPath);
          router.replace(next ? `/login?next=${encodeURIComponent(next)}` : '/login');
        }
      })
      .catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === 'AbortError') return;
        setError('Não foi possível verificar seu acesso. Tente novamente.');
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [mode, router]);

  const login = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'login', email: form.get('email'), password: form.get('password') }),
      });
      const result = await response.json() as { user?: CurrentUser; error?: string };
      if (!response.ok || !result.user) throw new Error(result.error ?? 'Não foi possível entrar.');
      setUser(result.user);
      router.replace(pathAfterLogin());
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Não foi possível entrar.');
    } finally {
      setSubmitting(false);
    }
  };

  const logout = useCallback(async () => {
    await fetch('/api/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'logout' }),
    });
    setUser(null);
    router.replace('/login');
    router.refresh();
  }, [router]);

  if ((mode === 'app' && (loading || (!user && !error))) || (mode === 'login' && user)) {
    return <main className="auth-loading"><BrandMark /><LoaderCircle className="spin" aria-hidden="true" /><output>Preparando seu ambiente…</output></main>;
  }

  if (mode === 'app' && user) return <><GestorApp currentUser={user} onLogout={logout} />{children}</>;

  if (mode === 'app') {
    return <main className="auth-loading"><LockKeyhole /><h1>Acesso não confirmado</h1><p>{error}</p><Link className="auth-back-link" href="/login">Voltar para o login</Link></main>;
  }

  return (
    <main className="auth-page">
      <section className="auth-story" aria-label="Apresentação do AR Gestor Pro">
        <Link className="auth-brand" href="/"><BrandLockup subtitle="Enterprise Edition" /></Link>
        <div className="auth-story-copy">
          <p className="auth-story-title">Ambiente da sua empresa</p>
          <p>Clientes, cobranças e financeiro em um só lugar.</p>
          <ul>
            <li><ShieldCheck aria-hidden="true" /> Acesso individual por perfil</li>
            <li><Check aria-hidden="true" /> Dados separados por organização</li>
          </ul>
        </div>
        <small className="auth-studio">Desenvolvido por AR Dev Studio</small>
      </section>

      <section className="auth-form-side">
        <div className="auth-theme"><ThemeToggle /></div>
        <div className="auth-form-card">
          <Link className="auth-brand auth-brand-mobile" href="/"><BrandLockup subtitle="Enterprise Edition" /></Link>
          <h1>Entrar no AR Gestor Pro</h1>
          <p>Use a conta fornecida pela sua empresa.</p>
          <form className="auth-form" onSubmit={login}>
            <label htmlFor="login-email"><span>E-mail</span><Input id="login-email" name="email" type="email" inputMode="email" autoComplete="username" required placeholder="voce@empresa.com" /></label>
            <div className="auth-field">
              <label htmlFor="login-password">Senha</label>
              <span className="auth-password"><Input id="login-password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" required placeholder="Digite sua senha" /><button type="button" aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'} title={showPassword ? 'Ocultar senha' : 'Mostrar senha'} onClick={() => setShowPassword(value => !value)}>{showPassword ? <EyeOff /> : <Eye />}</button></span>
            </div>
            {error && <p className="login-error" role="alert">{error}</p>}
            <Button className="auth-submit" type="submit" disabled={submitting}>{submitting && <LoaderCircle className="spin" aria-hidden="true" />}{submitting ? 'Entrando…' : 'Entrar'}</Button>
          </form>
          <footer className="auth-form-footer"><Link className="auth-home-link" href="/">Voltar ao site</Link><VersionLabel /></footer>
        </div>
      </section>
    </main>
  );
}
