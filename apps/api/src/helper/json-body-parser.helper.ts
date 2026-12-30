import type { NestExpressApplication } from '@nestjs/platform-express';
import { json } from 'express';

export function configureJsonBodyParser(app: NestExpressApplication) {
  app.use('/api/v1/import', json({ limit: '25mb' }));
  app.useBodyParser('json', { limit: '10mb' });
}
