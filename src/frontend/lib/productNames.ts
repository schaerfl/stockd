import { stem } from './ingredientParse';

type Product = { name: string; brand: string; generic: string };

const words = (s: string) => s.split(/[\s,/()-]+/).filter(Boolean).map((w) => stem(w));

/**
 * Other names to offer for a scanned product: first what the household already
 * calls something with those words ("Butter" for "Kerrygold Butter"), so that
 * the scan lands on the entry it has, then what the product is.
 */
export function suggestNames(product: Product, known: string[]): string[] {
  const printed = new Set(words(`${product.name} ${product.generic}`));
  const own = known
    .filter((k) => { const w = words(k); return w.length > 0 && w.every((x) => printed.has(x)); })
    .sort((a, b) => b.length - a.length)
    .slice(0, 3);
  const branded = product.brand && !product.name.toLowerCase().includes(product.brand.toLowerCase()) ? `${product.brand} ${product.name}` : '';
  const seen = new Set<string>();
  return [...own, product.name, product.generic, branded].filter((n) => {
    const key = n.trim().toLowerCase();
    if (!key || key.length > 60 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
