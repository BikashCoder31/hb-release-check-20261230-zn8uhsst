// Only delivery and measurement options. A cache never grants access to a photo.
export const speedDefaults = {
  photos: true,
  quality: 80,
  catalogue: true,
  slots: 2,
  monitor: true,
  background: false,
  batch: 2,
  hour: 2,
  refresh: 0,
  edge: false,
  slowMs: 800,
  memoryMb: 1536,
};
export type SpeedOptions = typeof speedDefaults;
const bounds: Partial<Record<keyof SpeedOptions, [number, number]>> = {
  quality: [65, 90],
  slots: [1, 4],
  batch: [1, 5],
  hour: [0, 23],
  refresh: [0, 2147483647],
  slowMs: [250, 5000],
  memoryMb: [128, 16384],
};
export function parseSpeed(value: unknown): SpeedOptions {
  if (value === undefined) return { ...speedDefaults };
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !Object.hasOwn(speedDefaults, key))
  )
    throw new RangeError('Check the website settings.');
  const clean = { ...speedDefaults };
  for (const key of Object.keys(clean) as (keyof SpeedOptions)[]) {
    const v = (value as SpeedOptions)[key],
      range = bounds[key];
    if (
      !Object.hasOwn(value, key) ||
      (range
        ? typeof v !== 'number' ||
          !Number.isSafeInteger(v) ||
          v < range[0] ||
          v > range[1]
        : typeof v !== 'boolean')
    )
      throw new RangeError(
        'Check the website settings and enter whole numbers in the ranges shown.',
      );
    Object.assign(clean, { [key]: v });
  }
  return clean;
}
export const disabledSpeed: SpeedOptions = {
  ...speedDefaults,
  photos: false,
  catalogue: false,
  monitor: false,
};
export function speedSummary(s: SpeedOptions) {
  return [
    s.photos ? `WebP quality ${s.quality} out of 100` : 'Standard photos',
    s.catalogue ? 'Shared public lists' : 'Separate list reads',
    `${s.slots} public page loads at a time`,
    s.background && s.photos
      ? `Prepare up to ${s.batch} photos per check during the hour starting at ${String(s.hour).padStart(2, '0')}:00 Nepal time`
      : 'Background preparation off',
    s.monitor ? `Warn at ${s.slowMs} ms or ${s.memoryMb} MB` : 'Monitoring off',
    s.edge
      ? 'CDN caching allowed for versioned site artwork'
      : 'Browser cache only for versioned site artwork',
    'Cache version ' + s.refresh,
  ].join(' · ');
}
