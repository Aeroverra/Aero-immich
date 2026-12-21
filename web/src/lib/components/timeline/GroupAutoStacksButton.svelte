<script lang="ts">
  import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
  import { createMutation } from '#lib/queries/client.ts';
  import { updateMyPreferencesMutation } from '#lib/queries/user.query.ts';
  import { isGroupingAutoStacks } from '#lib/utils/asset-utils.ts';
  import { IconButton } from '@immich/ui';
  import { mdiCameraBurst, mdiImageMultipleOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  const isGrouped = $derived(isGroupingAutoStacks());
  const updatePreferences = createMutation(() =>
    updateMyPreferencesMutation({ error: { toast: 'errors.unable_to_update_settings' } }),
  );

  const handleToggle = () =>
    updatePreferences.mutate([{ userPreferencesUpdateDto: { stacks: { groupAuto: !isGrouped } } }]);
</script>

{#if featureFlagsManager.value.stackSource}
  <IconButton
    shape="round"
    color={isGrouped ? 'primary' : 'secondary'}
    variant="ghost"
    size="medium"
    icon={isGrouped ? mdiCameraBurst : mdiImageMultipleOutline}
    onclick={handleToggle}
    disabled={updatePreferences.isPending}
    title={isGrouped ? $t('show_automatic_stacks_as_separate_photos') : $t('group_automatic_stacks')}
    aria-label={$t('group_automatic_stacks')}
    aria-pressed={isGrouped}
    data-testid="group-auto-stacks-toggle"
  />
{/if}
