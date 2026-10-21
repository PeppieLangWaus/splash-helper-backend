import { Router, Request, Response } from 'express';
import { existsSync } from 'fs';
import path from 'path';
import { getItemPrices } from '../services/gePrices';

const router = Router();

// Populated by `npm run render-item-icons` (scripts/render-item-icons.ts) — a headless renderer
// (scripts/item-icons) reads a real OSRS cache and produces one {itemId}.png per named item,
// copied here and committed. See scripts/item-icons/README.md for what that pipeline does and why.
const ICONS_DIR = path.join(__dirname, '..', '..', 'data', 'item-icons');

// Populated by `npm run sync-equipment-data` alongside equipment.json — see that script.
const ITEM_LIST_PATH = path.join(__dirname, '..', '..', 'data', 'equipment', 'items.json');

// Comfortably above what any real gear loadout (11 slots) would ever need, just guards against
// abuse of the query param.
const MAX_PRICE_IDS = 50;

/**
 * GET /items
 * Public (no auth) — every item's id and name ({ items, sourceVersion }), for the gear picker's
 * inventory mode, where unlike equipment slots any item can be placed. Same caching reasoning as
 * routes/equipment.ts.
 */
router.get('/', (_req: Request, res: Response): void => {
  if (!existsSync(ITEM_LIST_PATH)) {
    res.status(503).json({ error: 'Item list not synced yet' });
    return;
  }

  res.set('Cache-Control', 'public, max-age=3600');
  res.type('json');
  res.sendFile(ITEM_LIST_PATH);
});

/**
 * GET /items/prices?ids=1,2,3
 * Public (no auth) — current Grand Exchange prices for a small set of item ids, used by the gear
 * picker to total a loadout's cost. Backed by services/gePrices.ts's own cached OSRS Wiki
 * snapshot, so this never calls out to the Wiki per-request.
 */
router.get('/prices', async (req: Request, res: Response): Promise<void> => {
  const raw = req.query.ids;
  if (typeof raw !== 'string' || raw.trim() === '') {
    res.status(400).json({ error: 'ids query param is required' });
    return;
  }

  const parts = raw.split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > MAX_PRICE_IDS) {
    res.status(400).json({ error: `ids must contain between 1 and ${MAX_PRICE_IDS} item ids` });
    return;
  }
  if (!parts.every((part) => /^\d+$/.test(part))) {
    res.status(400).json({ error: 'ids must be a comma-separated list of numeric item ids' });
    return;
  }

  const ids = [...new Set(parts.map(Number))];
  const prices = await getItemPrices(ids);
  // Matches services/gePrices.ts's own refresh interval — no point telling clients to hold a
  // response longer than the data behind it is guaranteed fresh for.
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ prices });
});

/**
 * GET /items/:id/icon
 * Public (no auth) — item icons are non-sensitive public game data, same reasoning as
 * routes/chatChannels.ts. Consumers (the frontend chatbox) resolve an item ID out of a chat
 * message themselves (e.g. the `!log` command's `<img=N>` tags) and fetch its icon here; the
 * backend does no text parsing of its own.
 */
router.get('/:id/icon', (req: Request, res: Response): void => {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) {
    res.status(400).json({ error: 'invalid item id' });
    return;
  }

  const filePath = path.join(ICONS_DIR, `${id}.png`);
  if (!existsSync(filePath)) {
    res.status(404).json({ error: 'not found' });
    return;
  }

  // Icons are keyed by item ID within one rendered cache version and never change in place — a
  // re-render always overwrites the file wholesale rather than mutating it — so this is as
  // immutable as the rank icon URLs already hotlinked elsewhere.
  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  res.type('png');
  res.sendFile(filePath);
});

export default router;
