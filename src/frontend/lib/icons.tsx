// Emoji stays the stored data; icons are a presentation layer.
//
// Categories and lists persist an emoji in the DB (categories.emoji,
// lists.emoji) and users may pick an arbitrary one. Rather than migrate that
// away, we resolve emoji -> Lucide icon at render time and fall back to
// drawing the emoji itself for anything we don't recognise. Nothing is lost
// and user-created categories keep working.
//
// Note that migration 008 clones the seeded categories per household with
// fresh UUIDs, so the 'cat-*' ids are NOT stable — match on emoji and name
// instead, both of which survive the clone.

import {
  Apple, Beef, Candy, Carrot, Coffee, Cookie, Croissant, Droplet, Egg, Fish,
  Leaf, Milk, Package, Wheat, Wine, Snowflake, SprayCan, Sparkles, ShoppingCart,
  Gift, PartyPopper, Cake, Utensils, Baby, PawPrint, Pill, Shirt, Home, Plane,
  Soup, CupSoda, Sandwich, Pizza, Beer, EggFried, TreePine, Luggage,
  ClipboardList, type LucideIcon,
} from 'lucide-react';

/** Semantic colour slot a category renders in. Maps to --cat-* CSS vars. */
export type CatTone = 'produce' | 'dairy' | 'bakery' | 'meat' | 'pantry' | 'care' | 'house' | 'neutral';

export interface IconSpec {
  Icon: LucideIcon;
  tone: CatTone;
}

/** Emoji -> icon. Covers the seeded set plus the emoji pickers in New/Edit list. */
const BY_EMOJI: Record<string, IconSpec> = {
  // seeded categories (004_seed_categories.sql)
  '🥦': { Icon: Leaf,       tone: 'produce' },
  '🧈': { Icon: Milk,       tone: 'dairy'   },
  '🍖': { Icon: Beef,       tone: 'meat'    },
  '🥐': { Icon: Croissant,  tone: 'bakery'  },
  '🧊': { Icon: Snowflake,  tone: 'pantry'  },
  '🧃': { Icon: CupSoda,    tone: 'meat'    },
  '🍪': { Icon: Cookie,     tone: 'bakery'  },
  '🧴': { Icon: Droplet,    tone: 'care'    },
  '🧹': { Icon: SprayCan,   tone: 'house'   },
  '🛒': { Icon: ShoppingCart, tone: 'neutral' },
  // common produce / food
  '🥕': { Icon: Carrot,     tone: 'produce' },
  '🍎': { Icon: Apple,      tone: 'produce' },
  '🥗': { Icon: Leaf,       tone: 'produce' },
  '🥬': { Icon: Leaf,       tone: 'produce' },
  '🥛': { Icon: Milk,       tone: 'dairy'   },
  '🧀': { Icon: Milk,       tone: 'dairy'   },
  '🥚': { Icon: Egg,        tone: 'dairy'   },
  '🍞': { Icon: Croissant,  tone: 'bakery'  },
  '🥖': { Icon: Croissant,  tone: 'bakery'  },
  '🐟': { Icon: Fish,       tone: 'meat'    },
  '🍗': { Icon: Beef,       tone: 'meat'    },
  '🍝': { Icon: Wheat,      tone: 'pantry'  },
  '🍚': { Icon: Wheat,      tone: 'pantry'  },
  '🌾': { Icon: Wheat,      tone: 'pantry'  },
  '☕': { Icon: Coffee,     tone: 'meat'    },
  '🍫': { Icon: Candy,      tone: 'bakery'  },
  '🍬': { Icon: Candy,      tone: 'bakery'  },
  '🍲': { Icon: Soup,       tone: 'pantry'  },
  '🥪': { Icon: Sandwich,   tone: 'bakery'  },
  '🍷': { Icon: Wine,       tone: 'meat'    },
  '🍽️': { Icon: Utensils,   tone: 'neutral' },
  // household / misc list icons
  '🧼': { Icon: SprayCan,   tone: 'house'   },
  '🧽': { Icon: Sparkles,   tone: 'house'   },
  '🧻': { Icon: Package,    tone: 'house'   },
  '💊': { Icon: Pill,       tone: 'care'    },
  '👕': { Icon: Shirt,      tone: 'care'    },
  '🏠': { Icon: Home,       tone: 'house'   },
  '🎁': { Icon: Gift,       tone: 'meat'    },
  '🎉': { Icon: PartyPopper, tone: 'meat'   },
  '🎂': { Icon: Cake,       tone: 'bakery'  },
  '👶': { Icon: Baby,       tone: 'care'    },
  '🐾': { Icon: PawPrint,   tone: 'care'    },
  '✈️': { Icon: Plane,      tone: 'neutral' },
  // remainder of the emoji pickers in NewList / EditList / Templates /
  // AddItem / Search, so every choice a user can make resolves to an icon
  '🍕': { Icon: Pizza,      tone: 'bakery'  },
  '🥩': { Icon: Beef,       tone: 'meat'    },
  '🍺': { Icon: Beer,       tone: 'meat'    },
  '🍳': { Icon: EggFried,   tone: 'dairy'   },
  '🌮': { Icon: Sandwich,   tone: 'bakery'  },
  '🍣': { Icon: Fish,       tone: 'meat'    },
  '🥫': { Icon: Soup,       tone: 'pantry'  },
  '🎄': { Icon: TreePine,   tone: 'produce' },
  '🧳': { Icon: Luggage,    tone: 'neutral' },
  '📋': { Icon: ClipboardList, tone: 'neutral' },
};

