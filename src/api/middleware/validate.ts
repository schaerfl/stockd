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
  username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9_-]+$/),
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
  share_mode: z.enum(['household', 'selected']).optional().default('household'),
  member_ids: z.array(z.string().uuid()).optional(),
});

export const updateListSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  emoji: z.string().max(8).optional(),
  store: z.string().max(100).nullable().optional(),
  is_archived: z.boolean().optional(),
});

export const addItemSchema = z.object({
  name: z.string().min(1).max(200),
  quantity: z.number().positive().max(99999).optional().default(1),
  unit: z.string().max(20).optional(),
  category_id: z.string().max(36).optional(),
  note: z.string().max(500).optional(),
});

export const updateItemSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  quantity: z.number().positive().max(99999).optional(),
  unit: z.string().max(20).nullable().optional(),
  category_id: z.string().max(36).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  is_checked: z.boolean().optional(),
  sort_order: z.number().int().optional(),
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
