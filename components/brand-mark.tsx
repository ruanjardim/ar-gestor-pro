import { cn } from '@/lib/utils';

export function BrandMark({ className }: { className?: string }) {
  return <span aria-hidden="true" data-brand="core" className={cn('core-mark', className)} />;
}

export function BrandLockup({ subtitle }: { subtitle?: string }) {
  return (
    <span className="brand-lockup">
      <BrandMark />
      <span className="brand-lockup-copy">
        <strong>AR GESTOR PRO</strong>
        {subtitle && <small>{subtitle}</small>}
      </span>
    </span>
  );
}
