<script lang="ts">
  import { pageFilterManager, type PageFilterScope } from '#lib/managers/page-filter-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { PAGE_FILTER_PARAM } from '#lib/utils/page-filter.ts';
  import { Button, Icon, Text } from '@immich/ui';
  import { mdiFilterOffOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = { scope: PageFilterScope };

  let { scope }: Props = $props();
</script>

<div class="mx-auto mt-16 flex flex-col items-center gap-4 text-center" data-testid="filter-empty">
  <Icon icon={mdiFilterOffOutline} size="48" class="opacity-50" />
  <Text>{$t('page_filter_empty')}</Text>
  <div class="flex flex-wrap justify-center gap-2">
    <Button size="small" shape="round" onclick={() => pageFilterManager.clear()}>{$t('clear_all')}</Button>
    {#if !scope.isEverything && pageFilterManager.value}
      <Button
        size="small"
        shape="round"
        variant="outline"
        href="{Route.photos()}?{new URLSearchParams({ [PAGE_FILTER_PARAM]: pageFilterManager.value })}"
      >
        {$t('page_filter_show_everywhere')}
      </Button>
    {/if}
  </div>
</div>
