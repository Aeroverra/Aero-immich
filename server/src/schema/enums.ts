import { registerEnum } from '@immich/sql-tools';
import { PersonUserRole } from 'src/dtos/person.dto.js';
import {
  AlbumUserRole,
  AssetStatus,
  AssetVisibility,
  ChecksumAlgorithm,
  SourceType,
  StackSource,
  VideoCodec,
  ViewAccess,
  ViewPrivateAssets,
  ViewTagMode,
} from 'src/enum.js';

export const album_user_role_enum = registerEnum({
  name: 'album_user_role_enum',
  values: [AlbumUserRole.Owner, AlbumUserRole.Editor, AlbumUserRole.Viewer],
});

export const assets_status_enum = registerEnum({
  name: 'assets_status_enum',
  values: Object.values(AssetStatus),
});

export const asset_face_source_type = registerEnum({
  name: 'sourcetype',
  values: Object.values(SourceType),
});

export const asset_visibility_enum = registerEnum({
  name: 'asset_visibility_enum',
  values: Object.values(AssetVisibility),
});

export const asset_checksum_algorithm_enum = registerEnum({
  name: 'asset_checksum_algorithm_enum',
  values: Object.values(ChecksumAlgorithm),
});

export const stack_source_enum = registerEnum({
  name: 'stack_source_enum',
  values: Object.values(StackSource),
});

export const video_stream_variant_codec_enum = registerEnum({
  name: 'video_stream_variant_codec_enum',
  values: [VideoCodec.Av1, VideoCodec.Hevc, VideoCodec.H264],
});

export const person_user_role_enum = registerEnum({
  name: 'person_user_role_enum',
  values: Object.values(PersonUserRole),
});

export const view_access_enum = registerEnum({
  name: 'view_access_enum',
  values: Object.values(ViewAccess),
});

export const view_private_assets_enum = registerEnum({
  name: 'view_private_assets_enum',
  values: Object.values(ViewPrivateAssets),
});

export const view_tag_mode_enum = registerEnum({
  name: 'view_tag_mode_enum',
  values: Object.values(ViewTagMode),
});
