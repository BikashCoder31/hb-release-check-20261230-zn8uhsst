import type { TagWords } from '@/lib/reviews/options';
import { reviewTags, type ReviewTag } from '@/lib/reviews/tags';

export function ReviewTags({
  tags,
  words,
}: {
  words?: TagWords;
  tags?: readonly ReviewTag[];
}) {
  if (!tags?.length) return null;
  const order = Object.keys(words ?? {});
  return (
    <ul
      aria-label="Buyer feedback"
      className="mt-3 flex flex-wrap gap-2 text-sm"
    >
      {reviewTags
        .filter((tag) => tags.includes(tag.code))
        .sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code))
        .map((tag) => (
          <li
            key={tag.code}
            className="min-w-0 wrap-anywhere rounded-lg border border-[#d5c1a5] bg-[#fdfaf5] px-2.5 py-1 text-[#344766]"
          >
            {words?.[tag.code]?.en ?? tag.label}
            {words?.[tag.code]?.ne && (
              <span className="block" lang="ne">
                {words[tag.code]?.ne}
              </span>
            )}
          </li>
        ))}
    </ul>
  );
}
