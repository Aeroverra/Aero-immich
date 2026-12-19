<script lang="ts">
  import MenuOption from '#lib/components/shared-components/context-menu/MenuOption.svelte';
  import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { getAssetInfoQuery } from '#lib/queries/asset.query.ts';
  import { queryClient } from '#lib/queries/client.ts';
  import { handleDownloadAsset } from '#lib/services/asset.service.ts';
  import { resolveStackSelection } from '#lib/services/stack-selection.service.ts';
  import { downloadArchive } from '#lib/utils/asset-utils.ts';
  import { IconButton, shortcut } from '@immich/ui';
  import { mdiDownload } from '@mdi/js';
  import { t } from 'svelte-i18n';

  interface Props {
    filename?: string;
    menuItem?: boolean;
  }

  let { filename = 'immich', menuItem = false }: Props = $props();

  const handleDownloadFiles = async () => {
    const assetIds = await resolveStackSelection(assetMultiSelectManager.assets);
    if (!assetIds) {
      return;
    }

    if (assetIds.length === 1) {
      assetMultiSelectManager.clear();
      let asset = await queryClient.query(getAssetInfoQuery({ ...authManager.params, id: assetIds[0] }));
      await handleDownloadAsset(asset, { edited: true });
      return;
    }

    assetMultiSelectManager.clear();
    await downloadArchive(filename, { assetIds });
  };
</script>

<svelte:window {@attach shortcut({ shortcut: { key: 'd', shift: true }, onShortcut: handleDownloadFiles })} />

{#if menuItem}
  <MenuOption text={$t('download')} icon={mdiDownload} onClick={handleDownloadFiles} />
{:else}
  <IconButton
    shape="round"
    color="secondary"
    variant="ghost"
    aria-label={$t('download')}
    icon={mdiDownload}
    onclick={handleDownloadFiles}
  />
{/if}
