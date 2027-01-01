export function SellingShare({ retentionBps }: { retentionBps: number }) {
  return (
    <div className="rounded-xl bg-muted p-4">
      <p className="font-semibold">
        You earn {(10000 - retentionBps) / 100}%. The company keeps{' '}
        {retentionBps / 100}%.
      </p>
      <p className="mt-1 text-sm leading-6">
        This split applies to completed, paid sales. We leave out delivery, tax
        shown separately and discounts you pay for. Discounts paid by the
        company do not reduce your share. Fixed-price sales follow a separate
        agreement.
      </p>
    </div>
  );
}
