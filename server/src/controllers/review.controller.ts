import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import {
  ReviewAssetsResponseDto,
  ReviewLowQualitySearchDto,
  ReviewMonthParamDto,
  ReviewMonthResponseDto,
  ReviewStatisticsDto,
  ReviewStatisticsResponseDto,
  ReviewUpdateDto,
  ReviewUpdateResponseDto,
} from 'src/dtos/review.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { ReviewService } from 'src/services/review.service.js';

@ApiTags(ApiTag.Review)
@Controller('review')
export class ReviewController {
  constructor(private service: ReviewService) {}

  @Get('statistics')
  @Authenticated({ permission: Permission.AssetStatistics })
  @Endpoint({
    summary: 'Get review statistics',
    description: 'Retrieve how much of the timeline was reviewed and how much each review queue holds.',
    history: new HistoryBuilder().added('v4.0.0').alpha('v4.0.0'),
  })
  getReviewStatistics(@Auth() auth: AuthDto, @Query() dto: ReviewStatisticsDto): Promise<ReviewStatisticsResponseDto> {
    return this.service.getStatistics(auth, dto);
  }

  @Get('months')
  @Authenticated({ permission: Permission.AssetRead })
  @Endpoint({
    summary: 'Get months to review',
    description: 'Retrieve the months of the timeline, newest first, with how much of each was reviewed.',
    history: new HistoryBuilder().added('v4.0.0').alpha('v4.0.0'),
  })
  getReviewMonths(@Auth() auth: AuthDto): Promise<ReviewMonthResponseDto[]> {
    return this.service.getMonths(auth);
  }

  @Get('months/:month')
  @Authenticated({ permission: Permission.AssetRead })
  @Endpoint({
    summary: 'Get what is left to review in a month',
    description: 'Retrieve the photos and videos of a month that were not reviewed yet, in the order they were taken.',
    history: new HistoryBuilder().added('v4.0.0').alpha('v4.0.0'),
  })
  getReviewMonth(@Auth() auth: AuthDto, @Param() { month }: ReviewMonthParamDto): Promise<ReviewAssetsResponseDto> {
    return this.service.getMonth(auth, month);
  }

  @Get('low-quality')
  @Authenticated({ permission: Permission.AssetRead })
  @Endpoint({
    summary: 'Get blurry and dark photos',
    description: 'Retrieve photos that look blurry or too dark and were not reviewed yet, the worst first.',
    history: new HistoryBuilder().added('v4.0.0').alpha('v4.0.0'),
  })
  getReviewLowQuality(
    @Auth() auth: AuthDto,
    @Query() dto: ReviewLowQualitySearchDto,
  ): Promise<ReviewAssetsResponseDto> {
    return this.service.getLowQuality(auth, dto);
  }

  @Put('assets')
  @Authenticated({ permission: Permission.AssetUpdate })
  @Endpoint({
    summary: 'Mark assets as reviewed',
    description:
      'Mark assets, or everything in a month, as reviewed or not. The response lists the assets that changed, so the update can be taken back.',
    history: new HistoryBuilder().added('v4.0.0').alpha('v4.0.0'),
  })
  updateReviewAssets(@Auth() auth: AuthDto, @Body() dto: ReviewUpdateDto): Promise<ReviewUpdateResponseDto> {
    return this.service.update(auth, dto);
  }
}
