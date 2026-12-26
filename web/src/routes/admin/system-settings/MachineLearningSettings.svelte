<script lang="ts">
  import SettingAccordion from '#lib/components/shared-components/settings/SettingAccordion.svelte';
  import SettingInputField from '#lib/components/shared-components/settings/SettingInputField.svelte';
  import SettingSourceHint from '#lib/components/shared-components/settings/SettingSourceHint.svelte';
  import SettingSwitch from '#lib/components/shared-components/settings/SettingSwitch.svelte';
  import SystemConfigButtonRow from '#lib/components/shared-components/settings/SystemConfigButtonRow.svelte';
  import { SettingInputFieldType } from '#lib/constants.ts';
  import FormatMessage from '#lib/elements/FormatMessage.svelte';
  import { createPreloadedQuery } from '#lib/queries/client.ts';
  import { createAdminConfigField, getAdminConfigQuery } from '#lib/queries/config-admin.query.ts';
  import { TranscriptionComputeType } from '@immich/sdk';
  import { Button, IconButton } from '@immich/ui';
  import { mdiPlus, mdiTrashCanOutline } from '@mdi/js';
  import { cloneDeep, isEqual } from 'lodash-es';
  import { t } from 'svelte-i18n';
  import { fade } from 'svelte/transition';
  import SettingSelect from './SettingSelect.svelte';

  const query = createPreloadedQuery(getAdminConfigQuery);
  const config = $derived(query.data);

  let configToEdit = $state(cloneDeep(config));

  const urlsField = createAdminConfigField(() => 'machineLearning.urls');
  const urlsDisabled = $derived(!configToEdit.machineLearning.enabled || urlsField.isLocked);
</script>

