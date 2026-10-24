import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { connectTestDB, disconnectTestDB, clearCollections } from '../testDb';
import { createTestApp } from '../testApp';
import { User } from '../../models/User';

const app = createTestApp();
const JWT_SECRET = 'test-jwt-secret';

function makeToken(username: string) {
  return jwt.sign({ sub: username, isAdmin: false, communityEligible: false }, JWT_SECRET, { expiresIn: '1h' });
}

async function createUser(username: string) {
  const hash = await bcrypt.hash('password', 12);
  return User.create({
    username,
    passwordHash: hash,
    token: `token-${username}`,
    isAdmin: false,
    setupLinkUsed: true,
    communityEligible: false,
  });
}

beforeAll(async () => {
  await connectTestDB();
});

afterAll(async () => {
  await disconnectTestDB();
});

beforeEach(async () => {
  await clearCollections();
});

describe('POST /api/gear-loadouts', () => {
  it('requires auth', async () => {
    const res = await request(app).post('/api/gear-loadouts').send({ slots: { neck: 12002 } });
    expect(res.status).toBe(401);
  });

  it('creates a loadout owned by the requester', async () => {
    await createUser('alice');
    const res = await request(app)
      .post('/api/gear-loadouts')
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ name: 'Splash gear', slots: { neck: 12002, weapon: 3053 } });

    expect(res.status).toBe(201);
    expect(res.body.loadout).toMatchObject({
      username: 'alice',
      name: 'Splash gear',
      slots: { neck: 12002, weapon: 3053 },
    });
    expect(res.body.loadout.slug).toMatch(/^[A-Za-z0-9_-]{8}$/);
  });

  it('400s on an unknown slot key', async () => {
    await createUser('alice');
    const res = await request(app)
      .post('/api/gear-loadouts')
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ slots: { notASlot: 123 } });
    expect(res.status).toBe(400);
  });

  it('400s on a non-integer slot value', async () => {
    await createUser('alice');
    const res = await request(app)
      .post('/api/gear-loadouts')
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ slots: { head: 'sword' } });
    expect(res.status).toBe(400);
  });

  it('400s on a NoSQL-operator-shaped field instead of passing it through', async () => {
    await createUser('alice');
    const res = await request(app)
      .post('/api/gear-loadouts')
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ name: { $ne: null } });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/gear-loadouts/mine', () => {
  it('requires auth', async () => {
    const res = await request(app).get('/api/gear-loadouts/mine');
    expect(res.status).toBe(401);
  });

  it('lists only the requester’s own loadouts', async () => {
    await createUser('alice');
    await createUser('bob');
    await request(app).post('/api/gear-loadouts').set('Authorization', `Bearer ${makeToken('alice')}`).send({ name: 'A1' });
    await request(app).post('/api/gear-loadouts').set('Authorization', `Bearer ${makeToken('bob')}`).send({ name: 'B1' });

    const res = await request(app).get('/api/gear-loadouts/mine').set('Authorization', `Bearer ${makeToken('alice')}`);
    expect(res.status).toBe(200);
    expect(res.body.loadouts).toHaveLength(1);
    expect(res.body.loadouts[0].name).toBe('A1');
  });
});

