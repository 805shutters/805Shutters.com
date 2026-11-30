import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SPECIALTY_SHUTTER_SKETCHES, FRENCH_DOOR_SKETCH_TYPES, pureSunburst, frenchDoorSketch, specialtyShutterSketch } from './specialty-shutter-illustrations';
import { ContractProductIllustration } from '@/components/quote/ContractProductIllustration';
import { customerQuoteOptions } from '@/lib/crm/customer-quote-branding';
import { customerConfigurationFromSelection, v2CustomerConfigurationOptions } from '@/lib/crm/sales-quote-v2-customer-configuration';
import { NORMAN_SHUTTER_PANEL_RECORD } from './norman-shutter-panels';
import { emptyNormanSpecialtyRecord } from './norman-shutter-specialty';
import { contractIllustration } from './contract-illustrations';
import type { SelectionContext } from '@/lib/quote-v2/core';

const markup=(options:string[])=>renderToStaticMarkup(createElement(ContractProductIllustration,{productType:'Shutters',options}));
const optionsFor=(code:string,label:string)=>[...(frenchDoorSketch(code)?['Shutter type: French Door',`French-door cutout type: ${label}`,'Handle side: Left','Top shape: Rectangular','Panel configuration: L']:[`Specialty shape: ${label}`,'Panel configuration: LR']),'Tilt: Standard Tilt'];
describe('805 specialty shutter contract sketches',()=>{
 it.each(['L','R','LL','RR','LR','LLRR','LRTLR'])('uses selected rectangular panels and preserves saved %s hardware in arched sketches',layout=>{
  const options=customerQuoteOptions(v2CustomerConfigurationOptions({manufacturerId:'onyx',selections:{panel_config:layout,tilt_type:'standard',split_tilt:'No',divider_rail:'No'}}));
  const positions=[...new Set([...layout.replace(/T/g,'')].map((token,index)=>index+(token==='R'?1:0)))];
  for(const shape of [[],['Specialty shape: Louvered Arch']]){
   const html=renderToStaticMarkup(createElement(ContractProductIllustration,{productType:'Shutters',size:'anatomy',options:[...options,...shape]}));
   if (!shape.length) {
    expect(html).toContain('/c-v1/shutter-center-plain.webp');
    expect(html).toContain(`data-shutter-layout="${layout}"`);
    expect(html).not.toContain('data-panel-fold-hinge=');
    continue;
   }
   expect(html).toContain(`data-specialty-layout="${layout}"`);
   expect(html).toContain(`Panel fold: ${layout}`);
   expect((html.match(/data-panel-fold-hinge=/g)||[])).toHaveLength(positions.length*2);
   for(const position of positions)expect(html).toContain(`data-panel-fold-hinge="${position}"`);
   expect(html.includes('data-specialty-post="true"')).toBe(layout.includes('T'));
  }
 });
 it('preserves the saved rectangular hinge direction',()=>{
  const render=(layout:string)=>renderToStaticMarkup(createElement(ContractProductIllustration,{productType:'Shutters',size:'anatomy',options:[`Panel configuration: ${layout}`,'Tilt: standard','Split tilt: No','Divider rail: No']}));
  for (const layout of ['LL','RR']) {
   expect(render(layout)).toContain(`data-shutter-layout="${layout}"`);
   expect(render(layout)).not.toContain('data-panel-fold-hinge=');
  }
  expect(render('')).not.toContain('data-panel-fold-hinge=');
 });

 it('draws imported Onyx Arch B from its saved shutter type in staff and public contracts',()=>{
  const options=['Material: Painted Basswood · Bassia','Color: 100_Pure White','Tilt Type: C - Front Center Tiltrod','Louver Size: 3 1/2"','Panel Config: LR','Frame Type: Z Crest FS','Frame Sides: 4','Shutter Type: Arch Shutters','Divider Rail Count: 0'];
  const publicOptions=customerQuoteOptions(v2CustomerConfigurationOptions({manufacturerId:'onyx',selections:{shutter_type:'Arch Shutters',panel_config:'LR',tilt_type:'C - Front Center Tiltrod',divider_rail_count:0,louver_size:'3 1/2"'}}));
  for(const savedOptions of [options,publicOptions]){
   expect(specialtyShutterSketch('Shutters',savedOptions)).toMatchObject({code:'YS05',layout:'LR',tilt:'center',divider:false});
   const html=markup(savedOptions);
   expect(html).toContain('data-specialty-sketch="YS05"');
   expect(html).toContain('data-specialty-layout="LR"');
   expect((html.match(/data-front-tilt-rod=/g)||[])).toHaveLength(2);
   expect(html).not.toContain('data-shutter-assembly="shared-frame"');
   expect(contractIllustration('Shutters',savedOptions)).toBeNull();
  }
 });
 it('draws the imported Sunburst as a half-round fan in both contract layouts',()=>{
  const options=['Shape: Sunburst','Shutter Type: Sunburst','Tilt Type: H2 - Hidden Tiltrod Notch On Louver','Tilt: Hidden2','Split Tilt: Yes','Frame Type: Z Crown FS'];
  const publicOptions=customerQuoteOptions(v2CustomerConfigurationOptions({
   manufacturerId:'onyx',selections:{shutter_type:'Sunburst',tilt_type:'H2 - Hidden Tiltrod Notch On Louver',split_tilt:'Yes'},
  }));
  for(const savedOptions of [options,publicOptions,['Shape: Sunburst']]){
   expect(specialtyShutterSketch('Shutters',savedOptions)).toMatchObject({code:'YS01',referenceNote:'Half-round fan louver reference'});
   for(const size of ['compact','anatomy'] as const){
    const html=renderToStaticMarkup(createElement(ContractProductIllustration,{productType:'Shutters',size,options:savedOptions}));
    expect(html).toContain('data-specialty-sketch="YS01"');
    expect(html).toContain('data-radial-sunburst="true"');
    expect(html).toContain('Half-round fan louver reference');
    expect(html).not.toContain('data-front-tilt-rod');
    expect(html).not.toContain('data-family-reference');
   }
  }
  const conflict=[...options,'Specialty Shape: Eyebrow Sunburst','Panel Config: LR','Divider Rail: No'];
  const html=renderToStaticMarkup(createElement(ContractProductIllustration,{productType:'Shutters',size:'anatomy',options:conflict}));
  expect(html).toContain('data-family-reference="true"');
  expect(html).not.toContain('data-specialty-sketch=');
 });
 it('labels the official category reference without selecting an ambiguous arch',()=>{
  for(const shape of [['Shutter Type: Arch'],['Shutter Type: Arch Shutters','Specialty Shape: YS13']]){
   const options=[...shape,'Panel Config: LR','Tilt Type: Standard Tilt'];
   expect(specialtyShutterSketch('Shutters',options)).toBeNull();
   const html=markup(options);
   expect(html).toContain('data-family-reference="true"');
   expect(html).toContain('Official 805 category sketch');
   expect(html).not.toContain('data-shutter-assembly=');
   expect(html).not.toContain('data-specialty-sketch=');
  }
 });
 it('covers 46 exact window shapes and six door profiles',()=>{expect(SPECIALTY_SHUTTER_SKETCHES).toHaveLength(52);expect(new Set(SPECIALTY_SHUTTER_SKETCHES.map(([code])=>code)).size).toBe(52);});
 it.each(SPECIALTY_SHUTTER_SKETCHES)('draws %s %s through the actual contract component',(code,label)=>{
  const html=markup(optionsFor(code,label));
  expect(html).toContain(`data-specialty-sketch="${code}"`);expect(html).not.toMatch(/undefined|NaN/);expect(html).not.toContain('/images/specialty-shutters/');
  if(pureSunburst(code)){expect(html).toContain('data-radial-sunburst="true"');expect(html).not.toContain('data-front-tilt-rod');}
 });
 it.each(['Standard Tilt','InvisibleTilt','Offset Tilt'])('renders every split/divider combination for %s',tilt=>{
  for(const split of [false,true])for(const divider of [false,true]){
   const html=markup(['Specialty shape: Louvered Arch','Panel configuration: LR',`Tilt: ${tilt}`,`Split tilt: ${split?'Yes':'No'}`,`Divider rail: ${divider?'Yes':'No'}`]);
   expect(html.includes('data-front-tilt-rod')).toBe(tilt!=='InvisibleTilt');
   expect(html.includes('data-divider-rail')).toBe(divider);expect(html.includes('data-louver-section="lower-more-closed"')).toBe(split);
   if(tilt!=='InvisibleTilt')expect((html.match(/data-front-tilt-rod=/g)||[]).length).toBe(split||divider?4:2);
  }
 });
 it('preserves horizontal louvers in the separate standard-unit arch crown',()=>{
  const html=markup(['Specialty shape: Standard Unit with Horizontal Arch Center','Panel configuration: LRTLR','Tilt: Standard Tilt']);
  expect(html).toContain('data-horizontal-arch-crown="true"');expect(html).not.toContain('data-radial-sunburst');
 });
 it.each(FRENCH_DOOR_SKETCH_TYPES)('preserves %s cutout side independently from hinge direction',(code,label)=>{
  for(const side of ['Left','Right']){const html=markup(['Shutter type: French Door',`French-door cutout type: ${label}`,'Panel configuration: L','Top shape: Rectangular',`Handle side: ${side}`,'Tilt: Hidden tilt']);expect(html).toContain(`data-cutout-side="${side.toLowerCase()}"`);expect(html).toContain(`data-french-door-cutout="${code}"`);expect(html.includes('data-door-batten')).toBe(['YS38','YS39'].includes(code));}
 });
 it('does not invent missing tilt, layout or French-door handle side',()=>{
  const shape=markup(['Specialty shape: Half Round with Horizontal Louvers']);expect(shape).toContain('Tilt not recorded');expect(shape).not.toContain('data-front-tilt-rod');
  const door=markup(['Shutter type: French Door','French-door cutout type: Type A']);expect(door).toContain('Cutout side not recorded');expect(door).toContain('data-french-door-cutout="YS33"');expect(door).toContain('data-cutout-reference="true"');expect(door).not.toContain('data-cutout-side=');
  expect(specialtyShutterSketch('Shutters',['Shutter type: French Door','French-door cutout type: Type A'])?.cutoutSide).toBeNull();
 });
 it.each([
  ['French-door cutout: No','French-door cutout type: Type A'],['French-door cutout: false','French-door cutout type: Type B'],
  ['Specialty shape: Arch'],['Specialty shape: Raked'],['Specialty shape: YS05','Specialty shape: YS21'],
  ['Specialty shape: YS05','Tilt: Standard Tilt','Tilt: Hidden tilt'],['Specialty shape: YS05','Divider rail: Yes','Divider rail: No'],
  ['Specialty shape: YS05','Panel configuration: T'],['French-door cutout type: Type F','Top shape: Arch'],
  ['French-door cutout type: Type A','Handle side: Left','Handle side: Right'],['French-door cutout type: Type A','Top shape: Quarter arch'],
 ].map(options=>[options] as const))('rejects ambiguous or contradictory selections %j',options=>expect(specialtyShutterSketch('Shutters',options)).toBeNull());
 it('preserves rear crown control and fixed top louver through public sanitization',()=>{
  const selection={manufacturerId:'norman',configuration:{tilt_type:'InvisibleTilt',panel_configuration:'LR',[NORMAN_SHUTTER_PANEL_RECORD]:{version:1,application:'specialty',motor:'none',existingDoorGlassOrSidelight:false,panels:[{heightInches:80,widthInches:24,divider:'none'}],specialty:{...emptyNormanSpecialtyRecord(),shapeCode:'YS05',archStyle:'continuous',curvedTilt:{version:1,control:'rear_standard',topLouverFixed:true}}}},options:{}} as unknown as SelectionContext;
  const configuration=customerConfigurationFromSelection(selection);
  const options=customerQuoteOptions(v2CustomerConfigurationOptions(configuration));
  const sketch=specialtyShutterSketch('Shutters',options);expect(sketch).toMatchObject({code:'YS05',tilt:'hidden',curvedTilt:'rear',fixedTop:true,archStyle:'continuous'});
  const html=markup(options);expect(html).toContain('data-rear-tilt-reference');expect(html).toContain('data-fixed-top-louver');expect(JSON.stringify(configuration)).not.toMatch(/norman_shutter_panels|measurementReference/);
 });
 it('uses identical geometry for Onyx and Norman after customer branding',()=>{
  for(const supplier of ['Norman','Onyx']){const options=customerQuoteOptions(['Specialty shape: Left Angle Top',`Manufacturer: ${supplier}`,'Panel configuration: LR','Tilt: H1 - Hidden Tiltrod Notch On Stile','Split tilt: Yes']);expect(specialtyShutterSketch('Shutters',options)).toMatchObject({code:'YS21',tilt:'hidden',split:true});}
 });
});
