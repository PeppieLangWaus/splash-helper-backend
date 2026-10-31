import { randomBytes } from 'node:crypto';
import { Router, Request, Response } from 'express';
import { SimulatorScene } from '../models/SimulatorScene';
import { rateLimit } from '../middleware/rateLimit';
import { sceneLongUrl, shortenSceneLink } from '../services/sceneShortLink';

const router = Router();

const SLUG_RE = /^[A-Za-z0-9_-]{8}$/;
const SCENE_RE = /^[A-Za-z0-9_-]+$/;
const MAX_SCENE_LENGTH = 2_000_000;

async function generateUniqueSlug(): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = randomBytes(6).toString('base64url');
    const existing = await SimulatorScene.findOne({ slug }, { _id: 1 }).lean();
    if (!existing) return slug;
  }
  throw new Error('Failed to generate a unique simulator scene slug after 5 attempts');
}

const createLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30 });

/**
 * POST /simulator-scenes
 * Public, like gear loadout anonymous shares: stores an NPC walk simulator scene and returns its
 * id plus a short link. Scenes cannot be edited or deleted afterward.
 * Body: { scene: string } — the simulator's base64url scene encoding.
 */
router.post('/', createLimiter, async (req: Request, res: Response): Promise<void> => {
  const scene = (req.body as { scene?: unknown } | undefined)?.scene;
  if (typeof scene !== 'string' || !scene || scene.length > MAX_SCENE_LENGTH || !SCENE_RE.test(scene)) {
    res.status(400).json({ error: 'scene must be a base64url string of at most 2,000,000 characters' });
    return;
  }

  const slug = await generateUniqueSlug();
  await SimulatorScene.create({ slug, scene });
  res.status(201).json({ id: slug, url: await shortenSceneLink(slug), longUrl: sceneLongUrl(slug) });
});

/** GET /simulator-scenes/:id — public; returns `{ scene }`. */
router.get('/:id', async (req: Request, res: Response): Promise<void> => {
  if (!SLUG_RE.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid scene id' });
    return;
  }
  const stored = await SimulatorScene.findOne({ slug: req.params.id }, { scene: 1 }).lean();
  if (!stored) {
    res.status(404).json({ error: 'Scene not found' });
    return;
  }
  res.json({ scene: stored.scene });
});

export default router;
