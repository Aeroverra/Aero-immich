<script lang="ts">
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { createMutation, createQuery } from '#lib/queries/client.ts';
  import {
    deleteMyDeletedChecksumsMutation,
    getMyDeletedChecksumStatisticsQuery,
    updateMyPreferencesMutation,
  } from '#lib/queries/user.query.ts';
  import { DeletedReimportMode } from '@immich/sdk';
  import { Button, Field, Select, Text, modalManager } from '@immich/ui';
  import { t } from 'svelte-i18n';
  import { fade } from 'svelte/transition';

  let mode = $state(authManager.preferences.deletedReimport?.mode ?? DeletedReimportMode.Trash);

  const statistics = createQuery(getMyDeletedChecksumStatisticsQuery);
  const count = $derived(statistics.data?.count ?? 0);

  const updatePreferences = createMutation(() => updateMyPreferencesMutation());
  const forgetAll = createMutation(() => deleteMyDeletedChecksumsMutation());

  const handleSave = () => updatePreferences.mutate([{ userPreferencesUpdateDto: { deletedReimport: { mode } } }]);

  const handleForgetAll = async () => {
    const isConfirmed = await modalManager.showDialog({
      prompt: $t('previously_deleted_forget_all_confirmation', { values: { count } }),
    });
    if (!isConfirmed) {
      return;
    }

    forgetAll.mutate([]);
  };

  const onsubmit = (event: Event) => {
    event.preventDefault();
  };
</script>

<section class="my-4">
  <div in:fade={{ duration: 500 }}>
    <form autocomplete="off" {onsubmit}>
      <div class="flex flex-col gap-4 sm:ms-8">
        <Field label={$t('previously_deleted_mode')} description={$t('previously_deleted_mode_description')}>
          <Select
            options={[
              { label: $t('previously_deleted_mode_trash'), value: DeletedReimportMode.Trash },
              { label: $t('previously_deleted_mode_skip'), value: DeletedReimportMode.Skip },
              { label: $t('previously_deleted_mode_album'), value: DeletedReimportMode.Album },
            ]}
            bind:value={mode}
          />
        </Field>

        <div class="flex flex-col gap-2">
          <Text size="small" color="muted">
            {$t('previously_deleted_remembered_files', { values: { count } })}
          </Text>
          <div>
            <Button
              shape="round"
              size="small"
              color="danger"
              variant="ghost"
              disabled={!count || forgetAll.isPending}
              onclick={() => handleForgetAll()}
            >
              {$t('previously_deleted_forget_all', { values: { count } })}
            </Button>
          </div>
        </div>

        <div class="flex justify-end">
          <Button shape="round" type="submit" size="small" onclick={() => handleSave()}>{$t('save')}</Button>
        </div>
      </div>
    </form>
  </div>
</section>
