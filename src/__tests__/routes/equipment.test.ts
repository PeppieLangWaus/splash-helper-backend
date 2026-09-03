import request from 'supertest';
import { createTestApp } from '../testApp';

const app = createTestApp();

// data/equipment/equipment.json is committed (see .gitignore's negation and
// scripts/sync-equipment-data.ts) rather than gitignored like data/item-icons/, so — unlike
// items.test.ts — this asserts against the real synced dataset instead of a throwaway fixture.
describe('GET /api/equipment', () => {
  it('serves the synced equipment dataset', async () => {
    const res = await request(app).get('/api/equipment');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['cache-control']).toBe('public, max-age=3600');
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(res.body.items.length).toBeGreaterThan(1000);
    expect(typeof res.body.sourceVersion).toBe('string');

    const item = res.body.items[0];
    expect(typeof item.id).toBe('number');
    expect(typeof item.name).toBe('string');
    expect(typeof item.slot).toBe('string');
    expect(typeof item.isTwoHanded).toBe('boolean');
    expect(typeof item.bonuses.magicAttack).toBe('number');
  });

  it('includes the Occult necklace with the expected bonuses', async () => {
    const res = await request(app).get('/api/equipment');
    const occult = res.body.items.find((i: { id: number }) => i.id === 12002);
    expect(occult).toMatchObject({
      name: 'Occult necklace',
      slot: 'neck',
      isTwoHanded: false,
      bonuses: expect.objectContaining({ magicAttack: 12, magicDamage: 5, prayer: 2 }),
    });
  });
});
