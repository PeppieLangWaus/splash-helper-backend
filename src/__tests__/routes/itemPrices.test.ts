import request from 'supertest';

import { getItemPrices } from '../../services/gePrices';
import { createTestApp } from '../testApp';

jest.mock('../../services/gePrices', () => ({
  getItemPrices: jest.fn(),
}));

const app = createTestApp();
const mockGetItemPrices = getItemPrices as jest.MockedFunction<typeof getItemPrices>;

beforeEach(() => {
  mockGetItemPrices.mockReset();
});

describe('GET /api/items/prices', () => {
  it('returns prices for a comma-separated list of ids', async () => {
    mockGetItemPrices.mockResolvedValue({ 1: 100, 2: null });

    const res = await request(app).get('/api/items/prices?ids=1,2');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ prices: { '1': 100, '2': null } });
    expect(mockGetItemPrices).toHaveBeenCalledWith([1, 2]);
  });

  it('de-duplicates ids before looking them up', async () => {
    mockGetItemPrices.mockResolvedValue({ 1: 100 });

    const res = await request(app).get('/api/items/prices?ids=1,1,1');

    expect(res.status).toBe(200);
    expect(mockGetItemPrices).toHaveBeenCalledWith([1]);
  });

  it('400s when ids is missing', async () => {
    const res = await request(app).get('/api/items/prices');
    expect(res.status).toBe(400);
    expect(mockGetItemPrices).not.toHaveBeenCalled();
  });

  it('400s when ids contains a non-numeric entry', async () => {
    const res = await request(app).get('/api/items/prices?ids=1,abc');
    expect(res.status).toBe(400);
    expect(mockGetItemPrices).not.toHaveBeenCalled();
  });

  it('400s when ids exceeds the max count', async () => {
    const ids = Array.from({ length: 51 }, (_, i) => i + 1).join(',');
    const res = await request(app).get(`/api/items/prices?ids=${ids}`);
    expect(res.status).toBe(400);
    expect(mockGetItemPrices).not.toHaveBeenCalled();
  });
});
