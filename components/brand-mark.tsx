import { cn } from '@/lib/utils';

export function BrandMark({ className }: { className?: string }) {
  return <span aria-hidden="true" data-brand="core" className={cn('core-mark', className)} />;
}
