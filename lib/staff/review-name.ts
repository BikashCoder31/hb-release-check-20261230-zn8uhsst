/** Names in work queues must not fall back to contact details or internal identifiers. */
export function reviewName(raw: string | null | undefined) {
  const name = raw?.trim();
  return !name || name.includes('@') || /\d{7}/.test(name) || /^[a-f0-9-]{32,}$/i.test(name)
    ? null
    : name;
}
