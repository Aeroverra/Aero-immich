<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { ClassValue } from 'svelte/elements';

  interface Props {
    id: string;
    selected: boolean;
    onclick: () => void;
    leading: Snippet;
    children: Snippet;
    trailing?: Snippet;
    compact?: boolean;
    class?: ClassValue;
  }

  let { id, selected, onclick, leading, children, trailing, compact = false, class: className }: Props = $props();
</script>

<!-- the focus stays in the search field, which handles the keys -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  {id}
  role="option"
  tabindex="-1"
  aria-selected={selected}
  class={[
    'flex w-full cursor-pointer items-center gap-3 px-5 py-1 text-black hover:bg-gray-100 aria-selected:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-500/30 dark:aria-selected:bg-gray-500/30',
    compact ? 'min-h-10 sm:min-h-9' : 'min-h-11',
    className,
  ]}
  onmousedown={(event) => event.preventDefault()}
  {onclick}
>
  <span class="shrink-0">{@render leading()}</span>
  <span class="flex min-w-0 flex-1 items-baseline gap-2">{@render children()}</span>
  {@render trailing?.()}
</div>
