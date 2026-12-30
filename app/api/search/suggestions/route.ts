import { env } from 'cloudflare:workers';
import { readSearchSuggestions } from '@/lib/catalog/search-suggestions';
import { requireDatabase } from '@/lib/db/d1';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = params.get('q')?.trim().slice(0, 100) ?? '';
  const headers = { 'Cache-Control': 'no-store' };
  if (query.length < 2) return Response.json({ suggestions: [] }, { headers });

  try {
    const database = requireDatabase(env as unknown as { DB?: D1Database });
    const suggestions = [...params.keys()].some(key => key !== 'q')
      ? await (await import('@/lib/catalog/filtered-suggestions')).filteredSuggestions(database, params)
      : await readSearchSuggestions(database, query);
    return Response.json({ suggestions }, { headers });
  } catch {
    return Response.json({ error: 'Suggestions are temporarily unavailable. You can still search.' }, { status: 503, headers });
  }
}