<div class="mt-2">
  <div in:fade={{ duration: 500 }}>
    <form autocomplete="off" class="mx-4 mt-4" onsubmit={(event) => event.preventDefault()}>
      <div class="flex flex-col gap-4">
        <SettingSwitch
          title={$t('admin.machine_learning_enabled')}
          subtitle={$t('admin.machine_learning_enabled_description')}
          key="machineLearning.enabled"
          bind:checked={configToEdit.machineLearning.enabled}
        />

        <hr />

        <div>
          {#each configToEdit.machineLearning.urls as _, i (i)}
            <SettingInputField
              inputType={SettingInputFieldType.TEXT}
              label={i === 0 ? $t('url') : undefined}
              description={i === 0 ? $t('admin.machine_learning_url_description') : undefined}
              title={$t('url')}
              bind:value={configToEdit.machineLearning.urls[i]}
              required={i === 0}
              disabled={urlsDisabled}
              isEdited={i === 0 && !isEqual(configToEdit.machineLearning.urls, config.machineLearning.urls)}
            >
              {#snippet trailingSnippet()}
                {#if configToEdit.machineLearning.urls.length > 1}
                  <IconButton
                    aria-label={$t('remove')}
                    disabled={urlsDisabled}
                    onclick={() => configToEdit.machineLearning.urls.splice(i, 1)}
                    icon={mdiTrashCanOutline}
                    color="danger"
                  />
                {/if}
              {/snippet}
            </SettingInputField>
          {/each}
          <SettingSourceHint field={urlsField.field} />
        </div>

        <div class="flex justify-end">
          <Button
            class="mb-2"
            size="small"
            shape="round"
            leadingIcon={mdiPlus}
            onclick={() => void configToEdit.machineLearning.urls.push('')}
            disabled={urlsDisabled}
          >
            {$t('add_url')}
          </Button>
        </div>
      </div>

      <SettingAccordion
        key="availability-checks"
        title={$t('admin.machine_learning_availability_checks')}
        subtitle={$t('admin.machine_learning_availability_checks_description')}
      >
        <div class="ms-4 mt-4 flex flex-col gap-4">
          <SettingSwitch
            title={$t('admin.machine_learning_availability_checks_enabled')}
            key="machineLearning.availabilityChecks.enabled"
            bind:checked={configToEdit.machineLearning.availabilityChecks.enabled}
            disabled={!configToEdit.machineLearning.enabled}
          />

          <hr />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_availability_checks_interval')}
            key="machineLearning.availabilityChecks.interval"
            bind:value={configToEdit.machineLearning.availabilityChecks.interval}
            description={$t('admin.machine_learning_availability_checks_interval_description')}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.availabilityChecks.enabled}
            isEdited={configToEdit.machineLearning.availabilityChecks.interval !==
              config.machineLearning.availabilityChecks.interval}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_availability_checks_timeout')}
            key="machineLearning.availabilityChecks.timeout"
            bind:value={configToEdit.machineLearning.availabilityChecks.timeout}
            description={$t('admin.machine_learning_availability_checks_timeout_description')}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.availabilityChecks.enabled}
            isEdited={configToEdit.machineLearning.availabilityChecks.timeout !==
              config.machineLearning.availabilityChecks.timeout}
          />
        </div>
      </SettingAccordion>

      <SettingAccordion
        key="smart-search"
        title={$t('admin.machine_learning_smart_search')}
        subtitle={$t('admin.machine_learning_smart_search_description')}
      >
        <div class="ms-4 mt-4 flex flex-col gap-4">
          <SettingSwitch
            title={$t('admin.machine_learning_smart_search_enabled')}
            subtitle={$t('admin.machine_learning_smart_search_enabled_description')}
            key="machineLearning.clip.enabled"
            bind:checked={configToEdit.machineLearning.clip.enabled}
            disabled={!configToEdit.machineLearning.enabled}
          />

          <hr />

          <SettingInputField
            inputType={SettingInputFieldType.TEXT}
            label={$t('admin.machine_learning_clip_model')}
            key="machineLearning.clip.modelName"
            bind:value={configToEdit.machineLearning.clip.modelName}
            required={true}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.clip.enabled}
            isEdited={configToEdit.machineLearning.clip.modelName !== config.machineLearning.clip.modelName}
          >
            {#snippet descriptionSnippet()}
              <p class="pb-2 text-sm immich-form-label">
                <FormatMessage key="admin.machine_learning_clip_model_description">
                  {#snippet children({ message })}
                    <a target="_blank" href="https://huggingface.co/immich-app"><u>{message}</u></a>
                  {/snippet}
                </FormatMessage>
              </p>
            {/snippet}
          </SettingInputField>
        </div>
      </SettingAccordion>

      <SettingAccordion
        key="duplicate-detection"
        title={$t('admin.machine_learning_duplicate_detection')}
        subtitle={$t('admin.machine_learning_duplicate_detection_setting_description')}
      >
        <div class="ms-4 mt-4 flex flex-col gap-4">
          <SettingSwitch
            title={$t('admin.machine_learning_duplicate_detection_enabled')}
            subtitle={$t('admin.machine_learning_duplicate_detection_enabled_description')}
            key="machineLearning.duplicateDetection.enabled"
            bind:checked={configToEdit.machineLearning.duplicateDetection.enabled}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.clip.enabled}
          />

          <hr />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_max_detection_distance')}
            key="machineLearning.duplicateDetection.maxDistance"
            bind:value={configToEdit.machineLearning.duplicateDetection.maxDistance}
            step="0.0005"
            min={0.001}
            max={0.1}
            description={$t('admin.machine_learning_max_detection_distance_description')}
            disabled={!config.machineLearning.duplicateDetection.enabled}
            isEdited={configToEdit.machineLearning.duplicateDetection.maxDistance !==
              config.machineLearning.duplicateDetection.maxDistance}
          />
        </div>
      </SettingAccordion>

      <SettingAccordion
        key="auto-stack"
        title={$t('admin.machine_learning_auto_stack')}
        subtitle={$t('admin.machine_learning_auto_stack_description')}
      >
        <div class="mt-4 ml-4 flex flex-col gap-4">
          <SettingSwitch
            title={$t('admin.machine_learning_auto_stack_enabled')}
            subtitle={$t('admin.machine_learning_auto_stack_enabled_description')}
            key="machineLearning.autoStack.enabled"
            bind:checked={configToEdit.machineLearning.autoStack.enabled}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.clip.enabled}
          />

          <hr />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_auto_stack_max_gap')}
            description={$t('admin.machine_learning_auto_stack_max_gap_description')}
            key="machineLearning.autoStack.maxGapSeconds"
            bind:value={configToEdit.machineLearning.autoStack.maxGapSeconds}
            step="0.5"
            min={0}
            max={60}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.autoStack.enabled}
            isEdited={configToEdit.machineLearning.autoStack.maxGapSeconds !==
              config.machineLearning.autoStack.maxGapSeconds}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_auto_stack_max_span')}
            description={$t('admin.machine_learning_auto_stack_max_span_description')}
            key="machineLearning.autoStack.maxSpanSeconds"
            bind:value={configToEdit.machineLearning.autoStack.maxSpanSeconds}
            step="1"
            min={0}
            max={600}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.autoStack.enabled}
            isEdited={configToEdit.machineLearning.autoStack.maxSpanSeconds !==
              config.machineLearning.autoStack.maxSpanSeconds}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_auto_stack_max_assets')}
            description={$t('admin.machine_learning_auto_stack_max_assets_description')}
            key="machineLearning.autoStack.maxAssets"
            bind:value={configToEdit.machineLearning.autoStack.maxAssets}
            step="1"
            min={2}
            max={100}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.autoStack.enabled}
            isEdited={configToEdit.machineLearning.autoStack.maxAssets !== config.machineLearning.autoStack.maxAssets}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_auto_stack_max_distance')}
            description={$t('admin.machine_learning_auto_stack_max_distance_description')}
            key="machineLearning.autoStack.maxDistance"
            bind:value={configToEdit.machineLearning.autoStack.maxDistance}
            step="0.005"
            min={0.001}
            max={0.2}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.autoStack.enabled}
            isEdited={configToEdit.machineLearning.autoStack.maxDistance !==
              config.machineLearning.autoStack.maxDistance}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_auto_stack_max_face_shift')}
            description={$t('admin.machine_learning_auto_stack_max_face_shift_description')}
            key="machineLearning.autoStack.maxFaceShift"
            bind:value={configToEdit.machineLearning.autoStack.maxFaceShift}
            step="0.01"
            min={0}
            max={1}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.autoStack.enabled}
            isEdited={configToEdit.machineLearning.autoStack.maxFaceShift !==
              config.machineLearning.autoStack.maxFaceShift}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_auto_stack_max_face_size_change')}
            description={$t('admin.machine_learning_auto_stack_max_face_size_change_description')}
            key="machineLearning.autoStack.maxFaceSizeChange"
            bind:value={configToEdit.machineLearning.autoStack.maxFaceSizeChange}
            step="0.01"
            min={0}
            max={1}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.autoStack.enabled}
            isEdited={configToEdit.machineLearning.autoStack.maxFaceSizeChange !==
              config.machineLearning.autoStack.maxFaceSizeChange}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_auto_stack_max_yaw_change')}
            description={$t('admin.machine_learning_auto_stack_max_yaw_change_description')}
            key="machineLearning.autoStack.maxYawChange"
            bind:value={configToEdit.machineLearning.autoStack.maxYawChange}
            step="1"
            min={0}
            max={180}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.autoStack.enabled}
            isEdited={configToEdit.machineLearning.autoStack.maxYawChange !==
              config.machineLearning.autoStack.maxYawChange}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_auto_stack_max_smile_change')}
            description={$t('admin.machine_learning_auto_stack_max_smile_change_description')}
            key="machineLearning.autoStack.maxSmileChange"
            bind:value={configToEdit.machineLearning.autoStack.maxSmileChange}
            step="0.05"
            min={0}
            max={1}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.autoStack.enabled}
            isEdited={configToEdit.machineLearning.autoStack.maxSmileChange !==
              config.machineLearning.autoStack.maxSmileChange}
          />
        </div>
      </SettingAccordion>

      <SettingAccordion
        key="facial-recognition"
        title={$t('admin.machine_learning_facial_recognition')}
        subtitle={$t('admin.machine_learning_facial_recognition_description')}
      >
        <div class="ms-4 mt-4 flex flex-col gap-4">
          <SettingSwitch
            title={$t('admin.machine_learning_facial_recognition_setting')}
            subtitle={$t('admin.machine_learning_facial_recognition_setting_description')}
            key="machineLearning.facialRecognition.enabled"
            bind:checked={configToEdit.machineLearning.facialRecognition.enabled}
            disabled={!configToEdit.machineLearning.enabled}
          />

          <hr />

          <SettingSelect
            label={$t('admin.machine_learning_facial_recognition_model')}
            desc={$t('admin.machine_learning_facial_recognition_model_description')}
            name="facial-recognition-model"
            key="machineLearning.facialRecognition.modelName"
            bind:value={configToEdit.machineLearning.facialRecognition.modelName}
            options={[
              { value: 'antelopev2', text: 'antelopev2' },
              { value: 'buffalo_l', text: 'buffalo_l' },
              { value: 'buffalo_m', text: 'buffalo_m' },
              { value: 'buffalo_s', text: 'buffalo_s' },
            ]}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.facialRecognition.enabled}
            isEdited={configToEdit.machineLearning.facialRecognition.modelName !==
              config.machineLearning.facialRecognition.modelName}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_min_detection_score')}
            description={$t('admin.machine_learning_min_detection_score_description')}
            key="machineLearning.facialRecognition.minScore"
            bind:value={configToEdit.machineLearning.facialRecognition.minScore}
            step="0.01"
            min={0.1}
            max={1}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.facialRecognition.enabled}
            isEdited={configToEdit.machineLearning.facialRecognition.minScore !==
              config.machineLearning.facialRecognition.minScore}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_max_recognition_distance')}
            description={$t('admin.machine_learning_max_recognition_distance_description')}
            key="machineLearning.facialRecognition.maxDistance"
            bind:value={configToEdit.machineLearning.facialRecognition.maxDistance}
            step="0.01"
            min={0.1}
            max={2}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.facialRecognition.enabled}
            isEdited={configToEdit.machineLearning.facialRecognition.maxDistance !==
              config.machineLearning.facialRecognition.maxDistance}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_min_recognized_faces')}
            description={$t('admin.machine_learning_min_recognized_faces_description')}
            key="machineLearning.facialRecognition.minFaces"
            bind:value={configToEdit.machineLearning.facialRecognition.minFaces}
            step="1"
            min={1}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.facialRecognition.enabled}
            isEdited={configToEdit.machineLearning.facialRecognition.minFaces !==
              config.machineLearning.facialRecognition.minFaces}
          />

          <hr />

          <SettingSwitch
            title={$t('admin.machine_learning_face_rotation_retry')}
            subtitle={$t('admin.machine_learning_face_rotation_retry_description')}
            key="machineLearning.facialRecognition.rotationRetry.enabled"
            bind:checked={configToEdit.machineLearning.facialRecognition.rotationRetry.enabled}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.facialRecognition.enabled}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_face_rotation_retry_min_score')}
            description={$t('admin.machine_learning_face_rotation_retry_min_score_description')}
            key="machineLearning.facialRecognition.rotationRetry.minScore"
            bind:value={configToEdit.machineLearning.facialRecognition.rotationRetry.minScore}
            step="0.01"
            min={0.1}
            max={1}
            disabled={!configToEdit.machineLearning.enabled ||
              !configToEdit.machineLearning.facialRecognition.enabled ||
              !configToEdit.machineLearning.facialRecognition.rotationRetry.enabled}
            isEdited={configToEdit.machineLearning.facialRecognition.rotationRetry.minScore !==
              config.machineLearning.facialRecognition.rotationRetry.minScore}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_face_rotation_retry_min_candidate_score')}
            description={$t('admin.machine_learning_face_rotation_retry_min_candidate_score_description')}
            key="machineLearning.facialRecognition.rotationRetry.minCandidateScore"
            bind:value={configToEdit.machineLearning.facialRecognition.rotationRetry.minCandidateScore}
            step="0.01"
            min={0.05}
            max={1}
            disabled={!configToEdit.machineLearning.enabled ||
              !configToEdit.machineLearning.facialRecognition.enabled ||
              !configToEdit.machineLearning.facialRecognition.rotationRetry.enabled}
            isEdited={configToEdit.machineLearning.facialRecognition.rotationRetry.minCandidateScore !==
              config.machineLearning.facialRecognition.rotationRetry.minCandidateScore}
          />
        </div>
      </SettingAccordion>

      <SettingAccordion
        key="person-suggestions"
        title={$t('admin.machine_learning_person_suggestions')}
        subtitle={$t('admin.machine_learning_person_suggestions_description')}
      >
        <div class="ms-4 mt-4 flex flex-col gap-4">
          <SettingSwitch
            title={$t('admin.machine_learning_person_suggestions_enabled')}
            subtitle={$t('admin.machine_learning_person_suggestions_enabled_description')}
            key="machineLearning.personSuggestions.enabled"
            bind:checked={configToEdit.machineLearning.personSuggestions.enabled}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.facialRecognition.enabled}
          />

          <hr />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_person_suggestions_min_score')}
            description={$t('admin.machine_learning_person_suggestions_min_score_description')}
            key="machineLearning.personSuggestions.minScore"
            bind:value={configToEdit.machineLearning.personSuggestions.minScore}
            step="0.01"
            min={0}
            max={1}
            disabled={!configToEdit.machineLearning.enabled ||
              !configToEdit.machineLearning.facialRecognition.enabled ||
              !configToEdit.machineLearning.personSuggestions.enabled}
            isEdited={configToEdit.machineLearning.personSuggestions.minScore !==
              config.machineLearning.personSuggestions.minScore}
          />
        </div>
      </SettingAccordion>

      <SettingAccordion
        key="face-attributes"
        title={$t('admin.machine_learning_face_attributes')}
        subtitle={$t('admin.machine_learning_face_attributes_description')}
      >
        <div class="mt-4 ml-4 flex flex-col gap-4">
          <SettingSwitch
            title={$t('admin.machine_learning_face_attributes_setting')}
            subtitle={$t('admin.machine_learning_face_attributes_setting_description')}
            key="machineLearning.faceAttributes.enabled"
            bind:checked={configToEdit.machineLearning.faceAttributes.enabled}
            disabled={!configToEdit.machineLearning.enabled}
          />
        </div>
      </SettingAccordion>

      <SettingAccordion
        key="pet-recognition"
        title={$t('admin.machine_learning_pet_recognition')}
        subtitle={$t('admin.machine_learning_pet_recognition_description')}
      >
        <div class="ms-4 mt-4 flex flex-col gap-4">
          <SettingSwitch
            title={$t('admin.machine_learning_pet_recognition_enabled')}
            subtitle={$t('admin.machine_learning_pet_recognition_enabled_description')}
            key="machineLearning.petRecognition.enabled"
            bind:checked={configToEdit.machineLearning.petRecognition.enabled}
            disabled={!configToEdit.machineLearning.enabled}
          />

          <hr />

          <SettingSelect
            label={$t('admin.machine_learning_pet_recognition_detection_model')}
            desc={$t('admin.machine_learning_pet_recognition_detection_model_description')}
            name="pet-detection-model"
            key="machineLearning.petRecognition.detectionModelName"
            bind:value={configToEdit.machineLearning.petRecognition.detectionModelName}
            options={[
              { value: 'rfdetr-nano', text: $t('admin.machine_learning_pet_recognition_detection_model_nano') },
              { value: 'rfdetr-small', text: $t('admin.machine_learning_pet_recognition_detection_model_small') },
            ]}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.petRecognition.enabled}
            isEdited={configToEdit.machineLearning.petRecognition.detectionModelName !==
              config.machineLearning.petRecognition.detectionModelName}
          />

          <SettingSelect
            label={$t('admin.machine_learning_pet_recognition_model')}
            desc={$t('admin.machine_learning_pet_recognition_model_description')}
            name="pet-recognition-model"
            key="machineLearning.petRecognition.modelName"
            bind:value={configToEdit.machineLearning.petRecognition.modelName}
            options={[
              { value: 'pet-recognition-small', text: $t('admin.machine_learning_pet_recognition_model_small') },
              { value: 'pet-recognition-base', text: $t('admin.machine_learning_pet_recognition_model_base') },
              { value: 'pet-recognition-large', text: $t('admin.machine_learning_pet_recognition_model_large') },
            ]}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.petRecognition.enabled}
            isEdited={configToEdit.machineLearning.petRecognition.modelName !==
              config.machineLearning.petRecognition.modelName}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_pet_recognition_min_score')}
            description={$t('admin.machine_learning_pet_recognition_min_score_description')}
            key="machineLearning.petRecognition.minScore"
            bind:value={configToEdit.machineLearning.petRecognition.minScore}
            step="0.01"
            min={0.1}
            max={1}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.petRecognition.enabled}
            isEdited={configToEdit.machineLearning.petRecognition.minScore !==
              config.machineLearning.petRecognition.minScore}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_pet_recognition_max_distance')}
            description={$t('admin.machine_learning_pet_recognition_max_distance_description')}
            key="machineLearning.petRecognition.maxDistance"
            bind:value={configToEdit.machineLearning.petRecognition.maxDistance}
            step="0.01"
            min={0.1}
            max={2}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.petRecognition.enabled}
            isEdited={configToEdit.machineLearning.petRecognition.maxDistance !==
              config.machineLearning.petRecognition.maxDistance}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_pet_recognition_min_faces')}
            description={$t('admin.machine_learning_pet_recognition_min_faces_description')}
            key="machineLearning.petRecognition.minFaces"
            bind:value={configToEdit.machineLearning.petRecognition.minFaces}
            step="1"
            min={1}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.petRecognition.enabled}
            isEdited={configToEdit.machineLearning.petRecognition.minFaces !==
              config.machineLearning.petRecognition.minFaces}
          />
        </div>
      </SettingAccordion>

      <SettingAccordion
        key="ocr"
        title={$t('admin.machine_learning_ocr')}
        subtitle={$t('admin.machine_learning_ocr_description')}
      >
        <div class="mt-4 ml-4 flex flex-col gap-4">
          <SettingSwitch
            title={$t('admin.machine_learning_ocr_enabled')}
            subtitle={$t('admin.machine_learning_ocr_enabled_description')}
            key="machineLearning.ocr.enabled"
            bind:checked={configToEdit.machineLearning.ocr.enabled}
            disabled={!configToEdit.machineLearning.enabled}
          />

          <hr />

          <SettingSelect
            label={$t('admin.machine_learning_ocr_model')}
            desc={$t('admin.machine_learning_ocr_model_description')}
            name="ocr-model"
            key="machineLearning.ocr.modelName"
            bind:value={configToEdit.machineLearning.ocr.modelName}
            options={[
              {
                text: 'PP-OCRv6_medium (Chinese, Japanese, English and other Latin script languages)',
                value: 'PP-OCRv6_medium',
              },
              {
                text: 'PP-OCRv6_small (Chinese, Japanese, English and other Latin script languages)',
                value: 'PP-OCRv6_small',
              },
              { text: 'PP-OCRv6_tiny (Chinese, English and other Latin script languages)', value: 'PP-OCRv6_tiny' },
              { text: 'PP-OCRv5_server (Chinese, Japanese and English)', value: 'PP-OCRv5_server' },
              { text: 'PP-OCRv5_mobile (Chinese, Japanese and English)', value: 'PP-OCRv5_mobile' },
              { text: 'PP-OCRv5_mobile (English-only)', value: 'EN__PP-OCRv5_mobile' },
              { text: 'PP-OCRv5_mobile (Greek and English)', value: 'EL__PP-OCRv5_mobile' },
              { text: 'PP-OCRv5_mobile (Korean and English)', value: 'KOREAN__PP-OCRv5_mobile' },
              { text: 'PP-OCRv5_mobile (Latin script languages)', value: 'LATIN__PP-OCRv5_mobile' },
              { text: 'PP-OCRv5_mobile (Russian, Belarusian, Ukrainian and English)', value: 'ESLAV__PP-OCRv5_mobile' },
              { text: 'PP-OCRv5_mobile (Thai and English)', value: 'TH__PP-OCRv5_mobile' },
            ]}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.ocr.enabled}
            isEdited={configToEdit.machineLearning.ocr.modelName !== config.machineLearning.ocr.modelName}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_ocr_min_detection_score')}
            description={$t('admin.machine_learning_ocr_min_detection_score_description')}
            key="machineLearning.ocr.minDetectionScore"
            bind:value={configToEdit.machineLearning.ocr.minDetectionScore}
            step="0.1"
            min={0.1}
            max={1}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.ocr.enabled}
            isEdited={configToEdit.machineLearning.ocr.minDetectionScore !==
              config.machineLearning.ocr.minDetectionScore}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_ocr_min_recognition_score')}
            description={$t('admin.machine_learning_ocr_min_score_recognition_description')}
            key="machineLearning.ocr.minRecognitionScore"
            bind:value={configToEdit.machineLearning.ocr.minRecognitionScore}
            step="0.1"
            min={0.1}
            max={1}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.ocr.enabled}
            isEdited={configToEdit.machineLearning.ocr.minRecognitionScore !==
              config.machineLearning.ocr.minRecognitionScore}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_ocr_max_resolution')}
            description={$t('admin.machine_learning_ocr_max_resolution_description')}
            key="machineLearning.ocr.maxResolution"
            bind:value={configToEdit.machineLearning.ocr.maxResolution}
            min={1}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.ocr.enabled}
            isEdited={configToEdit.machineLearning.ocr.maxResolution !== config.machineLearning.ocr.maxResolution}
          />
        </div>
      </SettingAccordion>

      <SettingAccordion
        key="video-frame-analysis"
        title={$t('admin.machine_learning_video_frame_analysis')}
        subtitle={$t('admin.machine_learning_video_frame_analysis_description')}
      >
        <div class="ms-4 mt-4 flex flex-col gap-4">
          <SettingSwitch
            title={$t('admin.machine_learning_video_frame_analysis_enabled')}
            subtitle={$t('admin.machine_learning_video_frame_analysis_enabled_description')}
            key="machineLearning.videoFrameAnalysis.enabled"
            bind:checked={configToEdit.machineLearning.videoFrameAnalysis.enabled}
            disabled={!configToEdit.machineLearning.enabled}
          />

          <hr />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_video_frame_analysis_frame_density')}
            description={$t('admin.machine_learning_video_frame_analysis_frame_density_description')}
            key="machineLearning.videoFrameAnalysis.frameDensity"
            bind:value={configToEdit.machineLearning.videoFrameAnalysis.frameDensity}
            step="0.1"
            min={0.1}
            max={10}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.videoFrameAnalysis.enabled}
            isEdited={configToEdit.machineLearning.videoFrameAnalysis.frameDensity !==
              config.machineLearning.videoFrameAnalysis.frameDensity}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_video_frame_analysis_min_frame_interval')}
            description={$t('admin.machine_learning_video_frame_analysis_min_frame_interval_description')}
            key="machineLearning.videoFrameAnalysis.minFrameInterval"
            bind:value={configToEdit.machineLearning.videoFrameAnalysis.minFrameInterval}
            step="0.5"
            min={0.5}
            max={600}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.videoFrameAnalysis.enabled}
            isEdited={configToEdit.machineLearning.videoFrameAnalysis.minFrameInterval !==
              config.machineLearning.videoFrameAnalysis.minFrameInterval}
          />

          <SettingInputField
            inputType={SettingInputFieldType.NUMBER}
            label={$t('admin.machine_learning_video_frame_analysis_max_frames')}
            description={$t('admin.machine_learning_video_frame_analysis_max_frames_description')}
            key="machineLearning.videoFrameAnalysis.maxFrames"
            bind:value={configToEdit.machineLearning.videoFrameAnalysis.maxFrames}
            step="1"
            min={1}
            max={200}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.videoFrameAnalysis.enabled}
            isEdited={configToEdit.machineLearning.videoFrameAnalysis.maxFrames !==
              config.machineLearning.videoFrameAnalysis.maxFrames}
          />

          <SettingSwitch
            title={$t('admin.machine_learning_video_frame_analysis_detect_faces')}
            subtitle={$t('admin.machine_learning_video_frame_analysis_detect_faces_description')}
            key="machineLearning.videoFrameAnalysis.detectFaces"
            bind:checked={configToEdit.machineLearning.videoFrameAnalysis.detectFaces}
            disabled={!configToEdit.machineLearning.enabled ||
              !configToEdit.machineLearning.videoFrameAnalysis.enabled ||
              !configToEdit.machineLearning.facialRecognition.enabled}
          />

          <SettingSwitch
            title={$t('admin.machine_learning_video_frame_analysis_create_people')}
            subtitle={$t('admin.machine_learning_video_frame_analysis_create_people_description')}
            key="machineLearning.videoFrameAnalysis.createPeople"
            bind:checked={configToEdit.machineLearning.videoFrameAnalysis.createPeople}
            disabled={!configToEdit.machineLearning.enabled ||
              !configToEdit.machineLearning.videoFrameAnalysis.enabled ||
              !configToEdit.machineLearning.facialRecognition.enabled ||
              !configToEdit.machineLearning.videoFrameAnalysis.detectFaces}
          />
        </div>
      </SettingAccordion>

      <SettingAccordion
        key="video-transcription"
        title={$t('admin.machine_learning_video_transcription')}
        subtitle={$t('admin.machine_learning_video_transcription_description')}
      >
        <div class="ms-4 mt-4 flex flex-col gap-4">
          <SettingSwitch
            title={$t('admin.machine_learning_video_transcription_enabled')}
            subtitle={$t('admin.machine_learning_video_transcription_enabled_description')}
            key="machineLearning.videoTranscription.enabled"
            bind:checked={configToEdit.machineLearning.videoTranscription.enabled}
            disabled={!configToEdit.machineLearning.enabled}
          />

          <hr />

          <SettingInputField
            inputType={SettingInputFieldType.TEXT}
            label={$t('admin.machine_learning_video_transcription_model')}
            description={$t('admin.machine_learning_video_transcription_model_description')}
            key="machineLearning.videoTranscription.modelName"
            bind:value={configToEdit.machineLearning.videoTranscription.modelName}
            required={true}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.videoTranscription.enabled}
            isEdited={configToEdit.machineLearning.videoTranscription.modelName !==
              config.machineLearning.videoTranscription.modelName}
          />

          <SettingInputField
            inputType={SettingInputFieldType.TEXT}
            label={$t('admin.machine_learning_video_transcription_language')}
            description={$t('admin.machine_learning_video_transcription_language_description')}
            key="machineLearning.videoTranscription.language"
            bind:value={configToEdit.machineLearning.videoTranscription.language}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.videoTranscription.enabled}
            isEdited={configToEdit.machineLearning.videoTranscription.language !==
              config.machineLearning.videoTranscription.language}
          />

          <SettingSelect
            label={$t('admin.machine_learning_video_transcription_compute_type')}
            desc={$t('admin.machine_learning_video_transcription_compute_type_description')}
            name="transcription-compute-type"
            key="machineLearning.videoTranscription.computeType"
            bind:value={configToEdit.machineLearning.videoTranscription.computeType}
            options={[
              {
                value: TranscriptionComputeType.Auto,
                text: $t('admin.machine_learning_video_transcription_compute_type_auto'),
              },
              { value: TranscriptionComputeType.Int8, text: 'int8' },
              { value: TranscriptionComputeType.Int8Float16, text: 'int8_float16' },
              { value: TranscriptionComputeType.Float16, text: 'float16' },
              { value: TranscriptionComputeType.Float32, text: 'float32' },
            ]}
            disabled={!configToEdit.machineLearning.enabled || !configToEdit.machineLearning.videoTranscription.enabled}
            isEdited={configToEdit.machineLearning.videoTranscription.computeType !==
              config.machineLearning.videoTranscription.computeType}
          />
        </div>
      </SettingAccordion>
      <SystemConfigButtonRow bind:configToEdit keys={['machineLearning']} />
    </form>
  </div>
</div>
