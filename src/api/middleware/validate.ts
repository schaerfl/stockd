import { z, ZodSchema } from 'zod';

export async function parseBody<T>(req: Request, schema: ZodSchema<T>): Promise<{ data: T } | { error: Response }> {
  try {
    const raw = await req.json();
    const result = schema.safeParse(raw);
    if (!result.success) {
      return {
        error: Response.json(
          { error: 'Validation failed', details: result.error.flatten().fieldErrors },
          { status: 400 }
        ),
      };
    }
    return { data: result.data };
  } catch {
    return { error: Response.json({ error: 'Invalid JSON' }, { status: 400 }) };
  }
}

// Common schemas
export const registerSchema = z.object({
  username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9_\- ]+$/),
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const createListSchema = z.object({
  name: z.string().min(1).max(100),
  emoji: z.string().max(8).optional().default('🛒'),
  store: z.string().max(100).optional(),
  store_ids: z.array(z.string().uuid()).optional(),
  share_mode: z.enum(['household', 'selected']).optional().default('household'),
  member_ids: z.array(z.string().uuid()).optional(),
});

export const updateListSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  emoji: z.string().max(8).optional(),
  store: z.string().max(100).nullable().optional(),
  store_ids: z.array(z.string().uuid()).optional(),
  is_archived: z.boolean().optional(),
});

export const createStoreSchema = z.object({
  name: z.string().min(1).max(100),
});

export const addItemSchema = z.object({
  name: z.string().min(1).max(200),
  quantity: z.number().positive().max(99999).optional().default(1),
  unit: z.string().max(20).optional(),
  category_id: z.string().max(36).optional(),
  note: z.string().max(500).optional(),
  store_id: z.string().uuid().optional(),
  price: z.number().min(0).max(99999).optional().default(0),
});

export const updateItemSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  quantity: z.number().positive().max(99999).optional(),
  unit: z.string().max(20).nullable().optional(),
  category_id: z.string().max(36).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  store_id: z.string().uuid().nullable().optional(),
  price: z.number().min(0).max(99999).optional(),
  is_checked: z.boolean().optional(),
  sort_order: z.number().int().optional(),
});

// Full new order for a set of siblings (lists on Home, or the items of one
// category group). Position in the array becomes the row's sort_order.
export const reorderSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
});

export const createHouseholdSchema = z.object({
  name: z.string().min(1).max(100),
});

export const joinHouseholdSchema = z.object({
  invite_code: z.string().length(8),
});

export const totpVerifySchema = z.object({
  code: z.string().length(6).regex(/^\d+$/),
});

export const totpChallengeSchema = z.object({
  tempToken: z.string().uuid(),
  code: z.string().length(6).regex(/^\d+$/),
});

export const totpDisableSchema = z.object({
  password: z.string().min(1),
  code: z.string().length(6).regex(/^\d+$/),
});

export const createHistoryItemSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(500).optional(),
  category_id: z.string().max(36).optional(),
  quantity: z.number().positive().max(99999).optional().default(1),
  unit: z.string().max(20).optional(),
  store_id: z.string().uuid().optional(),
  price: z.number().min(0).max(99999).optional().default(0),
});

export const updateHistoryItemSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(500).nullable().optional(),
  category_id: z.string().max(36).nullable().optional(),
  quantity: z.number().min(0).max(99999).optional(),
  unit: z.string().max(20).nullable().optional(),
  store_id: z.string().uuid().nullable().optional(),
  price: z.number().min(0).max(99999).optional(),
});

export const createCategorySchema = z.object({
  name: z.string().min(1).max(50),
  emoji: z.string().min(1).max(8),
});

export const updateCategorySchema = z.object({
  name: z.string().min(1).max(50).optional(),
  emoji: z.string().min(1).max(8).optional(),
});

export const deleteAccountSchema = z.object({
  password: z.string().min(1),
});

export const updateProfileSchema = z.object({
  username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9_\- ]+$/).optional(),
  email: z.string().email().max(255).optional(),
});

export const changePasswordSchema = z.object({
  current_password: z.string().min(1),
  new_password: z.string().min(8).max(128),
});

export const forgotPasswordSchema = z.object({
  email: z.string().email(),
});

export const resetPasswordSchema = z.object({
  token: z.string().uuid(),
  new_password: z.string().min(8).max(128),
});

export const setupCategoriesSchema = z.object({
  categories: z.array(z.object({
    id: z.string().max(36),
    name: z.string().max(100),
  })).min(0).max(50),
});
