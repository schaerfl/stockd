// Guesses the shelf for foods a household has never bought, so a new recipe
// does not land under "Other" as a whole. Keys are the names of the default
// categories (backend migration 004); a renamed category simply gets no guess.

import { stem } from './ingredientParse';

const FOODS: Record<string, string> = {
  Produce: `Ananas Apfel Äpfel Aubergine Avocado Banane Basilikum Birne Blumenkohl Bohnen Brokkoli Champignon Chili Chilischote Dill Erbsen Erdbeere
    Feldsalat Fenchel Frühlingszwiebel Gurke Himbeere Ingwer Karotte Kartoffel Kirsche Knoblauch Kohl Kohlrabi Koriander Kürbis Lauch Limette
    Mango Minze Möhre Orange Paprika Paprikaschote Petersilie Pilze Porree Radieschen Rosmarin Rucola Rübe Salat Salbei Schalotte Schnittlauch Sellerie
    Spargel Spinat Suppengrün Thymian Tomate Traube Wirsing Zitrone Zucchini Zwiebel Suppengemüse Beeren Pfirsich Zwetschge Pflaume Aprikose
    apple aubergine eggplant avocado banana basil beans broccoli cabbage carrot cauliflower celery chilli cilantro coriander courgette cucumber
    garlic ginger grape herbs leek lemon lettuce lime mint mushroom onion parsley pear pea pepper bell-pepper potato pumpkin raspberry
    rosemary sage scallion shallot spinach squash strawberry thyme tomato zucchini`,
  'Dairy & Eggs': `Butter Buttermilch Camembert Crème-fraîche Ei Eier Eigelb Eiweiß Eidotter Eiklar Emmentaler Feta Frischkäse Gorgonzola Gouda Gruyère Halloumi Joghurt Käse Käsescheiben Mascarpone
    Milch Mozzarella Parmesan Quark Rahm Ricotta Sahne Schmand Skyr Bergkäse Schafskäse
    cheddar cheese cream egg milk yogurt yoghurt`,
  'Meat & Fish': `Bacon Bratwurst Fisch Filet Fleisch Forelle Garnelen Gulasch Hackfleisch Hähnchen Hähnchenbrust Huhn Hühnerbrust Kabeljau Lachs Leberkäse Fleischkäse Pute Putenbrust
    Rinderhack Rindfleisch Salami Schinken Schnitzel Schweinefleisch Speck Steak Thunfisch Wurst Würstchen
    beef chicken fish ham lamb mince pork prawn salmon sausage shrimp tuna turkey`,
  Bakery: 'Baguette Brot Brötchen Ciabatta Toast Toastbrot bread bun roll',
  Beverages: 'Bier Cola Mineralwasser Orangensaft Rotwein Saft Sekt Wein Weißwein beer juice wine',
};

// Words that end like a food above but stand on another shelf.
const NOT = `Kokosmilch Kondensmilch Erdnussbutter Kakaobutter Apfelmus Muskatnuss Kichererbsen peanut-butter coconut-milk coconut-cream black-pepper
  ground-pepper Holzkohle Schwein Glühbirne`;

const words = (s: string) => s.trim().split(/\s+/).map((w) => stem(w.replace(/-/g, ' ')));
const SHELF = new Map(Object.entries(FOODS).flatMap(([cat, list]) => words(list).map((w) => [w, cat] as const)));
const ELSEWHERE = new Set(words(NOT));
// Too short for the general rule below, but safe at the end of a word.
const CHEESE = stem('Käse');

/** The default category's name, or undefined rather than a wild guess. */
export function guessCategory(name: string): string | undefined {
  const whole = stem(name);
  if (ELSEWHERE.has(whole)) return undefined;
  const direct = SHELF.get(whole);
  if (direct) return direct;
  // The last word is the thing, the ones before describe it: "rote Zwiebeln".
  const last = whole.split(' ').at(-1)!;
  if (ELSEWHERE.has(last)) return undefined;
  if (SHELF.has(last)) return SHELF.get(last);
  // So is the end of a German compound: "Kirschtomaten".
  for (let i = 2; i <= last.length - 4; i++) {
    const end = last.slice(i);
    if (SHELF.has(end)) return SHELF.get(end);
  }
  if (last.endsWith(CHEESE)) return SHELF.get(CHEESE);
  return undefined;
}
