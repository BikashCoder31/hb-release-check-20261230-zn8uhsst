import { detailText, type ProductDetailAnswers, type ProductDetailKey } from '@/lib/products/category-fields';
import type { OfferMatrix } from '@/lib/products/offer-contracts';
import { canOfferExchange, exchangeOptions, productModes, type ProductMode } from '@/lib/products/guided-product-options';
import { exchangeFields, exchangeValues, guaranteeFields, promiseLabels, warrantyFields } from '@/lib/products/product-promises';
import { ProductFieldStatus } from './product-guided-layout';

const control = 'w-full min-w-0 min-h-11 rounded-lg border border-[#D7C4A9] bg-white px-3 py-2 font-normal placeholder:text-muted-foreground';
const grid = 'grid min-w-0 gap-3 sm:grid-cols-2';
const label = 'grid min-w-0 content-start gap-1.5 font-semibold';
const hint = 'text-sm leading-5 text-[#46536F]';

type ExchangeProps = {
  answers: ProductDetailAnswers;
  matrix: OfferMatrix;
  mode: ProductMode;
  update: (key: ProductDetailKey, value: string | readonly string[]) => void;
};

export function ProductPromises({ answers, matrix, mode, required, update, onMode, warning, onOffers }: ExchangeProps & {
  required: ReadonlySet<string>;
  onMode: (mode: ProductMode) => void;
  warning: string;
  onOffers: () => void;
}) {
  const staleFixed = mode === 'fixed' && answers.exchangeEligible === 'yes';
  function choice(key: ProductDetailKey, title: string) {
    const returns = key === 'returnEligible';
    return <label className={label}>
      <span>{title}<ProductFieldStatus required={required.has(key)}/></span>
      <select id={'studio-' + key} aria-label={title} aria-required={required.has(key)} className={control}
        value={detailText(answers,key)} onChange={event => update(key,event.target.value)}>
        <option value="" disabled={returns}>{returns ? 'Select return eligibility' : 'Choose if offered'}</option>
        <option value="yes">{returns ? 'Yes, returnable' : 'Yes'}</option>
        <option value="no">{returns ? 'No, not returnable' : 'No'}</option>
      </select>
    </label>;
  }
  function text(key: typeof warrantyFields[number] | typeof guaranteeFields[number]) {
    const example = {
      warrantyProvider:'Your shop name', warrantyDuration:'6 months', warrantyCoverage:'Loose stitching on the handles',
      warrantyTerms:'Contact Hastabazaar support with your order number', guaranteeDuration:'30 days',
      guaranteePromise:'We will replace the bag if a handle comes loose',
    }[key];
    const props = {id:'studio-' + key, 'aria-label':promiseLabels[key], 'aria-required':true, className:control,
      placeholder:'e.g. ' + example, value:String(answers[key] ?? ''),
      onChange:(event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => update(key,event.target.value)};
    return <label className={label} key={key}>
      <span>{promiseLabels[key]}<ProductFieldStatus required/></span>
      {key.endsWith('Duration') || key === 'warrantyProvider' ? <input {...props} maxLength={120}/> :
        <textarea {...props} maxLength={1500} rows={3}/>}
    </label>;
  }
  return <>
  <section className="min-w-0 space-y-2 rounded-xl border border-[#E4DACA] p-4 text-sm sm:col-span-2">
    <label className={label} htmlFor="studio-productMode">What can buyers choose?</label>
    <select id="studio-productMode" aria-describedby="studio-productMode-help" className={control}
      value={staleFixed ? '' : mode} onChange={event => onMode(event.target.value as ProductMode)}>
      {staleFixed && <option disabled value="">Choose how you sell this item</option>}
      {Object.entries(productModes).map(([value, title]) => <option value={value} key={value}>{title}</option>)}
    </select>
    <p className={hint} id="studio-productMode-help">{{
      fixed: 'For a key ring in one colour and one size, choose One fixed product. Add its colour and measurements in Step 4.',
      colour: 'Add colours in Step 3. Enter the fixed size in Step 4.',
      size: 'Add sizes in Step 3. Enter the fixed colour in Step 4.',
      both: 'Add the colours and sizes you sell in Step 3. Step 4 will use the same list.',
      other: 'Set up packs, designs or other choices in Step 3.',
    }[mode]}</p>
    {warning && <div role="alert" className="text-[#A8232E]">{warning}{' '}
      <button type="button" className="min-h-11 font-semibold underline" onClick={onOffers}>Go to Step 3</button>
    </div>}
  </section>
  <section aria-label="Returns, exchanges and cover" className="min-w-0 space-y-4 rounded-xl border border-[#E4DACA] p-4 text-sm sm:col-span-2">
    <div className="space-y-1">
      <h3 className="font-heading text-xl font-semibold">Returns, exchanges and cover</h3>
      <p className={hint}>These choices help buyers decide. They can always report a wrong, damaged or faulty item.</p>
    </div>
    <div className={grid}>
      {choice('returnEligible','Return eligibility')}
      <ExchangeChoices answers={answers} matrix={matrix} mode={mode} update={update}/>
    </div>
    <div className={grid}>{choice('warrantyOffered','Is a warranty offered?')}{choice('guaranteeOffered','Is a guarantee offered?')}</div>
    {answers.warrantyOffered === 'yes' && <fieldset className={grid}><legend className="mb-2 font-bold">Warranty</legend>{warrantyFields.map(text)}</fieldset>}
    {answers.guaranteeOffered === 'yes' && <fieldset className={grid}><legend className="mb-2 font-bold">Guarantee</legend>{guaranteeFields.map(text)}</fieldset>}
  </section>
  </>;
}

export function ExchangeChoices({ answers, matrix, update, mode, inOffers = false }: ExchangeProps & { inOffers?: boolean }) {
  const fields = exchangeOptions(matrix);
  const prefix = inOffers ? 'offers-' : 'studio-';
  const enabled = answers.exchangeEligible === 'yes';
  if (mode === 'fixed' || !fields.length) {
    if (inOffers && !enabled) return null;
    return <div className="space-y-1 self-center text-sm">
      <strong>Colour and size exchanges</strong>
      <p className={hint}>{mode === 'fixed' ? 'There is no other colour or size to exchange.'
        : mode === 'other' ? 'Only colour or size changes qualify for exchanges.'
        : 'You can offer exchanges in Step 3 when two ' + (mode === 'colour' ? 'colours' : mode === 'size' ? 'sizes' : 'choices') +
          ' have the same price and pack size.'}</p>
      {enabled && <button type="button" id={prefix+'exchangeEligible'} className="min-h-11 font-semibold underline" onClick={() => update('exchangeEligible','no')}>
        {mode === 'fixed' ? 'Use one fixed product without exchanges' : 'Turn off exchanges'}</button>}
    </div>;
  }
  const matching = canOfferExchange(matrix);
  function allowed(key: typeof exchangeFields[number]) {
    const values = exchangeValues(matrix,key);
    const selected = answers[key];
    const subset: readonly string[] | null = Array.isArray(selected) ? selected : null;
    const title = promiseLabels[key].toLowerCase();
    if (fields.length === 1 && values.length === 2 && selected === 'all') {
      return <p className="wrap-anywhere font-semibold" key={key}>Eligible {title} · {values.join(' and ')}</p>;
    }
    return <div className="min-w-0 space-y-2" key={key}>
      <label className={label}>Eligible {title}
        <select id={prefix+key} className={control} value={subset ? 'pick' : selected ? 'all' : ''}
          onChange={event => update(key,event.target.value === 'pick' ? values : event.target.value)}>
          {(fields.length > 1 || !selected) && <option value="">No {title}</option>}
          <option value="all">All {title}</option>
          {values.length > 2 || subset ? <option value="pick">Choose {title}</option> : null}
        </select>
      </label>
      {subset && <fieldset className="flex min-w-0 flex-wrap gap-2">
        <legend className={hint}>Pick at least two {title}.</legend>
        {values.map(value => <label key={value} className="flex min-h-11 min-w-0 items-center gap-2 rounded-lg border bg-white px-3">
          <input type="checkbox" className="size-4 shrink-0 accent-[#14213D]" checked={subset.includes(value)}
            onChange={event => update(key, event.target.checked ? [...subset, value] : subset.filter(v => v !== value))}/>
          <span className="wrap-anywhere">{value}</span>
        </label>)}
        {subset.some(value => !values.includes(value)) && <button type="button" className="min-h-11 text-[#A8232E] underline"
          onClick={() => update(key,subset.filter(value => values.includes(value)))}>Remove choices no longer sold</button>}
      </fieldset>}
    </div>;
  }
  return <>
    <div className="min-w-0 space-y-1 text-sm">
      <label className={label}>
        <span>Allow exchanges?<ProductFieldStatus required={false}/></span>
        <select id={prefix+'exchangeEligible'} className={control} aria-label="Allow exchanges?"
          value={detailText(answers,'exchangeEligible')} onChange={event => update('exchangeEligible',event.target.value)}>
          <option value="">Choose if offered</option>
          <option value="yes" disabled={!matching}>Yes</option>
          <option value="no">No</option>
        </select>
      </label>
      {!matching && <p className={hint}>Exchanges need two choices at the same price and pack size.</p>}
    </div>
    {enabled && <div className="space-y-2 rounded-lg bg-[#F8F5EE] p-3 text-sm sm:col-span-2">
      <p className={hint}>Buyers can swap the same item at the same price and pack size.</p>
      <div className={grid}>{fields.map(allowed)}</div>
    </div>}
  </>;
}
