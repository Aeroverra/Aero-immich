import request from 'supertest';
import { TimelineController } from 'src/controllers/timeline.controller.js';
import { TimelineService } from 'src/services/timeline.service.js';
import { errorDto } from 'test/medium/responses.js';
import { ControllerContext, controllerSetup, mockBaseService } from 'test/utils.js';

describe(TimelineController.name, () => {
  let ctx: ControllerContext;
  const service = mockBaseService(TimelineService);

  beforeAll(async () => {
    ctx = await controllerSetup(TimelineController, [{ provide: TimelineService, useValue: service }]);
    return () => ctx.close();
  });

  beforeEach(() => {
    service.resetAllMocks();
    ctx.reset();
  });

  describe('GET /timeline/buckets', () => {
    it('should parse bbox query string into an object', async () => {
      const { status } = await request(ctx.getHttpServer())
        .get('/timeline/buckets')
        .query({ bbox: '11.075683,49.416711,11.117589,49.454875' });

      expect(status).toBe(200);
      expect(service.getTimeBuckets).toHaveBeenCalledWith(
        undefined,
        expect.objectContaining({
          bbox: { west: 11.075683, south: 49.416711, east: 11.117589, north: 49.454875 },
        }),
      );
    });

    it('should reject incomplete bbox query string', async () => {
      const { status, body } = await request(ctx.getHttpServer()).get('/timeline/buckets').query({ bbox: '1,2,3' });
      expect(status).toBe(400);
      expect(body).toEqual(
        errorDto.validationError([
          { path: ['bbox'], message: 'bbox must have 4 comma-separated numbers: west,south,east,north' },
        ]),
      );
    });

    it('should reject invalid bbox query string', async () => {
      const { status, body } = await request(ctx.getHttpServer())
        .get('/timeline/buckets')
        .query({ bbox: '1,2,3,invalid' });
      expect(status).toBe(400);
      expect(body).toEqual(errorDto.validationError([{ path: ['bbox'], message: 'bbox parts must be valid numbers' }]));
    });

    it('should parse the filter', async () => {
      const filter = { type: { eq: 'VIDEO' }, localDateTime: { gte: '2024-01-01T00:00:00.000Z' } };
      const { status } = await request(ctx.getHttpServer())
        .get('/timeline/buckets')
        .query({ filter: JSON.stringify(filter) });

      expect(status).toBe(200);
      expect(service.getTimeBuckets).toHaveBeenCalledWith(
        undefined,
        expect.objectContaining({
          filter: { type: { eq: 'VIDEO' }, localDateTime: { gte: new Date('2024-01-01T00:00:00.000Z') } },
        }),
      );
    });

    it('should reject a filter that is not JSON', async () => {
      const { status, body } = await request(ctx.getHttpServer()).get('/timeline/buckets').query({ filter: '{type' });
      expect(status).toBe(400);
      expect(body).toEqual(
        errorDto.validationError([{ path: ['filter'], message: 'filter must be a JSON encoded SearchFilter' }]),
      );
    });

    it('should reject a filter with an unknown field', async () => {
      const { status, body } = await request(ctx.getHttpServer())
        .get('/timeline/buckets')
        .query({ filter: JSON.stringify({ foo: { eq: 1 } }) });
      expect(status).toBe(400);
      expect(body).toEqual(errorDto.validationError([{ path: ['filter'], message: 'Unrecognized key: "foo"' }]));
    });

    it.each(['null', '[]', '"type"', '{"type":{}}', '{"type":{"eq":"FOO"}}', '{"or":[]}', '{"or":[{}]}'])(
      'should reject the filter %s',
      async (filter) => {
        const { status } = await request(ctx.getHttpServer()).get('/timeline/buckets').query({ filter });
        expect(status).toBe(400);
        expect(service.getTimeBuckets).not.toHaveBeenCalled();
      },
    );
  });

  describe('GET /timeline/bucket', () => {
    // TODO enable date string validation while still accepting 5 digit years
    it.fails('should fail if time bucket is invalid', async () => {
      const { status, body } = await request(ctx.getHttpServer()).get('/timeline/bucket').query({ timeBucket: 'foo' });
      expect(status).toBe(400);
      expect(body).toEqual(errorDto.badRequest('Invalid time bucket format'));
    });
  });

  describe('GET /timeline/facets', () => {
    it('should be an authenticated route', async () => {
      await request(ctx.getHttpServer()).get('/timeline/facets').query({ facet: 'tag' });
      expect(ctx.authenticate).toHaveBeenCalled();
    });

    it('should require a known facet', async () => {
      for (const query of [{}, { facet: 'foo' }]) {
        const { status } = await request(ctx.getHttpServer()).get('/timeline/facets').query(query);
        expect(status).toBe(400);
      }
      expect(service.getTimelineFacets).not.toHaveBeenCalled();
    });

    it('should parse the facet and the filter', async () => {
      const { status } = await request(ctx.getHttpServer())
        .get('/timeline/facets')
        .query({ facet: 'tag', withStacked: 'true', filter: '{"rating":{"gte":4}}' });
      expect(status).toBe(200);
      expect(service.getTimelineFacets).toHaveBeenCalledWith(undefined, {
        facet: 'tag',
        withStacked: true,
        filter: { rating: { gte: 4 } },
      });
    });
  });
});
