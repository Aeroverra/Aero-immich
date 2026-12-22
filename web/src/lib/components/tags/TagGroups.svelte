<script lang="ts">
  import { Route } from '#lib/route.ts';
  import { groupTagsByParent, tagName, tagTextColor } from '#lib/utils/tag-tree.ts';
  import type { TagResponseDto } from '@immich/sdk';
  import { Badge, Link } from '@immich/ui';
  import { t } from 'svelte-i18n';

  type Props = {
    tags: TagResponseDto[];
    onRemove?: (tag: TagResponseDto) => void;
    /** tags on some of the assets only, shown in a muted color */
    partialIds?: ReadonlySet<string>;
    /** the tooltip of a chip, its full path when there is none */
    getTitle?: (tag: TagResponseDto) => string | undefined;
    /** the chips link to the tag pages */
    link?: boolean;
  };

  let { tags, onRemove, partialIds, getTitle, link = false }: Props = $props();

  const groups = $derived(groupTagsByParent(tags));
</script>

<!-- tags under the same parent share one line with its path, so each chip only needs the last part of its name -->
<div class="flex flex-col gap-2">
  {#each groups as group (group.parent)}
    <div class="flex flex-col gap-1" data-testid="tag-group">
      {#if group.parent}
        <p class="truncate text-xs text-gray-500 dark:text-gray-400" title={group.parent}>
          {group.parent.replaceAll('/', ' › ')}
        </p>
      {/if}
      <div class="flex flex-wrap gap-1">
        {#each group.tags as tag (tag.id)}
          {const title = $derived(getTitle?.(tag) ?? tag.value)}
          {const textColor = $derived(tagTextColor(tag.color))}
          <!-- a tag with a color of its own wears it, like on the tags page -->
          <Badge
            onClose={onRemove ? () => onRemove(tag) : undefined}
            size="small"
            shape="round"
            color={partialIds?.has(tag.id) ? 'secondary' : 'primary'}
            translations={{ close: $t('remove_tag') }}
            class={textColor ? '[&_a]:text-inherit [&_button]:text-inherit' : undefined}
            style={textColor
              ? `background-color: ${tag.color}; border-color: ${tag.color}; color: ${textColor}`
              : undefined}
            data-testid="tag-chip"
            data-partial={partialIds?.has(tag.id) || undefined}
          >
            {#if link}
              <Link href={Route.tags({ path: tag.value })} underline={false} class="px-2 font-light" {title}>
                {tagName(tag.value)}
              </Link>
            {:else}
              <span class="px-2 font-light" {title}>{tagName(tag.value)}</span>
            {/if}
          </Badge>
        {/each}
      </div>
    </div>
  {/each}
</div>
