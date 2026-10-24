import { randomBytes } from 'node:crypto';
import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimit';
import { GearLoadout, IGearLoadoutSlots } from '../models/GearLoadout';
import { User } from '../models/User';

const SLOT_KEYS = ['head', 'cape', 'neck', 'weapon', 'body', 'shield', 'legs', 'hands', 'feet', 'ring', 'ammo'] as const;
type SlotKey = (typeof SLOT_KEYS)[number];

const INVENTORY_SLOT_COUNT = 28;
const MAX_ITEM_QUANTITY = 2_147_483_647;

const SLUG_RE = /^[A-Za-z0-9_-]{8}$/;

/**
 * Validates a request body's `name`/`slots`/`inventory` fields, rejecting anything that doesn't match the
 * expected shape exactly rather than coercing or dropping bad input silently. This is the main
 * defense against both abusive anonymous payloads and NoSQL operator-injection attempts (an
 * object like `{ "$ne": null }` fails these `typeof`/`Number.isInteger` checks and is rejected
 * with a 400 well before it could reach a Mongoose query or `.save()` call) — every field that
 * ends up on the document is rebuilt field-by-field here, never assigned from the raw body.
 */
function parseLoadoutBody(
  body: unknown,
): {
  name?: string;
  slots?: IGearLoadoutSlots;
  inventory?: (number | null)[];
  inventoryQuantities?: number[];
} | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const { name, slots, inventory, inventoryQuantities } = body as {
    name?: unknown;
    slots?: unknown;
    inventory?: unknown;
    inventoryQuantities?: unknown;
  };

  let parsedName: string | undefined;
  if (name !== undefined) {
    if (typeof name !== 'string') return null;
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed.length > 100) return null;
    parsedName = trimmed;
  }

  let parsedSlots: IGearLoadoutSlots | undefined;
  if (slots !== undefined) {
    if (typeof slots !== 'object' || slots === null || Array.isArray(slots)) return null;
    const rawSlots = slots as Record<string, unknown>;
    for (const key of Object.keys(rawSlots)) {
      if (!SLOT_KEYS.includes(key as SlotKey)) return null;
    }
    parsedSlots = {};
    for (const key of SLOT_KEYS) {
      const value = rawSlots[key];
      if (value === undefined) continue;
      if (!Number.isInteger(value) || (value as number) <= 0) return null;
      parsedSlots[key] = value as number;
    }
  }

  let parsedInventory: (number | null)[] | undefined;
  if (inventory !== undefined) {
    if (!Array.isArray(inventory) || inventory.length !== INVENTORY_SLOT_COUNT) return null;
    parsedInventory = [];
    for (const itemId of inventory) {
      if (itemId !== null && (!Number.isInteger(itemId) || (itemId as number) <= 0)) return null;
      parsedInventory.push(itemId as number | null);
    }
  }

  let parsedQuantities: number[] | undefined;
  if (inventoryQuantities !== undefined) {
    if (!Array.isArray(inventoryQuantities) || inventoryQuantities.length !== INVENTORY_SLOT_COUNT) return null;
    parsedQuantities = [];
    for (const quantity of inventoryQuantities) {
      if (!Number.isInteger(quantity) || (quantity as number) <= 0 || (quantity as number) > MAX_ITEM_QUANTITY) return null;
      parsedQuantities.push(quantity as number);
    }
  }

  return { name: parsedName, slots: parsedSlots, inventory: parsedInventory, inventoryQuantities: parsedQuantities };
}

async function generateUniqueSlug(): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const slug = randomBytes(6).toString('base64url');
    const existing = await GearLoadout.findOne({ slug }, { _id: 1 }).lean();
    if (!existing) return slug;
  }
  throw new Error('Failed to generate a unique gear loadout slug after 5 attempts');
}

const router = Router();

/**
 * POST /gear-loadouts
 * Authenticated — creates a new loadout owned by the requester. Body: { name?, slots?, inventory?, inventoryQuantities? }.
 */
router.post('/', requireAuth, async (req: Request, res: Response): Promise<void> => {
  const parsed = parseLoadoutBody(req.body);
  if (!parsed) {
    res.status(400).json({ error: 'Invalid loadout body' });
    return;
  }

  const user = await User.findOne({ username: req.user!.sub }, { _id: 1, username: 1 }).lean();
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const slug = await generateUniqueSlug();
  const loadout = await GearLoadout.create({
    slug,
    userId: user._id,
    username: user.username,
    name: parsed.name,
    slots: parsed.slots ?? {},
    inventory: parsed.inventory,
    inventoryQuantities: parsed.inventoryQuantities,
  });

  res.status(201).json({ loadout });
});

