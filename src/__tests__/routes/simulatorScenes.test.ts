const fetchMock = jest.fn();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(global as any).fetch = fetchMock;

import request from 'supertest';
import { connectTestDB, disconnectTestDB, clearCollections } from '../testDb';
import { createTestApp } from '../testApp';

const app = createTestApp();

beforeAll(async () => {
  await connectTestDB();
});

afterAll(async () => {
  await disconnectTestDB();
});

beforeEach(async () => {
  await clearCollections();
  fetchMock.mockReset();
});

describe('simulator scenes', () => {
  it('stores a scene and serves it back by id, with the plain URL when no shortener is configured', async () => {
    const created = await request(app).post('/api/simulator-scenes').send({ scene: 'AgEBAQ_-' });
    expect(created.status).toBe(201);
    expect(created.body.id).toMatch(/^[A-Za-z0-9_-]{8}$/);
    expect(created.body.url).toBe(`http://localhost:5173/tools/npc-walk?scene=${created.body.id}`);

    const fetched = await request(app).get(`/api/simulator-scenes/${created.body.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body).toEqual({ scene: 'AgEBAQ_-' });
  });

  it.each([{}, { scene: '' }, { scene: 12 }, { scene: 'has spaces' }, { scene: 'a'.repeat(2_000_001) }])('rejects %j', async (body) => {
    const res = await request(app).post('/api/simulator-scenes').send(body);
    expect(res.status).toBe(400);
  });

  it('404s an unknown id and 400s a malformed one', async () => {
    expect((await request(app).get('/api/simulator-scenes/AAAAAAAA')).status).toBe(404);
    expect((await request(app).get('/api/simulator-scenes/nope')).status).toBe(400);
  });
});
