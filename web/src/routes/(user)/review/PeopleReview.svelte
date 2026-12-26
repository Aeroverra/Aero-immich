<script lang="ts">
  import { modalManager, shortcuts } from '@immich/ui';
  import { onDestroy, untrack } from 'svelte';
  import SuggestionReview from '../people/review/SuggestionReview.svelte';
  import { SuggestionQueue } from '../people/review/suggestion-queue.svelte.ts';

  interface Props {
    onCount: (count: number) => void;
  }

  let { onCount }: Props = $props();

  const queue = new SuggestionQueue();
  onDestroy(() => queue.stopLooking());

  $effect(() => {
    const { total } = queue;
    untrack(() => onCount(total));
  });
</script>

<svelte:window
  {@attach shortcuts(modalManager.isOpen() ? [] : [{ shortcut: { key: 'z' }, onShortcut: () => void queue.undo() }])}
/>

<div class="mx-auto flex w-full max-w-4xl flex-col gap-6 px-2 pb-8 sm:px-4">
  <SuggestionReview {queue} keyHints={{ same: 'K', different: 'X' }} />
</div>
