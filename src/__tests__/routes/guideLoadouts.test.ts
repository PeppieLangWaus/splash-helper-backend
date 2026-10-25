import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { connectTestDB, disconnectTestDB, clearCollections } from '../testDb';
import { createTestApp } from '../testApp';
import { User } from '../../models/User';
import { GearLoadout } from '../../models/GearLoadout';
import { GuideLoadout } from '../../models/GuideLoadout';

const app = createTestApp();
const JWT_SECRET = 'test-jwt-secret';

function makeToken(username: string, isAdmin: boolean) {
  return jwt.sign({ sub: username, isAdmin, communityEligible: false }, JWT_SECRET, { expiresIn: '1h' });
}

const adminAuth = () => `Bearer ${makeToken('admin', true)}`;
const userAuth = () => `Bearer ${makeToken('alice', false)}`;

beforeAll(async () => {
  await connectTestDB();
});

afterAll(async () => {
  await disconnectTestDB();
});

async function createUser(username: string, isAdmin: boolean) {
  const passwordHash = await bcrypt.hash('password', 12);
  return User.create({ username, passwordHash, token: `token-${username}`, isAdmin, setupLinkUsed: true });
}

beforeEach(async () => {
  await clearCollections();
  await createUser('admin', true);
  await createUser('alice', false);
});

describe('GET /api/guide-loadouts/:guideKey', () => {
  it('serves the loadout assigned to the guide without auth', async () => {
    await GearLoadout.create({ slug: 'abcd1234', name: 'Splash gear', slots: { neck: 12002 } });
    await GuideLoadout.create({ guideKey: 'normal-knight', slug: 'abcd1234' });

    const res = await request(app).get('/api/guide-loadouts/normal-knight');

    expect(res.status).toBe(200);
    expect(res.body.loadout).toMatchObject({ slug: 'abcd1234', name: 'Splash gear', slots: { neck: 12002 } });
  });

  it('404s when nothing is assigned to the guide', async () => {
    const res = await request(app).get('/api/guide-loadouts/normal-knight');
    expect(res.status).toBe(404);
  });

  it('404s when the assigned loadout has since been deleted', async () => {
    await GuideLoadout.create({ guideKey: 'normal-knight', slug: 'abcd1234' });
    const res = await request(app).get('/api/guide-loadouts/normal-knight');
    expect(res.status).toBe(404);
  });

  it('400s on a malformed guide key', async () => {
    const res = await request(app).get('/api/guide-loadouts/Not_A_Key');
    expect(res.status).toBe(400);
  });
});

describe('GET /api/guide-loadouts', () => {
  it('requires an admin', async () => {
    expect((await request(app).get('/api/guide-loadouts')).status).toBe(401);
    const res = await request(app).get('/api/guide-loadouts').set('Authorization', userAuth());
    expect(res.status).toBe(403);
  });

  it('lists every assignment', async () => {
    await GuideLoadout.create({ guideKey: 'optimal-setup', slug: 'efgh5678' });
    await GuideLoadout.create({ guideKey: 'normal-knight', slug: 'abcd1234' });

    const res = await request(app).get('/api/guide-loadouts').set('Authorization', adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.guideLoadouts).toEqual([
      { guideKey: 'normal-knight', slug: 'abcd1234' },
      { guideKey: 'optimal-setup', slug: 'efgh5678' },
    ]);
  });
});

describe('PUT /api/guide-loadouts/:guideKey', () => {
  it('requires an admin', async () => {
    await GearLoadout.create({ slug: 'abcd1234', slots: {} });
    const res = await request(app)
      .put('/api/guide-loadouts/normal-knight')
      .set('Authorization', userAuth())
      .send({ slug: 'abcd1234' });
    expect(res.status).toBe(403);
  });

  it('assigns a loadout to the guide', async () => {
    await GearLoadout.create({ slug: 'abcd1234', slots: {} });

    const res = await request(app)
      .put('/api/guide-loadouts/normal-knight')
      .set('Authorization', adminAuth())
      .send({ slug: 'abcd1234' });

    expect(res.status).toBe(200);
    expect(await GuideLoadout.findOne({ guideKey: 'normal-knight' })).toMatchObject({ slug: 'abcd1234' });
  });

  it('replaces an existing assignment', async () => {
    await GearLoadout.create({ slug: 'abcd1234', slots: {} });
    await GearLoadout.create({ slug: 'efgh5678', slots: {} });
    await GuideLoadout.create({ guideKey: 'normal-knight', slug: 'abcd1234' });

    await request(app)
      .put('/api/guide-loadouts/normal-knight')
      .set('Authorization', adminAuth())
      .send({ slug: 'efgh5678' });

    expect(await GuideLoadout.countDocuments({ guideKey: 'normal-knight' })).toBe(1);
    expect(await GuideLoadout.findOne({ guideKey: 'normal-knight' })).toMatchObject({ slug: 'efgh5678' });
  });

  it('404s when the loadout does not exist', async () => {
    const res = await request(app)
      .put('/api/guide-loadouts/normal-knight')
      .set('Authorization', adminAuth())
      .send({ slug: 'abcd1234' });
    expect(res.status).toBe(404);
  });

  it('400s on a malformed slug', async () => {
    const res = await request(app)
      .put('/api/guide-loadouts/normal-knight')
      .set('Authorization', adminAuth())
      .send({ slug: { $ne: null } });
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/guide-loadouts/:guideKey', () => {
  it('requires an admin', async () => {
    const res = await request(app).delete('/api/guide-loadouts/normal-knight').set('Authorization', userAuth());
    expect(res.status).toBe(403);
  });

  it('removes the assignment', async () => {
    await GuideLoadout.create({ guideKey: 'normal-knight', slug: 'abcd1234' });

    const res = await request(app).delete('/api/guide-loadouts/normal-knight').set('Authorization', adminAuth());

    expect(res.status).toBe(200);
    expect(await GuideLoadout.countDocuments()).toBe(0);
  });

  it('404s when nothing is assigned', async () => {
    const res = await request(app).delete('/api/guide-loadouts/normal-knight').set('Authorization', adminAuth());
    expect(res.status).toBe(404);
  });
});