describe('gear loadout inventory', () => {
  const inventory = [4151, null, ...Array.from({ length: 26 }, () => null)];

  it('stores and serves an inventory with empty slots', async () => {
    await createUser('alice');
    const create = await request(app)
      .post('/api/gear-loadouts')
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ slots: { neck: 12002 }, inventory });
    expect(create.status).toBe(201);

    const res = await request(app).get(`/api/gear-loadouts/${create.body.loadout.slug}`);
    expect(res.body.loadout.inventory).toEqual(inventory);
  });

  it('stores an inventory on an anonymous share', async () => {
    const share = await request(app).post('/api/gear-loadouts/share').send({ inventory });
    expect(share.status).toBe(201);

    const res = await request(app).get(`/api/gear-loadouts/${share.body.slug}`);
    expect(res.body.loadout.inventory).toEqual(inventory);
  });

  it('replaces the inventory on update', async () => {
    await createUser('alice');
    const auth = { Authorization: `Bearer ${makeToken('alice')}` };
    const create = await request(app).post('/api/gear-loadouts').set(auth).send({ inventory });
    const nextInventory = [995, ...inventory.slice(1)];

    const res = await request(app)
      .put(`/api/gear-loadouts/${create.body.loadout.slug}`)
      .set(auth)
      .send({ inventory: nextInventory });
    expect(res.status).toBe(200);
    expect(res.body.loadout.inventory).toEqual(nextInventory);
  });

  it.each([
    ['wrong length', [1, 2, 3]],
    ['non-integer entry', [...inventory.slice(1), 'sword']],
    ['non-positive entry', [...inventory.slice(1), 0]],
    ['non-array', { $ne: null }],
  ])('400s on an inventory with %s', async (_label, badInventory) => {
    const res = await request(app).post('/api/gear-loadouts/share').send({ inventory: badInventory });
    expect(res.status).toBe(400);
  });
});

describe('gear loadout inventory quantities', () => {
  const inventory = [995, 4151, ...Array.from({ length: 26 }, () => null)];
  const inventoryQuantities = [25_000_000, ...Array.from({ length: 27 }, () => 1)];

  it('stores and serves per-slot quantities', async () => {
    const share = await request(app).post('/api/gear-loadouts/share').send({ inventory, inventoryQuantities });
    expect(share.status).toBe(201);

    const res = await request(app).get(`/api/gear-loadouts/${share.body.slug}`);
    expect(res.body.loadout.inventoryQuantities).toEqual(inventoryQuantities);
  });

  it('replaces the quantities on update', async () => {
    await createUser('alice');
    const auth = { Authorization: `Bearer ${makeToken('alice')}` };
    const create = await request(app).post('/api/gear-loadouts').set(auth).send({ inventory, inventoryQuantities });
    const nextQuantities = [100, ...inventoryQuantities.slice(1)];

    const res = await request(app)
      .put(`/api/gear-loadouts/${create.body.loadout.slug}`)
      .set(auth)
      .send({ inventoryQuantities: nextQuantities });
    expect(res.status).toBe(200);
    expect(res.body.loadout.inventoryQuantities).toEqual(nextQuantities);
  });

  it.each([
    ['wrong length', [1, 2, 3]],
    ['non-integer entry', [...inventoryQuantities.slice(1), 1.5]],
    ['zero entry', [...inventoryQuantities.slice(1), 0]],
    ['entry above the game maximum', [...inventoryQuantities.slice(1), 2_147_483_648]],
    ['non-array', { $ne: null }],
  ])('400s on quantities with %s', async (_label, badQuantities) => {
    const res = await request(app)
      .post('/api/gear-loadouts/share')
      .send({ inventory, inventoryQuantities: badQuantities });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/gear-loadouts/:slug', () => {
  it('404s for an unknown slug', async () => {
    const res = await request(app).get('/api/gear-loadouts/aaaaaaaa');
    expect(res.status).toBe(404);
  });

  it('400s for a malformed slug', async () => {
    const res = await request(app).get('/api/gear-loadouts/not a slug!!');
    expect(res.status).toBe(400);
  });

  it('serves a saved loadout with no auth required', async () => {
    await createUser('alice');
    const create = await request(app)
      .post('/api/gear-loadouts')
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ name: 'Splash gear', slots: { neck: 12002 } });

    const res = await request(app).get(`/api/gear-loadouts/${create.body.loadout.slug}`);
    expect(res.status).toBe(200);
    expect(res.body.loadout.name).toBe('Splash gear');
  });
});

