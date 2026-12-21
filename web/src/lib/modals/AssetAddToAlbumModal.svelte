<script lang="ts">
  import AlbumPickerModal from '#lib/modals/AlbumPickerModal.svelte';
  import { handleAddAssetsToAlbums } from '#lib/services/album.service.ts';
  import { type AlbumResponseDto } from '@immich/sdk';

  type Props = {
    assetIds: string[];
    /** whether any of the assets is private, so adding them to a shared album asks for confirmation */
    hasPrivate?: boolean;
    onClose: () => void;
  };

  const { assetIds, hasPrivate = false, onClose }: Props = $props();

  const handleClose = async (albums?: AlbumResponseDto[]) => {
    const albumIds = (albums ?? []).map(({ id }) => id);
    if (albumIds.length === 0) {
      onClose();
      return;
    }

    await handleAddAssetsToAlbums(albumIds, assetIds, { hasPrivate, albums, onSuccess: onClose });
  };
</script>

<AlbumPickerModal selectedItemsCount={assetIds.length} onClose={handleClose} />
