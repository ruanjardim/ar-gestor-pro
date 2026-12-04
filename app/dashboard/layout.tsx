import type { ReactNode } from 'react';
import AuthGate from '../auth-gate';

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return <AuthGate mode="app">{children}</AuthGate>;
}
