<script lang="ts">
  import { setupPinCodeMutation } from '#lib/queries/auth.query.ts';
  import { createMutation } from '#lib/queries/client.ts';
  import { Button, Field, Heading, PinInput } from '@immich/ui';
  import { t } from 'svelte-i18n';

  interface Props {
    onCreated?: (pinCode: string) => void;
    showLabel?: boolean;
  }

  let { onCreated, showLabel = true }: Props = $props();

  let newPinCode = $state('');
  let confirmPinCode = $state('');
  let canSubmit = $derived(confirmPinCode.length === 6 && newPinCode === confirmPinCode);

  const setupPinCode = createMutation(setupPinCodeMutation);

  const handleSubmit = (event: Event) => {
    event.preventDefault();
    const pinCode = newPinCode;
    setupPinCode.mutate([{ pinCodeSetupDto: { pinCode } }], {
      onSuccess: () => {
        resetForm();
        onCreated?.(pinCode);
      },
    });
  };

  const resetForm = () => {
    newPinCode = '';
    confirmPinCode = '';
  };
</script>

<form autocomplete="off" onsubmit={handleSubmit}>
  <div class="flex flex-col place-content-center place-items-center gap-6">
    {#if showLabel}
      <Heading>{$t('setup_pin_code')}</Heading>
    {/if}
    <Field label={$t('new_pin_code')}>
      <PinInput bind:value={newPinCode} />
    </Field>
    <Field label={$t('confirm_new_pin_code')}>
      <PinInput bind:value={confirmPinCode} />
    </Field>
  </div>

  <div class="mt-4 flex justify-end gap-2">
    <Button shape="round" color="secondary" type="button" size="small" onclick={resetForm}>
      {$t('clear')}
    </Button>
    <Button shape="round" type="submit" size="small" loading={setupPinCode.isPending} disabled={!canSubmit}>
      {$t('create')}
    </Button>
  </div>
</form>
