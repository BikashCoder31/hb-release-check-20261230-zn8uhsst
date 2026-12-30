'use client';

import Image from 'next/image';
import { useState } from 'react';
import { convertSizeMeasurements, detailOption, readSizeMeasurements, sizeMeasurements } from '@/lib/products/guided-product-details';
import { useProductOfferSelection } from './product-offer-selection';

const measurement = new Intl.NumberFormat('en', { maximumFractionDigits: 2, maximumSignificantDigits: 5, roundingPriority: 'lessPrecision' });
type Unit = 'cm' | 'in';

// Convert only the structured measurements. Preserve notes, capacity and older
// free text verbatim, including measurements the seller entered by hand.
function sizeText(raw: string, unit: Unit) {
  const parsed = readSizeMeasurements(raw);
  if (!parsed.height && !parsed.width && !parsed.depth) return raw;
  if ((parsed.lengthUnit ?? 'cm') === unit) return raw;
  const converted = convertSizeMeasurements(parsed, unit);
  const values = sizeMeasurements.flatMap(({key,label}) => {
    const value = converted[key];
    if (!value) return [];
    if (key === 'capacity') return [label + ' ' + value + ' ml'];
    const rounded = measurement.format(Number(value));
    if (rounded === '0' && Number(value) > 0) return [label + ' <0.01 ' + unit];
    return [label + ' ' + (Number(rounded.replaceAll(',', '')) === Number(value) ? '' : '≈ ') + rounded + ' ' + unit];
  });
  return [...values, parsed.notes].filter(Boolean).join(' · ');
}

export function ProductSizeGuide({ chartSrc, name, guide, dimensions, preview }: {
  chartSrc?: string;
  name: string;
  guide: string;
  dimensions?: string | null;
  preview: boolean;
}) {
  const context = useProductOfferSelection();
  const size = detailOption(context?.set?.axes ?? [], 'size');
  const choice = size && !context?.missing ? context?.choices[size.id] : undefined;
  const [unit, setUnit] = useState<Unit>('cm');
  const names = size?.values.toSorted((a,b) => b.label.length-a.label.length) ?? [];
  const rows = guide.split('\n').filter(Boolean).map(line=>{
    const option = names.find(row=>line.startsWith(row.label+': '));
    return { option, text: option ? line.slice(option.label.length+2) : line };
  });
  const lengths = (raw:string) => {
    const value = readSizeMeasurements(raw);
    return Boolean(value.width || value.height || value.depth);
  };
  const single = dimensions && lengths(dimensions) ? dimensions : '';
  const canConvert = Boolean(single || rows.some(row=>lengths(row.text)));
  if (!rows.length && !chartSrc && !single) return null;
  return <section aria-label="Size guide" id={preview?undefined:'product-size-guide'}
    className="mt-6 min-w-0 scroll-mt-40 space-y-3 rounded-xl border border-[#e2d6c2] bg-[#fffdf9] p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-heading text-xl font-semibold">Size guide</h3>
      {canConvert && <fieldset aria-label="Show measurements in" className="flex gap-1">
        {(['cm','in'] as const).map(value=><button type="button" key={value} aria-pressed={unit===value}
          onClick={()=>setUnit(value)} className="min-h-11 min-w-11 rounded-lg border px-3 font-semibold aria-pressed:bg-[#14213d] aria-pressed:text-white">
          {value==='cm'?'cm':'inches'}
        </button>)}
      </fieldset>}
    </div>
    {single && <p className="whitespace-pre-line wrap-anywhere">{sizeText(single,unit)}</p>}
    {rows.some(row=>row.option) && <table className="w-full table-fixed text-left">
      <thead><tr><th scope="col" className="w-1/3 px-2 py-2">Size</th><th scope="col" className="px-2 py-2">Measurements</th></tr></thead>
      <tbody>{rows.map(({option,text},index)=>{
        if (!option) return null;
        const selected=option.id===choice?.valueId;
        return <tr key={index} aria-current={selected?'true':undefined}
          className="border-t border-[#e2d6c2] align-top aria-[current=true]:bg-[#e3efe6]">
          <th scope="row" className="wrap-anywhere px-2 py-3">{option.label}{selected&&<span className="block text-xs text-[#1f664b]">Selected</span>}</th>
          <td className="wrap-anywhere px-2 py-3">{sizeText(text,unit)}</td>
        </tr>;
      })}</tbody>
    </table>}
    {rows.map(({option,text},index)=>option?null:<p className="wrap-anywhere" key={index}>{sizeText(text,unit)}</p>)}
    {chartSrc && <a href={chartSrc} target="_blank" rel="noopener noreferrer" className="block">
      <Image data-media-mode="contain" src={chartSrc} alt={'Size chart for '+name} width={960} height={720} unoptimized
        className="h-auto max-h-96 w-full rounded-lg bg-white object-contain"/>
      <span className="inline-flex min-h-11 items-center font-semibold underline">Open full size chart in a new tab</span>
    </a>}
  </section>;
}
