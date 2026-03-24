export function sanitiseStrings(obj: unknown): unknown {
  if (typeof obj === 'string') {
    return obj.replace(/<[^>]*>/g, '').replace(/\0/g, '').trim();
  }
  if (Array.isArray(obj)) return obj.map(sanitiseStrings);
  if (obj && typeof obj === 'object') {
    return Object.fromEntries(
      Object.entries(obj as Record<string, unknown>).map(([k, v]) => [k, sanitiseStrings(v)])
    );
  }
  return obj;
}
