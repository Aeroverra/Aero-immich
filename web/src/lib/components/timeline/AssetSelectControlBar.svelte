<script lang="ts">
  import ControlAppBar from '#lib/components/shared-components/ControlAppBar.svelte';
  import PinnedTagsBar from '#lib/components/tags/PinnedTagsBar.svelte';
  import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { mdiClose } from '@mdi/js';
  import type { Snippet } from 'svelte';
  import { t } from 'svelte-i18n';

  type Props = {
    pinnedTags?: boolean;
    children?: Snippet;
  };

  let { pinnedTags = false, children }: Props = $props();

  const onClose = () => assetMultiSelectManager.clear();

  const assets = $derived(assetMultiSelectManager.assets);
  // the selection bar offers the pinned tags while the page offers tagging the selection
  const showPinnedTags = $derived(
    pinnedTags && authManager.preferences.tags.enabled && assetMultiSelectManager.isAllUserOwned,
  );
</script>

<ControlAppBar {onClose} backIcon={mdiClose}>
  {#snippet leading()}
    <div class="font-medium text-primary">
      <p class="block sm:hidden">{assets.length}</p>
      <p class="hidden sm:block">{$t('selected_count', { values: { count: assets.length } })}</p>
    </div>
  {/snippet}
  {#if showPinnedTags}
    <PinnedTagsBar />
  {/if}
  {#snippet trailing()}
    {@render children?.()}
  {/snippet}
</ControlAppBar>
