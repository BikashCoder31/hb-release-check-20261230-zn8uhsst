// The browser reads the code locally. No picture or location data leaves the device.
type Detector = new (options: { formats: string[] }) => {
  detect: (image: ImageBitmap) => Promise<Array<{ rawValue: string }>>;
};

export async function readParcelPhoto(file: File) {
  if (
    !/^(image\/(png|webp|jpeg))$/i.test(file.type) ||
    file.size > 12 * 1024 * 1024 ||
    typeof createImageBitmap !== 'function'
  )
    throw new Error('Use a smaller QR photo or type the code.');
  const bitmap = await createImageBitmap(file);
  try {
    const Native = (window as Window & { BarcodeDetector?: Detector })
      .BarcodeDetector;
    if (Native) {
      try {
        const results = await new Native({
          formats: ['qr_code', 'code_39'],
        }).detect(bitmap);
        if (results.length === 1) return results[0].rawValue;
      } catch {
        /* This device may only support some barcode formats. */
      }
    }
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Type the code instead.');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const { default: read } = await import('jsqr');
    const qr = read(
      ctx.getImageData(0, 0, canvas.width, canvas.height).data,
      canvas.width,
      canvas.height,
    );
    if (!qr) throw new Error('Try another photo or type the code.');
    return qr.data;
  } finally {
    bitmap.close();
  }
}
