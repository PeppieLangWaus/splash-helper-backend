import { Router, Request, Response } from 'express';
import { existsSync } from 'fs';
import path from 'path';

const router = Router();

// Populated by `npm run sync-equipment-data` (scripts/sync-equipment-data.ts) — see that script
// for where the data comes from. Committed to git (data/equipment/ is the one exception to
// data/ being gitignored — see .gitignore), unlike data/item-icons/ which is rendered at Docker
// build time.
const EQUIPMENT_PATH = path.join(__dirname, '..', '..', 'data', 'equipment', 'equipment.json');

/**
 * GET /equipment
 * Public (no auth) — the full synced equipment dataset ({ items, sourceVersion }), for the gear
 * picker to compute bonuses/splash-safety entirely client-side. Not `immutable` like
 * items.ts's per-id icon route: unlike icons (one file per id, only ever overwritten wholesale),
 * this is a single file whose *entire contents* change on every resync, so an aggressively long
 * cache could keep serving stale splash-safety data for a while after a game update. A 1-hour
 * cache is a reasonable middle ground given real OSRS updates land at most weekly.
 */
router.get('/', (_req: Request, res: Response): void => {
  if (!existsSync(EQUIPMENT_PATH)) {
    res.status(503).json({ error: 'Equipment data not synced yet' });
    return;
  }

  res.set('Cache-Control', 'public, max-age=3600');
  res.type('json');
  res.sendFile(EQUIPMENT_PATH);
});

export default router;
