import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { ThemeProvider } from '@/components/theme/theme-provider';
import './globals.css';
import './modern.css';

const plex = localFont({
  src: './fonts/ibm-plex-sans-roman.woff2',
  weight: '100 700',
  style: 'normal',
  display: 'swap',
  variable: '--ibm-plex-sans',
});

export const viewport: Viewport = { viewportFit: 'cover', themeColor: '#161616' };

export const metadata: Metadata = {
  title: {
    default: 'AR Gestor Pro | Gestão empresarial simples e profissional',
    template: '%s | AR Gestor Pro',
  },
  description: 'Clientes, vencimentos, cobranças e financeiro em uma plataforma empresarial segura e organizada.',
  applicationName: 'AR Gestor Pro',
  icons: {
    icon: { url: '/favicon.png?v=3', type: 'image/png', sizes: '32x32' },
    apple: { url: '/apple-touch-icon.png?v=3', type: 'image/png', sizes: '180x180' },
  },
  appleWebApp: { capable: true, title: 'AR Gestor Pro' },
  other: { 'apple-mobile-web-app-capable': 'yes' },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR" className={plex.variable} suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('ar-gestor-theme');if(t!=='light'&&t!=='dark'){t=matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'}var r=document.documentElement;r.classList.toggle('dark',t==='dark');r.classList.toggle('theme-dark',t==='dark');r.classList.toggle('theme-light',t==='light');r.style.colorScheme=t}catch(e){document.documentElement.classList.add('dark','theme-dark')}})()`,
          }}
        />
      </head>
      <body className="antialiased"><ThemeProvider>{children}</ThemeProvider></body>
    </html>
  );
}
