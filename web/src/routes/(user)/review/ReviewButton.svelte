<script lang="ts">
  import { Button } from '@immich/ui';
  import type { ComponentProps } from 'svelte';

  type Props = ComponentProps<typeof Button> & { shortcutKey: string; label: string };

  let { shortcutKey, label, ...rest }: Props = $props();
</script>

<Button {...rest} aria-keyshortcuts={shortcutKey}>
  {label}
  <kbd
    class="ms-1 hidden rounded-sm border border-current px-1 font-mono text-xs/4 opacity-75 sm:inline-block"
    aria-hidden="true"
  >
    {shortcutKey}
  </kbd>
</Button>
