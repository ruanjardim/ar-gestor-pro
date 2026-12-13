import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PixPaymentCode } from '@/components/finance/pix-payment-code';
import { publicEfiCharge } from '@/lib/efi-pix-view';
import { efiChargeLabels } from '@/lib/efi-pix-rules';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Pagamento Pix | AR Gestor Pro',
  robots: { index: false, follow: false, nocache: true },
  referrer: 'no-referrer',
};

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const validity = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

export default async function PixPaymentPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const charge = await publicEfiCharge(code);
  if (!charge) notFound();
  return <main className="efi-pay-page">
    <section className="efi-pay-card" aria-labelledby="pix-page-title">
      <p>AR Gestor Pro · Efí Bank</p>
      <h1 id="pix-page-title">Pagamento Pix</h1>
      {charge.environment === 'sandbox' && <p className="efi-sandbox">Homologação · cobrança de teste</p>}
      <strong className="efi-pay-value">{brl.format(charge.cents / 100)}</strong>
      <dl className="efi-facts">
        <div><dt>Vencimento da mensalidade</dt><dd>{charge.dueDate.split('-').reverse().join('/')}</dd></div>
        <div><dt>Situação</dt><dd>{efiChargeLabels[charge.status]}</dd></div>
        {charge.code && <div><dt>QR Code válido até</dt><dd>{validity.format(new Date(charge.expiry))}</dd></div>}
      </dl>
      {charge.code && charge.image && <PixPaymentCode code={charge.code} image={charge.image}/>}
    </section>
  </main>;
}
