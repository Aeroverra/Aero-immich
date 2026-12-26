import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { TimelineFacet } from 'src/dtos/time-bucket.dto.js';
import { AssetType, AssetVisibility } from 'src/enum.js';
import { TimelineService } from 'src/services/timeline.service.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

describe(TimelineService.name, () => {
  let sut: TimelineService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(TimelineService));
  });

  describe('getTimeBuckets', () => {
    it("should return buckets if userId and albumId aren't set", async () => {
      mocks.asset.getTimeBuckets.mockResolvedValue([{ timeBucket: 'bucket', count: 1 }]);

      await expect(sut.getTimeBuckets(authStub.admin, {})).resolves.toEqual(
        expect.arrayContaining([{ timeBucket: 'bucket', count: 1 }]),
      );
      expect(mocks.asset.getTimeBuckets).toHaveBeenCalledWith(
        {
          userIds: [authStub.admin.user.id],
        },
        authStub.admin,
      );
    });

    it('should pass bbox options to repository when all bbox fields are provided', async () => {
      mocks.asset.getTimeBuckets.mockResolvedValue([{ timeBucket: 'bucket', count: 1 }]);

      await sut.getTimeBuckets(authStub.admin, {
        bbox: {
          west: -70,
          south: -30,
          east: 120,
          north: 55,
        },
      });

      expect(mocks.asset.getTimeBuckets).toHaveBeenCalledWith(
        {
          userIds: [authStub.admin.user.id],
          bbox: { west: -70, south: -30, east: 120, north: 55 },
        },
        authStub.admin,
      );
    });
  });

  describe('getTimeBucket', () => {
    it('should return the assets for a album time bucket if user has album.read', async () => {
      mocks.access.album.checkOwnerAccess.mockResolvedValue(new Set(['album-id']));
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });

      await expect(sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', albumId: 'album-id' })).resolves.toEqual(
        json,
      );

      expect(mocks.access.album.checkOwnerAccess).toHaveBeenCalledWith(
        authStub.admin.user.id,
        new Set(['album-id']),
        false,
      );
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        {
          timeBucket: 'bucket',
          albumId: 'album-id',
        },
        authStub.admin,
      );
    });

    it('should return the assets for a archive time bucket if user has archive.read', async () => {
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });

      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          visibility: AssetVisibility.Archive,
          userId: authStub.admin.user.id,
        }),
      ).resolves.toEqual(json);
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        expect.objectContaining({
          timeBucket: 'bucket',
          visibility: AssetVisibility.Archive,
          userIds: [authStub.admin.user.id],
        }),
        authStub.admin,
      );
    });

    it('should include partner shared assets', async () => {
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          visibility: AssetVisibility.Timeline,
          userId: authStub.admin.user.id,
          withPartners: true,
        }),
      ).resolves.toEqual(json);
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        {
          timeBucket: 'bucket',
          visibility: AssetVisibility.Timeline,
          withPartners: true,
          userIds: [authStub.admin.user.id],
        },
        authStub.admin,
      );
    });

    it('should check permissions to read tag', async () => {
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-123']));

      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          userId: authStub.admin.user.id,
          tagId: 'tag-123',
        }),
      ).resolves.toEqual(json);
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        {
          tagId: 'tag-123',
          timeBucket: 'bucket',
          userIds: [authStub.admin.user.id],
        },
        authStub.admin,
      );
    });

    it('should return the assets for a library time bucket if user has library.read', async () => {
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });

      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          userId: authStub.admin.user.id,
        }),
      ).resolves.toEqual(json);
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        expect.objectContaining({
          timeBucket: 'bucket',
          userIds: [authStub.admin.user.id],
        }),
        authStub.admin,
      );
    });

    it('should throw an error if withParners is true and visibility is archive or hidden', async () => {
      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          visibility: AssetVisibility.Archive,
          withPartners: true,
          userId: authStub.admin.user.id,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          visibility: AssetVisibility.Hidden,
          withPartners: true,
          userId: authStub.admin.user.id,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should default to timeline visibility if withPartners is true and visibility is undefined', async () => {
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          withPartners: true,
          userId: authStub.admin.user.id,
        }),
      ).resolves.toEqual(json);
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        expect.objectContaining({ visibility: AssetVisibility.Timeline, userIds: [authStub.admin.user.id] }),
        authStub.admin,
      );
    });

    it("should default to timeline visibility for another user's timeline", async () => {
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });
      mocks.access.timeline.checkPartnerAccess.mockResolvedValue(new Set(['partner-id']));

      await expect(sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', userId: 'partner-id' })).resolves.toEqual(
        json,
      );
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        { timeBucket: 'bucket', visibility: AssetVisibility.Timeline, userIds: ['partner-id'] },
        authStub.admin,
      );
    });

    it("should throw an error for another user's archived, hidden, trashed or favorite assets", async () => {
      mocks.access.timeline.checkPartnerAccess.mockResolvedValue(new Set(['partner-id']));

      for (const dto of [
        { visibility: AssetVisibility.Archive },
        { visibility: AssetVisibility.Hidden },
        { isTrashed: true },
        { isFavorite: true },
        { isFavorite: false },
      ]) {
        await expect(
          sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', userId: 'partner-id', ...dto }),
        ).rejects.toThrow(BadRequestException);
      }

      expect(mocks.asset.getTimeBucket).not.toHaveBeenCalled();
    });

    it("should throw an error for another user's locked assets even with an elevated session", async () => {
      mocks.access.timeline.checkPartnerAccess.mockResolvedValue(new Set(['partner-id']));

      await expect(
        sut.getTimeBucket(authStub.adminWithElevatedPermission, {
          timeBucket: 'bucket',
          userId: 'partner-id',
          visibility: AssetVisibility.Locked,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mocks.asset.getTimeBucket).not.toHaveBeenCalled();
    });

    it('should throw an error if withParners is true and isFavorite is either true or false', async () => {
      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          isFavorite: true,
          withPartners: true,
          userId: authStub.admin.user.id,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          isFavorite: false,
          withPartners: true,
          userId: authStub.admin.user.id,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw an error if withParners is true and isTrash is true', async () => {
      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          isTrashed: true,
          withPartners: true,
          userId: authStub.admin.user.id,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw an error if withPartners is true and visibility is locked', async () => {
      await expect(
        sut.getTimeBucket(authStub.adminWithElevatedPermission, {
          timeBucket: 'bucket',
          visibility: AssetVisibility.Locked,
          withPartners: true,
          userId: authStub.adminWithElevatedPermission.user.id,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should require private mode when isPrivate is requested', async () => {
      const auth = AuthFactory.from().session({ privateMode: false }).build();

      await expect(sut.getTimeBucket(auth, { timeBucket: 'bucket', isPrivate: true })).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mocks.asset.getTimeBucket).not.toHaveBeenCalled();
    });

    it('should throw an error if withPartners is true and isPrivate is true', async () => {
      const auth = AuthFactory.from().session({ privateMode: true }).build();

      await expect(
        sut.getTimeBucket(auth, { timeBucket: 'bucket', isPrivate: true, withPartners: true, userId: auth.user.id }),
      ).rejects.toThrow(BadRequestException);
      expect(mocks.asset.getTimeBucket).not.toHaveBeenCalled();
    });

    it("should not allow another user's private timeline", async () => {
      const auth = AuthFactory.from().session({ privateMode: true }).build();
      const partnerId = newUuid();
      mocks.access.timeline.checkPartnerAccess.mockResolvedValue(new Set([partnerId]));

      await expect(
        sut.getTimeBucket(auth, { timeBucket: 'bucket', isPrivate: true, userId: partnerId }),
      ).rejects.toThrow("You may not access another user's private timeline");
      expect(mocks.asset.getTimeBucket).not.toHaveBeenCalled();
    });

    it('should pass isPrivate to the repository in private mode', async () => {
      const auth = AuthFactory.from().session({ privateMode: true }).build();
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });

      await expect(sut.getTimeBucket(auth, { timeBucket: 'bucket', isPrivate: true })).resolves.toEqual(json);
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        { timeBucket: 'bucket', isPrivate: true, userIds: [auth.user.id] },
        auth,
      );
    });
  });

  describe('filter', () => {
    it('should keep locked assets out of the filter', async () => {
      mocks.asset.getTimeBuckets.mockResolvedValue([]);

      await sut.getTimeBuckets(authStub.admin, { filter: { type: { eq: AssetType.Video } } });

      expect(mocks.asset.getTimeBuckets).toHaveBeenCalledWith(
        {
          userIds: [authStub.admin.user.id],
          filter: { type: { eq: AssetType.Video }, visibility: { ne: AssetVisibility.Locked } },
        },
        authStub.admin,
      );
    });

    it('should require an elevated session to filter for locked assets', async () => {
      const filter = { visibility: { eq: AssetVisibility.Locked } };

      await expect(sut.getTimeBuckets(authStub.admin, { filter })).rejects.toThrow(UnauthorizedException);
      await expect(sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', filter })).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mocks.asset.getTimeBuckets).not.toHaveBeenCalled();
      expect(mocks.asset.getTimeBucket).not.toHaveBeenCalled();
    });

    it('should require private mode to filter for private assets', async () => {
      const auth = AuthFactory.from().session({ privateMode: false }).build();

      await expect(sut.getTimeBuckets(auth, { filter: { isPrivate: { eq: true } } })).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mocks.asset.getTimeBuckets).not.toHaveBeenCalled();
    });

    it('should refuse the hidden tags of the filter', async () => {
      const tagId = newUuid();
      mocks.access.tag.checkOwnerAccess.mockResolvedValueOnce(new Set([tagId]));
      mocks.access.tag.checkOwnerAccess.mockResolvedValueOnce(new Set());

      await expect(sut.getTimeBuckets(authStub.admin, { filter: { tagIds: { any: [tagId] } } })).rejects.toThrow(
        'Not found or no tag.read access',
      );
      expect(mocks.asset.getTimeBuckets).not.toHaveBeenCalled();
    });

    it('should require access to the albums of the filter', async () => {
      const filter = { or: [{ albumIds: { any: [newUuid()] } }] };

      await expect(sut.getTimeBuckets(authStub.admin, { filter })).rejects.toThrow('Not found or no album.read access');
      expect(mocks.asset.getTimeBuckets).not.toHaveBeenCalled();
    });

    it('should refuse a filter with a shared link', async () => {
      const auth = AuthFactory.from().sharedLink().build();
      mocks.access.album.checkSharedLinkAccess.mockResolvedValue(new Set(['album-id']));

      await expect(
        sut.getTimeBuckets(auth, { albumId: 'album-id', filter: { type: { eq: AssetType.Video } } }),
      ).rejects.toThrow('Filters are not supported for shared links');
      expect(mocks.asset.getTimeBuckets).not.toHaveBeenCalled();
    });
  });

  describe('getTimelineFacets', () => {
    it('should pass the facet and the options of the timeline to the repository', async () => {
      const items = [{ value: 'Madrid', parent: 'Spain', count: 2 }];
      mocks.asset.getTimelineFacet.mockResolvedValue(items);

      await expect(
        sut.getTimelineFacets(authStub.admin, { facet: TimelineFacet.City, withStacked: true }),
      ).resolves.toEqual(items);
      expect(mocks.asset.getTimelineFacet).toHaveBeenCalledWith(
        TimelineFacet.City,
        { withStacked: true, userIds: [authStub.admin.user.id] },
        authStub.admin,
      );
    });

    it('should check access to the album', async () => {
      await expect(
        sut.getTimelineFacets(authStub.admin, { facet: TimelineFacet.Type, albumId: newUuid() }),
      ).rejects.toThrow('Not found or no album.read access');
      expect(mocks.asset.getTimelineFacet).not.toHaveBeenCalled();
    });

    it('should not look up metadata when it is hidden', async () => {
      const auth = AuthFactory.from().sharedLink({ showExif: false }).build();
      mocks.access.album.checkSharedLinkAccess.mockResolvedValue(new Set(['album-id']));

      await expect(sut.getTimelineFacets(auth, { facet: TimelineFacet.City, albumId: 'album-id' })).resolves.toEqual(
        [],
      );
      expect(mocks.asset.getTimelineFacet).not.toHaveBeenCalled();
    });
  });
});
