import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import {
  TimeBucketAssetDto,
  TimeBucketAssetResponseDto,
  TimeBucketDto,
  TimelineFacetDto,
  TimelineFacetResponseDto,
} from 'src/dtos/time-bucket.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { TimelineService } from 'src/services/timeline.service.js';

@ApiTags(ApiTag.Timeline)
@Controller('timeline')
export class TimelineController {
  constructor(private service: TimelineService) {}

  @Get('buckets')
  @Authenticated({ permission: Permission.AssetRead, sharedLink: true })
  @Endpoint({
    summary: 'Get time buckets',
    description: 'Retrieve a list of all minimal time buckets.',
    history: new HistoryBuilder().added('v1').internal('v1'),
  })
  getTimeBuckets(@Auth() auth: AuthDto, @Query() dto: TimeBucketDto) {
    return this.service.getTimeBuckets(auth, dto);
  }

  @Get('bucket')
  @Authenticated({ permission: Permission.AssetRead, sharedLink: true })
  @ApiOkResponse({ type: TimeBucketAssetResponseDto })
  @Header('Content-Type', 'application/json')
  @Endpoint({
    summary: 'Get time bucket',
    description: 'Retrieve a string of all asset ids in a given time bucket.',
    history: new HistoryBuilder().added('v1').internal('v1'),
  })
  getTimeBucket(@Auth() auth: AuthDto, @Query() dto: TimeBucketAssetDto) {
    return this.service.getTimeBucket(auth, dto);
  }

  @Get('facets')
  @Authenticated({ permission: Permission.AssetRead })
  @Endpoint({
    summary: 'Get timeline facets',
    description:
      'Retrieve the values the assets of a timeline have for one facet (people, tags, cities, ...) with the number of assets of each, to offer as filters for that timeline.',
    history: new HistoryBuilder().added('v4').internal('v4'),
  })
  getTimelineFacets(@Auth() auth: AuthDto, @Query() dto: TimelineFacetDto): Promise<TimelineFacetResponseDto[]> {
    return this.service.getTimelineFacets(auth, dto);
  }
}
