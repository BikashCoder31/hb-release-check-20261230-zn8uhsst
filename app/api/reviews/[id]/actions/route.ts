import { reviewActionRequest } from '@/lib/reviews/action-route';

export function POST(request: Request, context: {params: Promise<{id: string}>}) {
  return reviewActionRequest(request, context, false);
}