describe('PUT /api/gear-loadouts/:slug', () => {
  it('requires auth', async () => {
    const res = await request(app).put('/api/gear-loadouts/aaaaaaaa').send({ name: 'x' });
    expect(res.status).toBe(401);
  });

  it('404s for an unknown slug', async () => {
    await createUser('alice');
    const res = await request(app)
      .put('/api/gear-loadouts/aaaaaaaa')
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ name: 'x' });
    expect(res.status).toBe(404);
  });

  it('403s when the requester does not own the loadout', async () => {
    await createUser('alice');
    await createUser('bob');
    const create = await request(app)
      .post('/api/gear-loadouts')
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ name: 'A1' });

    const res = await request(app)
      .put(`/api/gear-loadouts/${create.body.loadout.slug}`)
      .set('Authorization', `Bearer ${makeToken('bob')}`)
      .send({ name: 'hijacked' });
    expect(res.status).toBe(403);
  });

  it('403s on an anonymously-shared loadout (no owner to match)', async () => {
    await createUser('alice');
    const share = await request(app).post('/api/gear-loadouts/share').send({ name: 'Anon' });

    const res = await request(app)
      .put(`/api/gear-loadouts/${share.body.slug}`)
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ name: 'taken over' });
    expect(res.status).toBe(403);
  });

  it('updates the owner’s loadout in place, replacing slots wholesale', async () => {
    await createUser('alice');
    const create = await request(app)
      .post('/api/gear-loadouts')
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ name: 'A1', slots: { neck: 12002, weapon: 3053 } });

    const res = await request(app)
      .put(`/api/gear-loadouts/${create.body.loadout.slug}`)
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ name: 'A1 updated', slots: { neck: 12002 } });

    expect(res.status).toBe(200);
    expect(res.body.loadout.name).toBe('A1 updated');
    expect(res.body.loadout.slots).toEqual({ neck: 12002 });
    expect(res.body.loadout.slug).toBe(create.body.loadout.slug);
  });
});

describe('DELETE /api/gear-loadouts/:slug', () => {
  it('requires auth', async () => {
    const res = await request(app).delete('/api/gear-loadouts/aaaaaaaa');
    expect(res.status).toBe(401);
  });

  it('403s when the requester does not own the loadout', async () => {
    await createUser('alice');
    await createUser('bob');
    const create = await request(app)
      .post('/api/gear-loadouts')
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ name: 'A1' });

    const res = await request(app)
      .delete(`/api/gear-loadouts/${create.body.loadout.slug}`)
      .set('Authorization', `Bearer ${makeToken('bob')}`);
    expect(res.status).toBe(403);
  });

  it('deletes the owner’s loadout', async () => {
    await createUser('alice');
    const create = await request(app)
      .post('/api/gear-loadouts')
      .set('Authorization', `Bearer ${makeToken('alice')}`)
      .send({ name: 'A1' });

    const del = await request(app)
      .delete(`/api/gear-loadouts/${create.body.loadout.slug}`)
      .set('Authorization', `Bearer ${makeToken('alice')}`);
    expect(del.status).toBe(200);

    const get = await request(app).get(`/api/gear-loadouts/${create.body.loadout.slug}`);
    expect(get.status).toBe(404);
  });
});

describe('POST /api/gear-loadouts/share', () => {
  // The share rate limiter keys per-IP for the lifetime of the test app/module (see
  // middleware/rateLimit.ts), which persists across `it` blocks in this file — each test here
  // sets a distinct CF-Connecting-IP so they don't share a rate-limit bucket with each other.
  it('works without auth and returns only a slug', async () => {
    const res = await request(app)
      .post('/api/gear-loadouts/share')
      .set('CF-Connecting-IP', '10.0.0.1')
      .send({ name: 'Anon share', slots: { neck: 12002 } });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ slug: expect.stringMatching(/^[A-Za-z0-9_-]{8}$/) });

    const fetched = await request(app).get(`/api/gear-loadouts/${res.body.slug}`);
    expect(fetched.body.loadout).toMatchObject({ name: 'Anon share', slots: { neck: 12002 } });
    expect(fetched.body.loadout.userId).toBeUndefined();
  });

  it('is rate-limited past 20 requests in the window', async () => {
    for (let i = 0; i < 20; i += 1) {
      const res = await request(app).post('/api/gear-loadouts/share').set('CF-Connecting-IP', '10.0.0.2').send({});
      expect(res.status).toBe(201);
    }
    const blocked = await request(app).post('/api/gear-loadouts/share').set('CF-Connecting-IP', '10.0.0.2').send({});
    expect(blocked.status).toBe(429);
  });
});
