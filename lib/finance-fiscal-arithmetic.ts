import type { RecognizedDocumentFields } from './finance-document-fields.ts';

export type FiscalArithmeticIssue = { message: string; paths: string[] };

function cents(value?: string): bigint | null {
  if (!value) return null;
  const raw = value.trim().replace(/^R\$\s*/,'');
  const normalized = /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(raw) ? raw.replace(/\./g,'').replace(',','.') : raw.replace(',','.');
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [whole,fraction=''] = normalized.split('.');
  return BigInt(whole)*BigInt(100)+BigInt(fraction.padEnd(2,'0'));
}

function exactDecimal(value?: string) {
  if (!value || !/^\d{1,12}(?:[,.]\d{1,10})?$/.test(value.trim())) return null;
  const [whole,fraction=''] = value.trim().replace(',','.').split('.');
  return {digits:BigInt(whole+fraction),scale:BigInt(10)**BigInt(fraction.length)};
}

export function fiscalArithmetic(fields: RecognizedDocumentFields): FiscalArithmeticIssue[] {
  const fiscal=fields.fiscal;
  if (!fiscal) return [];
  const issues: FiscalArithmeticIssue[]=[];
  const warn=(message:string,paths:string[])=>issues.push({message,paths});
  const sum=(values:(bigint|null)[])=>values.every(value=>value!==null)?values.reduce<bigint>((a,b)=>a+(b??BigInt(0)),BigInt(0)):null;
  const differs=(a:bigint|null,b:bigint|null)=>a!==null&&b!==null&&(a-b>BigInt(1)||b-a>BigInt(1));
  fiscal.items.forEach((item,index)=>{
    const q=exactDecimal(item.quantity), u=exactDecimal(item.unitPrice), total=cents(item.total);
    if(q&&u&&total!==null){
      const divisor=q.scale*u.scale;
      const expected=(q.digits*u.digits*BigInt(100)+divisor/BigInt(2))/divisor;
      if(differs(expected,total)) warn('Quantidade × valor unitário diverge do total bruto do item '+(index+1)+'.',['items.'+index+'.quantity','items.'+index+'.unitPrice','items.'+index+'.total']);
    }
  });
  const products=cents(fiscal.totals.products), total=cents(fields.total);
  if(fields.kind==='invoice'&&fiscal.items.length){
    const lineSum=sum(fiscal.items.map(item=>cents(item.total)));
    if(differs(lineSum,products))warn('A soma dos itens diverge do total de produtos. Confira se há itens faltando ou excluídos do total fiscal.',['totals.products',...fiscal.items.map((_,index)=>'items.'+index+'.total')]);
  }
  if(fields.installments.length){
    const installmentSum=sum(fields.installments.map(part=>cents(part.total)));
    if(differs(installmentSum,total))warn('A soma das parcelas diverge do valor total do documento. Confira condições de pagamento e valores.',['total']);
  }
  if(fields.kind==='invoice'){
    const totals=fiscal.totals;
    const additions=[totals.freight,totals.insurance,totals.other,totals.icmsSt,totals.ipi].map(cents);
    const discount=cents(totals.discount);
    const extra=sum(additions);
    if(products!==null&&extra!==null&&discount!==null&&total!==null&&differs(products+extra-discount,total)){
      warn('O total não coincide com os componentes fiscais reconhecidos. Confira também tributos e ajustes não representados no documento digitalizado.',['total','totals.products','totals.freight','totals.insurance','totals.other','totals.icmsSt','totals.ipi','totals.discount']);
    }
  }
  return issues;
}
