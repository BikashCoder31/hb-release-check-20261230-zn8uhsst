'use client';

import { Printer } from 'lucide-react';

import { Button } from '@/components/ui/button';

export function PrintDocumentButton({
  beforePrint,
  disabled,
}: {
  beforePrint?: () => Promise<boolean>;
  disabled?: boolean;
} = {}) {
  async function print() {
    if (!beforePrint || (await beforePrint())) window.print();
  }
  return (
    <Button
      className="print:hidden"
      type="button"
      disabled={disabled}
      onClick={() => void print()}
    >
      <Printer /> Print or save as PDF
    </Button>
  );
}
