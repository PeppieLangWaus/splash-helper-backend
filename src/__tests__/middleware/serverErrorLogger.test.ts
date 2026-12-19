import express from 'express';
import request from 'supertest';
import { serverErrorLogger } from '../../middleware/serverErrorLogger';

it('logs 5xx responses without the query string, and nothing else', async () => {
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  const app = express();
  app.use(serverErrorLogger);
  app.get('/ok', (_req, res) => res.sendStatus(404));
  app.get('/boom', (_req, res) => res.sendStatus(500));

  await request(app).get('/ok').expect(404);
  await request(app).get('/boom?token=secret').expect(500);

  expect(errorSpy.mock.calls.map(([, line]) => line)).toEqual(['HTTP 500 GET /boom']);
  errorSpy.mockRestore();
});
