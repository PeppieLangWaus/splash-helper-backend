import { Router, Request, Response } from 'express';
import { requireAdmin } from '../middleware/auth';
import { GearLoadout } from '../models/GearLoadout';
import { GuideLoadout } from '../models/GuideLoadout';

const GUIDE_KEY_RE = /^[a-z0-9-]{1,50}$/;
const SLUG_RE = /^[A-Za-z0-9_-]{8}$/;

const router = Router();

/**
 * GET /guide-loadouts
 * Admin — lists every guide-to-loadout assignment, so the gear picker can show which guide a
 * loadout is currently assigned to.
 */
router.get('/', requireAdmin, async (_req: Request, res: Response): Promise<void> => {
  const guideLoadouts = await GuideLoadout.find({}, { guideKey: 1, slug: 1, _id: 0 }).sort({ guideKey: 1 }).lean();
  res.json({ guideLoadouts });
});

/**
 * GET /guide-loadouts/:guideKey
 * Public — serves the loadout assigned to a guide, so guide pages never hardcode a slug.
 */
router.get('/:guideKey', async (req: Request, res: Response): Promise<void> => {
  if (!GUIDE_KEY_RE.test(req.params.guideKey)) {
    res.status(400).json({ error: 'Invalid guide key' });
    return;
  }

  const assignment = await GuideLoadout.findOne({ guideKey: req.params.guideKey }, { slug: 1 }).lean();
  const loadout = assignment ? await GearLoadout.findOne({ slug: assignment.slug }).lean() : null;
  if (!loadout) {
    res.status(404).json({ error: 'No setup has been assigned to this guide yet' });
    return;
  }

  res.json({ loadout });
});

/**
 * PUT /guide-loadouts/:guideKey
 * Admin — assigns an existing loadout (by slug) to a guide, replacing any previous assignment.
 * Body: { slug }.
 */
router.put('/:guideKey', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  if (!GUIDE_KEY_RE.test(req.params.guideKey)) {
    res.status(400).json({ error: 'Invalid guide key' });
    return;
  }

  const slug: unknown = req.body?.slug;
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    res.status(400).json({ error: 'Invalid slug' });
    return;
  }

  const loadout = await GearLoadout.findOne({ slug }, { _id: 1 }).lean();
  if (!loadout) {
    res.status(404).json({ error: 'Loadout not found' });
    return;
  }

  await GuideLoadout.updateOne({ guideKey: req.params.guideKey }, { $set: { slug } }, { upsert: true });
  res.json({ guideKey: req.params.guideKey, slug });
});

/**
 * DELETE /guide-loadouts/:guideKey
 * Admin — removes a guide's assignment; the guide shows its "not assigned yet" state afterwards.
 */
router.delete('/:guideKey', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  if (!GUIDE_KEY_RE.test(req.params.guideKey)) {
    res.status(400).json({ error: 'Invalid guide key' });
    return;
  }

  const result = await GuideLoadout.deleteOne({ guideKey: req.params.guideKey });
  if (result.deletedCount === 0) {
    res.status(404).json({ error: 'No loadout is assigned to this guide' });
    return;
  }

  res.json({ message: 'Guide loadout unassigned' });
});

export default router;
