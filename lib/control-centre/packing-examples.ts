// Stable keys for the built-in drawings. Only these keys can enter a rule.
export const packingIllustrations = {
  wrap: {
    title: 'Wrap each piece',
    caption: 'Wrap each cup on its own. Cover the rim and handle.',
  },
  cushion: {
    title: 'Fill the gaps',
    caption: 'Put soft paper around the item so it stays in place.',
  },
  seal: {
    title: 'Seal the seams',
    caption:
      'Tape the middle and both ends of the box. Do the same on the bottom.',
  },
} as const;

export type Illustration = keyof typeof packingIllustrations;
export type PackingExample = { step: string; illustration: Illustration };

export function isIllustration(value: unknown): value is Illustration {
  return (
    typeof value === 'string' && Object.hasOwn(packingIllustrations, value)
  );
}

// The checklist already requires unique text across all steps. Match by
// that text so reordering the lines never moves a drawing to a different task.
export function parsePackingExamples(
  input: unknown,
  steps: string[],
): PackingExample[] {
  if (input === undefined) return [];
  const invalid =
    'Choose one of the listed illustrations for each step or leave it blank.';
  if (!Array.isArray(input) || input.length > steps.length)
    throw new RangeError(invalid);
  const byStep = new Map<string, Illustration>();
  for (const row of input) {
    if (
      !row ||
      typeof row !== 'object' ||
      Array.isArray(row) ||
      Object.keys(row).some(
        (key) => key !== 'step' && key !== 'illustration',
      ) ||
      !steps.includes(row.step) ||
      byStep.has(row.step) ||
      !isIllustration(row.illustration)
    )
      throw new RangeError(invalid);
    byStep.set(row.step, row.illustration);
  }
  return steps.flatMap((step) => {
    const illustration = byStep.get(step);
    return illustration ? [{ step, illustration }] : [];
  });
}
