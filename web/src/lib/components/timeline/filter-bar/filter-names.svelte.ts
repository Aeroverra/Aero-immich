import { queryClient } from '#lib/queries/client.ts';
import { getPersonQuery } from '#lib/queries/person.query.ts';
import { getAllTagsQuery } from '#lib/queries/tag.query.ts';
import type { PageFilter } from '#lib/utils/page-filter.ts';
import { SvelteMap } from 'svelte/reactivity';
import { getIds, type IdField } from './filter-menus.ts';

/** The names of the people and tags in the filter, which only holds their ids */
export class FilterNames {
  #names = new SvelteMap<string, string>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  #requested = new Set<string>();

  get(_field: IdField, id: string) {
    return this.#names.get(id);
  }

  add(items: { id?: string; value: string | null }[]) {
    for (const { id, value } of items) {
      if (id && value) {
        this.#names.set(id, value);
      }
    }
  }

  async load(filter: PageFilter) {
    const missing = (field: IdField) => {
      const { include, exclude } = getIds(filter, field);
      return [...include, ...exclude].filter((id) => !this.#names.has(id) && !this.#requested.has(id));
    };

    const personIds = missing('personIds');
    const tagIds = missing('tagIds');
    for (const id of [...personIds, ...tagIds]) {
      this.#requested.add(id);
    }

    await Promise.all([
      ...personIds.map(async (id) => {
        const person = await queryClient.query(getPersonQuery(id)).catch(() => undefined);
        this.add([{ id, value: person?.name ?? null }]);
      }),
      tagIds.length > 0 && this.#loadTags(),
    ]);
  }

  async #loadTags() {
    const tags = await queryClient.query(getAllTagsQuery()).catch(() => []);
    this.add(tags.map(({ id, value }) => ({ id, value })));
  }
}
