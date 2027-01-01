// Create content-addressed display copies. Never replace a source or an older variant.
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
const root = 'public/homepage';
const data = {};
await mkdir(root + '/fast', { recursive: true });
for (const file of (await readdir(root)).sort()) {
  if (!/^(?:category-[a-z-]+|[a-z-]+-hero)\.webp$/.test(file)) continue;
  const original = await readFile(root + '/' + file);
  const image = sharp(original);
  const { width } = await image.metadata();
  const source = '/homepage/' + file;
  const variants = {};
  for (const w of file.startsWith('category-') ? [400] : [800, 1200]) {
    if (w >= width) continue;
    const bytes = await image
      .clone()
      .resize({ width: w, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    if (bytes.length >= original.length) continue;
    const path =
      '/homepage/fast/' +
      createHash('sha256').update(bytes).digest('hex').slice(0, 24) +
      '.webp';
    variants[w] = path;
    try {
      await writeFile('public' + path, bytes, { flag: 'wx' });
    } catch (err) {
      if (
        err.code !== 'EEXIST' ||
        !bytes.equals(await readFile('public' + path))
      )
        throw err;
    }
    console.log(file, w, original.length, bytes.length);
  }
  if (Object.keys(variants).length) data[source] = variants;
}
const manifest = 'lib/performance/artwork.json';
const contents = JSON.stringify(data, null, 2) + '\n';
if ((await readFile(manifest, 'utf8').catch(() => null)) !== contents)
  await writeFile(manifest, contents);
