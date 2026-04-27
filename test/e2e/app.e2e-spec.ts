import { Test } from '@nestjs/testing';
import { INestApplication, Global, Module } from '@nestjs/common';
import request from 'supertest';
import { ConfigModule } from '@nestjs/config';
import { HealthModule } from '../../src/health/health.module';
import { DB } from '../../src/db/db.module';

const mockDb = {
  execute: jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }),
};

@Global()
@Module({
  providers: [{ provide: DB, useValue: mockDb }],
  exports: [DB],
})
class MockDbModule {}

describe('E2E', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        MockDbModule,
        HealthModule,
      ],
    }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix('v1/agent-panel');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('Health', () => {
    it('GET /v1/health returns 200', () => {
      return request(app.getHttpServer()).get('/v1/agent-panel/health').expect(200);
    });

    it('GET /v1/ready returns 200', () => {
      return request(app.getHttpServer()).get('/v1/agent-panel/ready').expect(200);
    });
  });

  describe('404', () => {
    it('unknown route returns 404', () => {
      return request(app.getHttpServer()).get('/v1/agent-panel/nonexistent').expect(404);
    });
  });
});
