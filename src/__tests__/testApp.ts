/**
 * Returns a fully configured Express app for Supertest, without starting the
 * HTTP server or connecting to MongoDB (tests connect/disconnect themselves).
 */
import express from 'express';
import cors from 'cors';
import splashersRouter from '../routes/splashers';
import sessionsRouter from '../routes/sessions';
import authRouter from '../routes/auth';
import adminRouter from '../routes/admin';
import communitiesRouter from '../routes/communities';
import communityBotRouter from '../routes/communityBot';
import chatChannelsRouter from '../routes/chatChannels';
import chatRelayRouter from '../routes/chatRelay';
import itemsRouter from '../routes/items';
import equipmentRouter from '../routes/equipment';
import gearLoadoutsRouter from '../routes/gearLoadouts';
import guideLoadoutsRouter from '../routes/guideLoadouts';
import linkPreviewRouter from '../routes/linkPreview';
import simulatorScenesRouter from '../routes/simulatorScenes';
import { notFoundLogger, invalidBodyLogger } from '../middleware/invalidRequestLogger';

export function createTestApp() {
  const app = express();
  // Mirrors app.ts so tests can simulate distinct anonymous voters via X-Forwarded-For
  // (see routes/splashers.ts vote endpoints).
  app.set('trust proxy', 1);
  app.use(cors());
  app.use(express.json({
    limit: '10mb',
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8').slice(0, 2000);
    },
  }));
  app.use('/api/splashers', splashersRouter);
  app.use('/api/sessions', sessionsRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/communities', communitiesRouter);
  app.use('/api/community-bot', communityBotRouter);
  app.use('/api/chat-channels', chatChannelsRouter);
  app.use('/api/chat-relay', chatRelayRouter);
  app.use('/api/items', itemsRouter);
  app.use('/api/equipment', equipmentRouter);
  app.use('/api/gear-loadouts', gearLoadoutsRouter);
  app.use('/api/guide-loadouts', guideLoadoutsRouter);
  app.use('/api/link-preview', linkPreviewRouter);
  app.use('/api/simulator-scenes', simulatorScenesRouter);
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.use(notFoundLogger);
  app.use(invalidBodyLogger);
  return app;
}
