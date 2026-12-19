import { Request, Response, NextFunction } from 'express';
import { logError } from '../utils/logger';

/** Logs every 5xx, including ones a route sends without logging; the Axiom error monitor matches
 *  on this line. The query string is left out because it can carry tokens. */
export function serverErrorLogger(req: Request, res: Response, next: NextFunction): void {
  res.on('finish', () => {
    if (res.statusCode >= 500) {
      logError(`HTTP ${res.statusCode} ${req.method} ${req.originalUrl.split('?')[0]}`);
    }
  });
  next();
}
