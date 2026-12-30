import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { configureJsonBodyParser } from './json-body-parser.helper';

@Controller('api/v1')
class TestController {
  @Post('import')
  public import(@Body() body: { data: string }) {
    return { length: body.data.length };
  }

  @Post('other')
  public other() {
    return {};
  }
}

@Module({ controllers: [TestController] })
class TestModule {}

describe('configureJsonBodyParser', () => {
  let app: NestExpressApplication;
  let url: string;

  beforeAll(async () => {
    app = await NestFactory.create<NestExpressApplication>(TestModule, {
      logger: false
    });
    configureJsonBodyParser(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts an import larger than 10 MB', async () => {
    const data = 'a'.repeat(11 * 1024 * 1024);
    const response = await fetch(`${url}/api/v1/import?dryRun=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data })
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ length: data.length });
  });

  it('keeps the existing limit for other endpoints', async () => {
    const response = await fetch(`${url}/api/v1/other`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: 'a'.repeat(11 * 1024 * 1024) })
    });

    expect(response.status).toBe(413);
  });

  it('rejects imports larger than 25 MB', async () => {
    const response = await fetch(`${url}/api/v1/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: 'a'.repeat(26 * 1024 * 1024) })
    });

    expect(response.status).toBe(413);
  });
});
