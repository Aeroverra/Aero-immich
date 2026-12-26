<script lang="ts">
  import { searchManager } from '#lib/managers/search-manager.svelte.ts';
  import { Text } from '@immich/ui';
  import { t } from 'svelte-i18n';
  import SearchButton from './SearchButton.svelte';

  let filters = $derived(searchManager.filter.display);

  type FavoriteSide = 'isFavorite' | 'isNotFavorite';
  const toggleFavorite = (side: FavoriteSide, opposite: FavoriteSide) => {
    filters[side] = !filters[side];
    filters[opposite] = false;
  };
</script>

<div id="display-options-selection">
  <fieldset>
    <Text class="py-5" fontWeight="medium">{$t('library')}</Text>
    <div class="flex flex-wrap gap-2">
      <SearchButton checked active={filters.isFavorite} onclick={() => toggleFavorite('isFavorite', 'isNotFavorite')}>
        {$t('favorites')}
      </SearchButton>
      <SearchButton
        checked
        active={filters.isNotFavorite}
        onclick={() => toggleFavorite('isNotFavorite', 'isFavorite')}
      >
        {$t('search_not_favorites')}
      </SearchButton>
      <SearchButton checked active={filters.isArchive} onclick={() => (filters.isArchive = !filters.isArchive)}>
        {$t('archive')}
      </SearchButton>
      <SearchButton
        checked
        active={filters.isNotInAlbum}
        onclick={() => (filters.isNotInAlbum = !filters.isNotInAlbum)}
      >
        {$t('search_filter_display_option_not_in_album')}
      </SearchButton>
    </div>
  </fieldset>
</div>
