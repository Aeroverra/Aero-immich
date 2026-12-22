<script lang="ts">
  import SettingInputField from '#lib/components/shared-components/settings/SettingInputField.svelte';
  import SystemConfigButtonRow from '#lib/components/shared-components/settings/SystemConfigButtonRow.svelte';
  import { SettingInputFieldType } from '#lib/constants.ts';
  import { createPreloadedQuery } from '#lib/queries/client.ts';
  import { getAdminConfigQuery } from '#lib/queries/config-admin.query.ts';
  import { cloneDeep } from 'lodash-es';
  import { t } from 'svelte-i18n';
  import { fade } from 'svelte/transition';

  const query = createPreloadedQuery(getAdminConfigQuery);
  const config = $derived(query.data);

  let configToEdit = $state(cloneDeep(config));
</script>

<div>
  <div in:fade={{ duration: 500 }}>
    <form autocomplete="off" onsubmit={(event) => event.preventDefault()}>
      <div class="ms-4 mt-4 flex flex-col gap-4">
        <SettingInputField
          inputType={SettingInputFieldType.NUMBER}
          min={1}
          max={4}
          label={$t('admin.takeout_readers')}
          description={$t('admin.takeout_readers_description')}
          key="takeout.readers"
          bind:value={configToEdit.takeout.readers}
          required={true}
          isEdited={configToEdit.takeout.readers !== config.takeout.readers}
        />

        <SettingInputField
          inputType={SettingInputFieldType.NUMBER}
          min={0}
          label={$t('admin.takeout_throttle')}
          description={$t('admin.takeout_throttle_description')}
          key="takeout.throttleMBps"
          bind:value={configToEdit.takeout.throttleMBps}
          required={false}
          isEdited={configToEdit.takeout.throttleMBps !== config.takeout.throttleMBps}
        />

        <SettingInputField
          inputType={SettingInputFieldType.NUMBER}
          min={1}
          max={8}
          label={$t('admin.takeout_readahead')}
          description={$t('admin.takeout_readahead_description')}
          key="takeout.readaheadDepth"
          bind:value={configToEdit.takeout.readaheadDepth}
          required={true}
          isEdited={configToEdit.takeout.readaheadDepth !== config.takeout.readaheadDepth}
        />

        <SystemConfigButtonRow bind:configToEdit keys={['takeout']} />
      </div>
    </form>
  </div>
</div>
