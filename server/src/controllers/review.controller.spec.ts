import request from 'supertest';
import { ReviewController } from 'src/controllers/review.controller.js';
import { ReviewSensitivity } from 'src/enum.js';
import { ReviewService } from 'src/services/review.service.js';
import { factory } from 'test/small.factory.js';
import { ControllerContext, controllerSetup, mockBaseService } from 'test/utils.js';

describe(ReviewController.name, () => {
  let ctx: ControllerContext;
  const service = mockBaseService(ReviewService);

  beforeAll(async () => {
    ctx = await controllerSetup(ReviewController, [{ provide: ReviewService, useValue: service }]);
    return () => ctx.close();
  });

  beforeEach(() => {
    service.resetAllMocks();
    ctx.reset();
  });

  describe('GET /review/statistics', () => {
    it('should be an authenticated route', async () => {
      await request(ctx.getHttpServer()).get('/review/statistics');
      expect(ctx.authenticate).toHaveBeenCalled();
    });

    it('should use medium sensitivity by default', async () => {
      const { status } = await request(ctx.getHttpServer()).get('/review/statistics');
      expect(status).toBe(200);
      expect(service.getStatistics).toHaveBeenCalledWith(undefined, { sensitivity: ReviewSensitivity.Medium });
    });

    it('should reject an unknown sensitivity', async () => {
      const { status } = await request(ctx.getHttpServer()).get('/review/statistics?sensitivity=extreme');
      expect(status).toBe(400);
    });
  });

  describe('GET /review/months', () => {
    it('should be an authenticated route', async () => {
      await request(ctx.getHttpServer()).get('/review/months');
      expect(ctx.authenticate).toHaveBeenCalled();
    });
  });

  describe('GET /review/months/:month', () => {
    it('should accept the first day of a month', async () => {
      const { status } = await request(ctx.getHttpServer()).get('/review/months/2024-05-01');
      expect(status).toBe(200);
      expect(service.getMonth).toHaveBeenCalledWith(undefined, '2024-05-01');
    });

    it.each(['2024-05-02', '2024-13-01', '2024-05', 'may'])('should reject %s', async (month) => {
      const { status, body } = await request(ctx.getHttpServer()).get(`/review/months/${month}`);
      expect(status).toBe(400);
      expect(body).toEqual(factory.responses.validationError());
      expect(service.getMonth).not.toHaveBeenCalled();
    });
  });

  describe('GET /review/low-quality', () => {
    it('should be an authenticated route', async () => {
      await request(ctx.getHttpServer()).get('/review/low-quality');
      expect(ctx.authenticate).toHaveBeenCalled();
    });

    it.each([0, 1001, 'all'])('should reject a size of %s', async (size) => {
      const { status } = await request(ctx.getHttpServer()).get(`/review/low-quality?size=${size}`);
      expect(status).toBe(400);
    });

    it('should parse the query', async () => {
      const { status } = await request(ctx.getHttpServer()).get('/review/low-quality?size=20&sensitivity=low');
      expect(status).toBe(200);
      expect(service.getLowQuality).toHaveBeenCalledWith(undefined, { sensitivity: ReviewSensitivity.Low, size: 20 });
    });
  });

  describe('PUT /review/assets', () => {
    it('should be an authenticated route', async () => {
      await request(ctx.getHttpServer()).put('/review/assets');
      expect(ctx.authenticate).toHaveBeenCalled();
    });

    it.each([
      { name: 'neither ids nor a month', body: { isReviewed: true } },
      { name: 'both ids and a month', body: { ids: [factory.uuid()], month: '2024-05-01', isReviewed: true } },
      { name: 'no ids', body: { ids: [], isReviewed: true } },
      { name: 'an invalid id', body: { ids: ['123'], isReviewed: true } },
      { name: 'an invalid month', body: { month: '2024-05-20', isReviewed: true } },
      { name: 'no isReviewed', body: { month: '2024-05-01' } },
    ])('should reject $name', async ({ body }) => {
      const { status } = await request(ctx.getHttpServer()).put('/review/assets').send(body);
      expect(status).toBe(400);
      expect(service.update).not.toHaveBeenCalled();
    });

    it('should accept a month', async () => {
      const { status } = await request(ctx.getHttpServer())
        .put('/review/assets')
        .send({ month: '2024-05-01', isReviewed: true });
      expect(status).toBe(200);
      expect(service.update).toHaveBeenCalledWith(undefined, { month: '2024-05-01', isReviewed: true });
    });
  });
});
