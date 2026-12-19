<script lang="ts">
  import ApiKeyPermissionsPicker from '#lib/components/ApiKeyPermissionsPicker.svelte';
  import { updateApiKeyMutation } from '#lib/queries/api-key.query.ts';
  import { executeMutation } from '#lib/queries/client.ts';
  import { fromApiKeyPermissions, toApiKeyPermissions } from '#lib/utils/api-key-permissions.ts';
  import { Permission } from '@immich/sdk';
  import { Field, FormModal, Input, toastManager } from '@immich/ui';
  import { mdiKeyVariant } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    apiKey: { id: string; name: string; permissions: Permission[] };
    onClose: () => void;
  };

  let { apiKey, onClose }: Props = $props();

  let name = $state(apiKey.name);
  let selectedPermissions = $state<Permission[]>(fromApiKeyPermissions(apiKey.permissions));

  const onSubmit = async () => {
    if (!name) {
      toastManager.warning($t('api_key_empty'));
      return;
    }

    if (selectedPermissions.length === 0) {
      toastManager.warning($t('permission_empty'));
      return;
    }

    const permissions = toApiKeyPermissions(selectedPermissions);
    await executeMutation(updateApiKeyMutation, [{ id: apiKey.id, apiKeyUpdateDto: { name, permissions } }], {
      onSuccess: onClose,
    });
  };
</script>

<FormModal title={$t('api_key')} icon={mdiKeyVariant} {onClose} {onSubmit} size="giant">
  <div class="mb-4 flex flex-col gap-2">
    <Field label={$t('name')}>
      <Input bind:value={name} />
    </Field>
  </div>
  <ApiKeyPermissionsPicker bind:selectedPermissions />
</FormModal>
