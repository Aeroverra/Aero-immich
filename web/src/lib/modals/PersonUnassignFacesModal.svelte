<script lang="ts">
  import { executeMutation } from '#lib/queries/client.ts';
  import { unassignFacesMutation } from '#lib/queries/person.query.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { type PersonResponseDto } from '@immich/sdk';
  import { Alert, Button, HStack, Modal, ModalBody, ModalFooter, ProgressBar, Text, toastManager } from '@immich/ui';
  import { mdiAccountOffOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  interface Props {
    person: PersonResponseDto;
    assetIds: string[];
    /** the selection is everything the person page shows, so the person is probably deleted */
    isEverything?: boolean;
    /** whether all of it was done */
    onClose: (completed?: boolean) => void;
  }

  let { person, assetIds, isEverything = false, onClose }: Props = $props();

  const total = $derived(assetIds.length);
  const name = $derived(person.name || null);
  let done = $state(0);
  let running = $state(false);
  let stopping = $state(false);

  // a request that was sent cannot be taken back, so closing while it runs stops after it
  const handleClose = () => {
    if (running) {
      stopping = true;
      return;
    }
    onClose();
  };

  const handleUnassign = async () => {
    running = true;
    const result = await executeMutation(unassignFacesMutation, [
      { id: person.id, assetIds, onProgress: (count) => (done = count), isStopped: () => stopping },
    ]);
    running = false;
    if (!result) {
      onClose(false);
      return;
    }

    const count = result.assetIds.length;
    if (count > 0) {
      toastManager.primary($t('unassigned_faces_from_items', { values: { name, count } }));
    }
    if (result.personDeleted) {
      toastManager.info($t('unassigned_faces_person_deleted', { values: { name } }));
    }
    if (result.unmatchableFaces > 0) {
      toastManager.info($t('unassigned_faces_unmatchable', { values: { count: result.unmatchableFaces } }));
    }
    if (result.error) {
      handleError(result.error, $t('errors.unable_to_unassign_faces'));
    } else if (isEverything && !result.personDeleted && !stopping) {
      toastManager.info($t('unassigned_faces_person_kept', { values: { name } }));
    }

    onClose(!result.error && !stopping);
  };
</script>

<Modal title={$t('unassign_faces')} icon={mdiAccountOffOutline} size="small" onClose={handleClose}>
  <ModalBody>
    <div class="flex flex-col gap-4">
      <Text>{$t('unassign_faces_prompt', { values: { name, count: total } })}</Text>
      <Text size="small" color="muted">{$t('unassign_faces_description')}</Text>
      {#if isEverything}
        <Alert
          color="danger"
          size="small"
          title={name
            ? $t('unassign_faces_deletes_named_person', { values: { name } })
            : $t('unassign_faces_deletes_person')}
        />
      {:else}
        <Text size="small" color="muted">{$t('unassign_faces_last_hint')}</Text>
      {/if}
      {#if running}
        <div class="flex flex-col gap-1" role="status">
          <ProgressBar progress={total === 0 ? 0 : done / total} size="tiny" />
          <Text size="tiny" color="muted">
            {stopping ? $t('unassign_faces_stopping') : $t('unassign_faces_progress', { values: { done, total } })}
          </Text>
        </div>
      {/if}
    </div>
  </ModalBody>
  <ModalFooter>
    <HStack fullWidth>
      <Button shape="round" color="secondary" fullWidth onclick={handleClose} disabled={stopping}>
        {$t('cancel')}
      </Button>
      <Button shape="round" color="danger" fullWidth onclick={handleUnassign} loading={running} disabled={running}>
        {$t('unassign_faces')}
      </Button>
    </HStack>
  </ModalFooter>
</Modal>
