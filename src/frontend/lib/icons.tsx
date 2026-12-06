// Emoji stays the stored data; icons are a presentation layer.
//
// Categories and lists persist an emoji in the DB (categories.emoji,
// lists.emoji) and users may pick an arbitrary one. Rather than migrate that
// away, we resolve emoji -> Phosphor icon at render time and fall back to
// drawing the emoji itself for anything we don't recognise. Nothing is lost
// and user-created categories keep working.
//
// Note that migration 008 clones the seeded categories per household with
// fresh UUIDs, so the 'cat-*' ids are NOT stable — match on emoji and name
// instead, both of which survive the clone.

import {
  Leaf, Box, Flame, PizzaSlice2, HotDrink, Cookie, Heart, HeartHand,
  Sparkle3, CartShopping, Gift, StarSparkle, BasketShopping, FaceSmile2, Tag,
  House2, Suitcase3, Clipboard, type IconComponent,
} from './ui-icons';
import { NAME_TO_KEY } from './categoryNames';

/** Semantic colour slot a category renders in. Maps to --cat-* CSS vars. */
export type CatTone = 'produce' | 'dairy' | 'bakery' | 'meat' | 'pantry' | 'care' | 'house' | 'neutral';

export interface IconSpec {
  Icon: IconComponent;
  tone: CatTone;
}

/** Emoji -> icon. Covers the seeded set plus the emoji pickers in New/Edit list. */
const BY_EMOJI: Record<string, IconSpec> = {
  // seeded categories (004_seed_categories.sql)
  '🥦': { Icon: Leaf,       tone: 'produce' },
  '🧈': { Icon: Box,        tone: 'dairy'   },
  '🍖': { Icon: Flame,      tone: 'meat'    },
  '🥐': { Icon: PizzaSlice2, tone: 'bakery' },
  '🧊': { Icon: Box,        tone: 'pantry'  },
  '🧃': { Icon: HotDrink,   tone: 'meat'    },
  '🍪': { Icon: Cookie,     tone: 'bakery'  },
  '🧴': { Icon: Heart,      tone: 'care'    },
  '🧹': { Icon: Sparkle3,   tone: 'house'   },
  '🛒': { Icon: CartShopping, tone: 'neutral' },
  // common produce / food
  '🥕': { Icon: Leaf,       tone: 'produce' },
  '🍎': { Icon: Leaf,       tone: 'produce' },
  '🥗': { Icon: Leaf,       tone: 'produce' },
  '🥬': { Icon: Leaf,       tone: 'produce' },
  '🥛': { Icon: Box,        tone: 'dairy'   },
  '🧀': { Icon: Box,        tone: 'dairy'   },
  '🥚': { Icon: Box,        tone: 'dairy'   },
  '🍞': { Icon: PizzaSlice2, tone: 'bakery' },
  '🥖': { Icon: PizzaSlice2, tone: 'bakery' },
  '🐟': { Icon: Flame,      tone: 'meat'    },
  '🍗': { Icon: Flame,      tone: 'meat'    },
  '🍝': { Icon: Box,        tone: 'pantry'  },
  '🍚': { Icon: Box,        tone: 'pantry'  },
  '🌾': { Icon: Box,        tone: 'pantry'  },
  '☕': { Icon: HotDrink,   tone: 'meat'    },
  '🍫': { Icon: Cookie,     tone: 'bakery'  },
  '🍬': { Icon: Cookie,     tone: 'bakery'  },
  '🍲': { Icon: HotDrink,   tone: 'pantry'  },
  '🥪': { Icon: PizzaSlice2, tone: 'bakery' },
  '🍷': { Icon: HotDrink,   tone: 'meat'    },
  '🍽️': { Icon: BasketShopping, tone: 'neutral' },
  // household / misc list icons
  '🧼': { Icon: Sparkle3,   tone: 'house'   },
  '🧽': { Icon: Sparkle3,   tone: 'house'   },
  '🧻': { Icon: Box,        tone: 'house'   },
  '💊': { Icon: HeartHand,  tone: 'care'    },
  '👕': { Icon: Tag,        tone: 'care'    },
  '🏠': { Icon: House2,     tone: 'house'   },
  '🎁': { Icon: Gift,       tone: 'meat'    },
  '🎉': { Icon: StarSparkle, tone: 'meat'   },
  '🎂': { Icon: Cookie,     tone: 'bakery'  },
  '👶': { Icon: FaceSmile2, tone: 'care'    },
  '🐾': { Icon: Heart,      tone: 'care'    },
  '✈️': { Icon: Suitcase3,  tone: 'neutral' },
  // remainder of the emoji pickers in NewList / EditList / Templates /
  // AddItem / Search, so every choice a user can make resolves to an icon
  '🍕': { Icon: PizzaSlice2, tone: 'bakery' },
  '🥩': { Icon: Flame,      tone: 'meat'    },
  '🍺': { Icon: HotDrink,   tone: 'meat'    },
  '🍳': { Icon: Box,        tone: 'dairy'   },
  '🌮': { Icon: PizzaSlice2, tone: 'bakery' },
  '🍣': { Icon: Flame,      tone: 'meat'    },
  '🥫': { Icon: HotDrink,   tone: 'pantry'  },
  '🎄': { Icon: Leaf,       tone: 'produce' },
  '🧳': { Icon: Suitcase3,  tone: 'neutral' },
  '📋': { Icon: Clipboard,  tone: 'neutral' },
};

/** i18n category key -> icon, used when the emoji is unknown but the name is seeded. */
const BY_CATEGORY_KEY: Record<string, IconSpec> = {
  'category.produce':      { Icon: Leaf,       tone: 'produce' },
  'category.dairy':        { Icon: Box,        tone: 'dairy'   },
  'category.meat':         { Icon: Flame,      tone: 'meat'    },
  'category.bakery':       { Icon: PizzaSlice2, tone: 'bakery' },
  'category.frozen':       { Icon: Box,        tone: 'pantry'  },
  'category.beverages':    { Icon: HotDrink,   tone: 'meat'    },
  'category.snacks':       { Icon: Cookie,     tone: 'bakery'  },
  'category.personalCare': { Icon: Heart,      tone: 'care'    },
  'category.cleaning':     { Icon: Sparkle3,   tone: 'house'   },
  'category.other':        { Icon: CartShopping, tone: 'neutral' },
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
  const glyph = Math.round(size * 0.43);

  return (
    <div
      className={`tile tile-${tone} ${className}`}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.34) }}
    >
      {spec
        ? <spec.Icon size={glyph} />
        : <span style={{ fontSize: Math.round(size * 0.44), lineHeight: 1 }}>{emoji || '🛒'}</span>}
    </div>
  );
}

/** Bare icon (no tile) for inline use in chips and section headers. */
export function CategoryGlyph({
  emoji, name, size = 15,
}: {
  emoji?: string | null;
  name?: string | null;
  size?: number;
}) {
  const spec = resolveIcon(emoji, name);
  if (!spec) return <span style={{ fontSize: size, lineHeight: 1 }}>{emoji || '🛒'}</span>;
  return <spec.Icon size={size} />;
}
