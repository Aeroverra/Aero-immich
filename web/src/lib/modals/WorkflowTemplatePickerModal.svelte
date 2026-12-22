<script lang="ts">
  import { pluginManager } from '#lib/managers/plugin-manager.svelte.ts';
  import { executeMutation } from '#lib/queries/client.ts';
  import { createWorkflowMutation, createWorkflowsMutation } from '#lib/queries/workflow.query.ts';
  import { Route } from '#lib/route.ts';
  import { type PluginTemplateResponseDto, type WorkflowCreateDto } from '@immich/sdk';
  import { Badge, FormModal, Icon, ListButton, Text, toastManager } from '@immich/ui';
  import { mdiCheckCircle, mdiFlashOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { SvelteSet } from 'svelte/reactivity';
  import { goto } from '$app/navigation';

  type Props = {
    onClose: () => void;
  };

  const { onClose }: Props = $props();

  // several templates can be picked at once, for example every rule of a pack
  const selectedKeys = new SvelteSet<string>();
  const selected = $derived(pluginManager.templates.filter((template) => selectedKeys.has(template.key)));

  const toDto = ({ trigger, steps, title: name, description }: PluginTemplateResponseDto): WorkflowCreateDto => ({
    trigger,
    steps,
    name,
    description,
    enabled: false,
  });

  const onSubmit = async () => {
    if (selected.length === 0) {
      return;
    }

    if (selected.length === 1) {
      await executeMutation(createWorkflowMutation, [{ workflowCreateDto: toDto(selected[0]) }], {
        onSuccess: (response) => {
          onClose();
          void goto(Route.viewWorkflow(response));
        },
      });
      return;
    }

    await executeMutation(createWorkflowsMutation, [selected.map((template) => toDto(template))], {
      onSuccess: (workflows) => {
        toastManager.primary($t('workflows_created', { values: { count: workflows.length } }));
        onClose();
      },
    });
  };

  const onToggle = (template: PluginTemplateResponseDto) => {
    if (selectedKeys.has(template.key)) {
      selectedKeys.delete(template.key);
    } else {
      selectedKeys.add(template.key);
    }
  };
</script>

<FormModal
  title={$t('workflow_templates')}
  {onClose}
  {onSubmit}
  disabled={selected.length === 0}
  size="medium"
  submitText={selected.length > 1 ? $t('use_templates', { values: { count: selected.length } }) : $t('use_template')}
>
  <div class="flex flex-col gap-2">
    {#each pluginManager.templates as template (template.key)}
      {const isSelected = $derived(selectedKeys.has(template.key))}
      <ListButton selected={isSelected} onclick={() => onToggle(template)}>
        <div class="flex w-full items-center gap-3 text-start">
          <div
            class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-immich-primary/10 text-immich-primary dark:bg-immich-dark-primary/15 dark:text-immich-dark-primary"
          >
            <Icon icon={isSelected ? mdiCheckCircle : mdiFlashOutline} size="18" />
          </div>
          <div class="min-w-0 grow">
            <Text fontWeight="medium">{template.title}</Text>
            <Text size="tiny" color="muted">{template.description}</Text>
          </div>
          {#if template.uiHints.includes('SmartAlbum')}
            <div class="shrink-0">
              <Badge size="small">{$t('smart_album')}</Badge>
            </div>
          {/if}
        </div>
      </ListButton>
    {/each}
  </div>
</FormModal>
