import { BadRequestException, Injectable } from '@nestjs/common';
import { AuthDto, isMetadataHidden } from 'src/dtos/auth.dto.js';
import {
  TimeBucketAssetDto,
  TimeBucketDto,
  TimeBucketsResponseDto,
  TimelineFacet,
  TimelineFacetDto,
  TimelineFacetResponseDto,
} from 'src/dtos/time-bucket.dto.js';
import { AssetVisibility, Permission } from 'src/enum.js';
import { TimeBucketOptions } from 'src/repositories/asset.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { requireElevatedPermission, requirePrivateMode, requireVisibleTags } from 'src/utils/access.js';
import { getMyPartnerIds } from 'src/utils/asset.util.js';
import { applyLockedVisibilityPolicy, applyPrivatePolicy, collectFilterIds } from 'src/utils/search-filter.js';

@Injectable()
export class TimelineService extends BaseService {
  async getTimeBuckets(auth: AuthDto, dto: TimeBucketDto): Promise<TimeBucketsResponseDto[]> {
    await this.timeBucketChecks(auth, dto);
    const timeBucketOptions = await this.buildTimeBucketOptions(auth, dto);
    return await this.assetRepository.getTimeBuckets(timeBucketOptions, auth);
  }

  // pre-jsonified response
  async getTimeBucket(auth: AuthDto, dto: TimeBucketAssetDto): Promise<string> {
    await this.timeBucketChecks(auth, dto);
    const timeBucketOptions = await this.buildTimeBucketOptions(auth, { ...dto });

    // TODO: use id cursor for pagination
    const bucket = await this.assetRepository.getTimeBucket(dto.timeBucket, timeBucketOptions, auth);
    return bucket.assets;
  }

  async getTimelineFacets(auth: AuthDto, { facet, ...dto }: TimelineFacetDto): Promise<TimelineFacetResponseDto[]> {
    await this.timeBucketChecks(auth, dto);
    const isMetadata = facet !== TimelineFacet.Type && facet !== TimelineFacet.Favorite;
    if (isMetadata && isMetadataHidden(auth)) {
      return [];
    }

    const options = await this.buildTimeBucketOptions(auth, dto);
    return this.assetRepository.getTimelineFacet(facet, options, auth);
  }

  private async buildTimeBucketOptions(auth: AuthDto, dto: TimeBucketDto): Promise<TimeBucketOptions> {
    const { userId, ...options } = dto;
    let userIds: string[] | undefined;

    if (userId) {
      userIds = [userId];
      if (dto.withPartners) {
        const partnerIds = await getMyPartnerIds({
          userId: auth.user.id,
          repository: this.partnerRepository,
          timelineEnabled: !options.personId || undefined,
        });
        userIds.push(...partnerIds);
      }
    }

    return { ...options, userIds };
  }

  private async timeBucketChecks(auth: AuthDto, dto: TimeBucketDto) {
    if (dto.visibility === AssetVisibility.Locked) {
      requireElevatedPermission(auth);
    }

    if (dto.isPrivate) {
      requirePrivateMode(auth);
    }

    if (dto.albumId) {
      await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: [dto.albumId] });
    } else {
      dto.userId ||= auth.user.id;
    }

    if (dto.userId) {
      await this.requireAccess({ auth, permission: Permission.TimelineRead, ids: [dto.userId] });
    }

    const includesOtherUsers = dto.withPartners || (dto.userId && dto.userId !== auth.user.id);
    if (includesOtherUsers) {
      dto.visibility ??= AssetVisibility.Timeline;
      if (dto.visibility !== AssetVisibility.Timeline || dto.isTrashed || dto.isFavorite !== undefined) {
        throw new BadRequestException(
          'Only non-archived, non-trashed, non-favorited, non-locked assets can be requested for other users',
        );
      }
      // private assets are personal: never another user's, never mixed with partners
      if (dto.isPrivate && dto.userId !== auth.user.id) {
        throw new BadRequestException("You may not access another user's private timeline");
      }
      if (dto.isPrivate) {
        throw new BadRequestException('withPartners is not supported for private assets');
      }
    }

    if (dto.tagId) {
      await this.requireAccess({ auth, permission: Permission.TagRead, ids: [dto.tagId] });
    }

    if (dto.filter) {
      // the visitor of a shared link must not find out more about the assets than the link shows
      if (auth.sharedLink) {
        throw new BadRequestException('Filters are not supported for shared links');
      }

      await requireVisibleTags(this.accessRepository, auth, collectFilterIds(dto.filter, 'tagIds'));
      const albumIds = collectFilterIds(dto.filter, 'albumIds');
      if (albumIds.length > 0) {
        await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: albumIds });
      }

      // the visibility of the timeline applies as well, so the filter can only narrow it down
      dto.filter = applyPrivatePolicy(auth, applyLockedVisibilityPolicy(auth, dto.filter));
    }

    if (!isMetadataHidden(auth)) {
      return;
    }

    dto.withCoordinates = false;
    dto.hasCoordinates = undefined;
  }
}
