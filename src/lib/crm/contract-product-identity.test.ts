import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CrmQuoteLineItem } from './types';
import { loadPublicQuoteByToken, projectLine } from './public-quote';
import { ContractProductIllustration } from '@/components/quote/ContractProductIllustration';
import { assertContractArtworkReady } from './contract-artwork-readiness';

const line = {
 id: 'line', room: 'Window A', notes: 'Roller Shades', quantity: 1,
 width_in: 55, height_in: 116, sort_order: 0, selected_design_id: 'design', discount_percent: 0,
 designs: [{id:'design',product_id:'custom',program_id:'custom',label:'A',sort_order:0,
 price_status:'ok',unit_price:578.25,price_breakdown:{base:539.25,total:578.25,unitPrice:578.25,quantity:1},
 details:{quote_v2_customer_configuration:{manufacturerId:'Norman',selections:{
 fabric:'Brook Light Filtering Pewter F1120',fabric_color_name:'Pewter',fabric_collection:'Brook',
 valance:'Open Roll',lift_system:'Continuous Cord Loop',control_side:'Right',mount_type:'Inside Mount',
 }}}}],
} as unknown as CrmQuoteLineItem;

function client(signed: boolean, product = 'Roller Shades', priceProduct = 'custom') {
 const item = {...line,notes:product,designs:line.designs!.map(d=>({...d,product_id:priceProduct}))};
 const quote={id:'quote',quote_number:'TEST',customer_name:'Synthetic',job_id:null,quote_group_id:null,
 signed_at:signed?'2026-12-01T00:00:00Z':null,meta:{native_delivery_id:'frozen',
 native_frozen_line_totals:{line:{quantity:1,total:524.32}},adjustments:{}}};
 return {from(table:string){
  const data = table==='crm_quotes'?quote:table==='crm_quote_line_items'?[item]:[];
  const query={select:()=>query,eq:()=>query,in:()=>query,order:()=>query,
   maybeSingle:async()=>({data,error:null}),
   then:(resolve:(value:unknown)=>unknown)=>Promise.resolve({data,error:null}).then(resolve)};
  return query;
 }} as unknown as SupabaseClient;
}

describe('saved product identity through customer contract projection',()=>{
 it.each([false,true])('restores a custom priced contract through its public loader; signed=%s',async signed=>{
  const before=JSON.stringify(line);
  const quote=await loadPublicQuoteByToken(client(signed),'synthetic');
  expect(quote?.signed).toBe(signed);
  expect(quote?.total).toBe(524.32);
  const item=quote!.lines[0];
  expect(item.productName).toBe('Roller Shades');
  expect(item.designOptions[0].productName).toBe('Roller Shades');
  expect(item.options.join(' ')).toContain('Pewter');
  expect(item.options.join(' ')).toContain('Continuous Cord Loop');
  expect(()=>assertContractArtworkReady(quote!.lines)).not.toThrow();
  for(const size of ['compact','anatomy'] as const){
   const html=renderToStaticMarkup(createElement(ContractProductIllustration,{productType:item.productName,options:item.options,size}));
   expect(html).toContain('data-official-sketch-family="roller"');
   expect(html).toMatch(/<img |<svg /);
   expect(html).not.toContain('data-official-sketch-required');
  }
  expect(JSON.stringify(line)).toBe(before);
 });
 it.each(['Roller Shades','Cellular Shades','Roman Shades','Shutters','Faux Wood Blinds','Sundance Sheerview'])(
  'preserves %s independently of pricing',async product=>{
   const quote=await loadPublicQuoteByToken(client(false,product),'synthetic');
   expect(quote!.lines[0].productName).toBe(product);
   expect(()=>assertContractArtworkReady(quote!.lines)).not.toThrow();
  });
 it('keeps catalog priced contracts on the same product identity path',async()=>{
  expect((await loadPublicQuoteByToken(client(false,'Roller Shades','roller'),'synthetic'))!.lines[0].productName).toBe('Roller Shades');
 });
 it('does not infer product identity from ordinary CRM notes',()=>{
  expect(projectLine(line,false).productName).toBe('Window treatment');
  expect(projectLine({...line,notes:'Customer mentions roller shades'},false).productName).toBe('Window treatment');
 });
 it('retains the imported contract identity path',()=>{
  expect(projectLine(line,true).productName).toBe('Roller Shades');
 });
 it('rejects unknown products while allowing existing labeled reference recoveries',()=>{
  expect(()=>assertContractArtworkReady([{room:'Window B',productName:'Window treatment'}])).toThrow(/Window B/);
  expect(()=>assertContractArtworkReady([{productName:'Window treatment',options:['Material: Sundance Sheerview']}])).not.toThrow();
 });
});
