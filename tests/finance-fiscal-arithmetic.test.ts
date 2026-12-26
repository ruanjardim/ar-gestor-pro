import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDocumentFields, type RecognizedDocumentFields } from '../lib/finance-document-fields.ts';
import { fiscalArithmetic } from '../lib/finance-fiscal-arithmetic.ts';
import { estimateDocumentSkew } from '../lib/finance-document-skew.ts';

function reading(): RecognizedDocumentFields {
  return { ...emptyDocumentFields, kind:'invoice', total:'1318,13', installments:[{number:'1',dueDate:'2026-10-07',total:'1318,13'}],
    fiscal:{identity:{},issuer:{},recipient:{},items:[{quantity:'1',unitPrice:'1288,14',total:'1288,14'}],
      totals:{products:'1288,14',freight:'29,99',insurance:'0,00',other:'0,00',icmsSt:'0,00',ipi:'0,00',discount:'0,00'}} };
}
void test('confere uma nota com frete sem somar ICMS comum ao total',()=>{const f=reading();f.fiscal!.totals.icms='158,18';assert.equal(fiscalArithmetic(f).length,0);});
void test('detecta divergências de quantidade, preço e soma dos produtos',()=>{const f=reading();f.fiscal!.items[0].total='1288,41';assert.equal(fiscalArithmetic(f).length,2);});
void test('detecta divergência das parcelas',()=>{const f=reading();f.installments[0].total='1300,00';assert.ok(fiscalArithmetic(f).some(x=>x.message.startsWith('A soma das parcelas')));});
void test('tolera arredondamento de um centavo',()=>{const f=reading();f.total='1318,14';assert.equal(fiscalArithmetic(f).length,0);});
void test('detecta divergência do total fiscal sem tratar dados ausentes como zero',()=>{const f=reading();f.total='1400,00';f.installments=[];assert.equal(fiscalArithmetic(f).length,1);delete f.fiscal!.totals.other;assert.equal(fiscalArithmetic(f).length,0);});
void test('usa precisão decimal para itens fracionários',()=>{const f=reading();f.fiscal!.items[0]={quantity:'0,125',unitPrice:'10,123456',total:'1,27'};f.fiscal!.totals.products='1,27';delete f.fiscal!.totals.other;assert.equal(fiscalArithmetic(f).length,0);});
function sample(angle:number){const w=400,h=240,data=new Uint8ClampedArray(w*h*4).fill(255);const slope=Math.tan(angle*Math.PI/180);for(let y=35;y<205;y+=22)for(let x=45;x<375;x++){const yy=Math.round(y+slope*(x-w/2));for(let k=0;k<2;k++){const p=((yy+k)*w+x)*4;data[p]=data[p+1]=data[p+2]=20;}}return estimateDocumentSkew(data,w,h);}
void test('detecta inclinação positiva e negativa sem girar foto alinhada',()=>{assert.ok(Math.abs(sample(1.5)-1.5)<=.25);assert.ok(Math.abs(sample(-1.5)+1.5)<=.25);assert.equal(sample(0),0);});