/** i18n category key -> icon, used when the emoji is unknown but the name is seeded. */
const BY_CATEGORY_KEY: Record<string, IconSpec> = {
  'category.produce':      { Icon: Leaf,       tone: 'produce' },
  'category.dairy':        { Icon: Milk,       tone: 'dairy'   },
  'category.meat':         { Icon: Beef,       tone: 'meat'    },
  'category.bakery':       { Icon: Croissant,  tone: 'bakery'  },
  'category.frozen':       { Icon: Snowflake,  tone: 'pantry'  },
  'category.beverages':    { Icon: CupSoda,    tone: 'meat'    },
  'category.snacks':       { Icon: Cookie,     tone: 'bakery'  },
  'category.personalCare': { Icon: Droplet,    tone: 'care'    },
  'category.cleaning':     { Icon: SprayCan,   tone: 'house'   },
  'category.other':        { Icon: ShoppingCart, tone: 'neutral' },
};

/** Seeded category names (all locales) -> i18n key. Mirrors categoryNames.ts. */
const NAME_TO_KEY: Record<string, string> = {
  'Produce': 'category.produce',            'Obst & Gemüse': 'category.produce',
  'Dairy & Eggs': 'category.dairy',         'Milch & Eier': 'category.dairy',
  'Meat & Fish': 'category.meat',           'Fleisch & Fisch': 'category.meat',
  'Bakery': 'category.bakery',              'Backwaren': 'category.bakery',
  'Frozen': 'category.frozen',              'Tiefkühl': 'category.frozen',
  'Beverages': 'category.beverages',        'Getränke': 'category.beverages',
  'Snacks': 'category.snacks',
  'Personal Care': 'category.personalCare', 'Körperpflege': 'category.personalCare',
  'Cleaning': 'category.cleaning',          'Reinigung': 'category.cleaning',
  'Other': 'category.other',                'Sonstiges': 'category.other',
};

/**
 * Resolve an icon for a category/list. Returns null when we have no match,
 * in which case the caller should render the raw emoji.
 */
export function resolveIcon(emoji?: string | null, name?: string | null): IconSpec | null {
  if (emoji) {
    const hit = BY_EMOJI[emoji] ?? BY_EMOJI[emoji.replace(/️/g, '')];
    if (hit) return hit;
  }
  if (name) {
    const key = NAME_TO_KEY[name];
    if (key && BY_CATEGORY_KEY[key]) return BY_CATEGORY_KEY[key];
  }
  return null;
}

/** Tone for a category, independent of whether we found an icon. */
export function resolveTone(emoji?: string | null, name?: string | null): CatTone {
  return resolveIcon(emoji, name)?.tone ?? 'neutral';
}

/**
 * Tinted rounded tile holding a category/list icon — the recurring motif from
 * the mockups. Falls back to the stored emoji when the icon is unknown.
 */
export function IconTile({
  emoji, name, size = 44, tone: toneOverride, className = '',
}: {
  emoji?: string | null;
  name?: string | null;
  size?: number;
  tone?: CatTone;
  className?: string;
}) {
  const spec = resolveIcon(emoji, name);
  const tone = toneOverride ?? spec?.tone ?? 'neutral';
  const glyph = Math.round(size * 0.46);

  return (
    <div
      className={`tile tile-${tone} ${className}`}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.34) }}
    >
      {spec
        ? <spec.Icon size={glyph} strokeWidth={1.9} />
        : <span style={{ fontSize: Math.round(size * 0.44), lineHeight: 1 }}>{emoji || '🛒'}</span>}
    </div>
  );
}

/** Bare icon (no tile) for inline use in chips and section headers. */
export function CategoryGlyph({
  emoji, name, size = 15, strokeWidth = 2,
}: {
  emoji?: string | null;
  name?: string | null;
  size?: number;
  strokeWidth?: number;
}) {
  const spec = resolveIcon(emoji, name);
  if (!spec) return <span style={{ fontSize: size, lineHeight: 1 }}>{emoji || '🛒'}</span>;
  return <spec.Icon size={size} strokeWidth={strokeWidth} />;
}