/**
 * GET /gear-loadouts/mine
 * Authenticated — lists the requester's own saved loadouts, newest first.
 */
router.get('/mine', requireAuth, async (req: Request, res: Response): Promise<void> => {
  const user = await User.findOne({ username: req.user!.sub }, { _id: 1 }).lean();
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const loadouts = await GearLoadout.find({ userId: user._id }).sort({ updatedAt: -1 }).lean();
  res.json({ loadouts });
});

const shareLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });

/**
 * POST /gear-loadouts/share
 * Public, rate-limited (20 / 15min / IP) — creates an ownerless loadout for anonymous sharing.
 * Body: { name?, slots?, inventory?, inventoryQuantities? }, same validation as the authenticated create. Returns only the slug;
 * an anonymous creator has no credential beyond it (same trust model as an unlisted paste), and
 * there is no way to edit or delete an anonymous share afterward — an accepted, intentional
 * scope limit, not an oversight.
 */
router.post('/share', shareLimiter, async (req: Request, res: Response): Promise<void> => {
  const parsed = parseLoadoutBody(req.body);
  if (!parsed) {
    res.status(400).json({ error: 'Invalid loadout body' });
    return;
  }

  const slug = await generateUniqueSlug();
  await GearLoadout.create({
    slug,
    name: parsed.name,
    slots: parsed.slots ?? {},
    inventory: parsed.inventory,
    inventoryQuantities: parsed.inventoryQuantities,
  });

  res.status(201).json({ slug });
});

/**
 * GET /gear-loadouts/:slug
 * Public — serves a loadout by its share slug, whether it was created via the authenticated
 * save endpoint or the anonymous share endpoint. Both look identical from here.
 */
router.get('/:slug', async (req: Request, res: Response): Promise<void> => {
  if (!SLUG_RE.test(req.params.slug)) {
    res.status(400).json({ error: 'Invalid slug' });
    return;
  }

  const loadout = await GearLoadout.findOne({ slug: req.params.slug }).lean();
  if (!loadout) {
    res.status(404).json({ error: 'Loadout not found' });
    return;
  }

  res.json({ loadout });
});

/**
 * PUT /gear-loadouts/:slug
 * Authenticated — updates a loadout the requester owns. Body: { name?, slots?, inventory?, inventoryQuantities? }. `slots`, if
 * provided, replaces the stored slots wholesale rather than merging per-key — the frontend
 * always holds and resends its complete current state, so a partial-merge semantic would just
 * be surprising here (e.g. it would offer no way to clear a slot).
 */
router.put('/:slug', requireAuth, async (req: Request, res: Response): Promise<void> => {
  if (!SLUG_RE.test(req.params.slug)) {
    res.status(400).json({ error: 'Invalid slug' });
    return;
  }

  const parsed = parseLoadoutBody(req.body);
  if (!parsed) {
    res.status(400).json({ error: 'Invalid loadout body' });
    return;
  }

  const loadout = await GearLoadout.findOne({ slug: req.params.slug });
  if (!loadout) {
    res.status(404).json({ error: 'Loadout not found' });
    return;
  }

  const user = await User.findOne({ username: req.user!.sub }, { _id: 1 }).lean();
  if (!user || !loadout.userId || !loadout.userId.equals(user._id)) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }

  if (parsed.name !== undefined) loadout.name = parsed.name;
  if (parsed.slots !== undefined) loadout.slots = parsed.slots;
  if (parsed.inventory !== undefined) loadout.inventory = parsed.inventory;
  if (parsed.inventoryQuantities !== undefined) loadout.inventoryQuantities = parsed.inventoryQuantities;
  await loadout.save();

  res.json({ loadout });
});

/**
 * DELETE /gear-loadouts/:slug
 * Authenticated — deletes a loadout the requester owns. Same ownership check as PUT.
 */
router.delete('/:slug', requireAuth, async (req: Request, res: Response): Promise<void> => {
  if (!SLUG_RE.test(req.params.slug)) {
    res.status(400).json({ error: 'Invalid slug' });
    return;
  }

  const loadout = await GearLoadout.findOne({ slug: req.params.slug }, { userId: 1 }).lean();
  if (!loadout) {
    res.status(404).json({ error: 'Loadout not found' });
    return;
  }

  const user = await User.findOne({ username: req.user!.sub }, { _id: 1 }).lean();
  if (!user || !loadout.userId || !loadout.userId.equals(user._id)) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }

  await GearLoadout.deleteOne({ _id: loadout._id });
  res.json({ message: 'Loadout deleted' });
});

export default router;
