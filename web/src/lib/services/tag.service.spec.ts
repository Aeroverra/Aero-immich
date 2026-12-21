import { Route } from '#lib/route.ts';
import { handleMoveTag, handleUpdateTagPath, parseTagPath } from '#lib/services/tag.service.ts';
import { TreeNode } from '#lib/utils/tree-utils.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { modalManager, toastManager } from '@immich/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
});

/** People, People/Christina, People/Christina/Kids and Friends */
const addTree = (data: MockData) => {
  const people = factory.tag({ name: 'People' });
  const christina = factory.tag({ name: 'Christina', value: 'People/Christina', parentId: people.id });
  const kids = factory.tag({ name: 'Kids', value: 'People/Christina/Kids', parentId: christina.id });
  const friends = factory.tag({ name: 'Friends' });
  data.addTags([people, christina, kids, friends]);
  return { people, christina, kids, friends };
};

const toTree = (data: MockData) => TreeNode.fromTags(data.tagList());

const confirmDialog = (confirmed: boolean) =>
  vi
    .spyOn(modalManager, 'showDialog')
    .mockReturnValue(Promise.resolve(confirmed) as ReturnType<typeof modalManager.showDialog>);

describe('parseTagPath', () => {
  it('drops stray slashes and spaces around the parts', () => {
    expect(parseTagPath(' /People// Family /Christina/ ')).toEqual(['People', 'Family', 'Christina']);
    expect(parseTagPath('  ')).toEqual([]);
  });
});

describe('handleUpdateTagPath', () => {
  test('renames in place when the parent path stays the same', async ({ data, api }) => {
    const { christina } = addTree(data);

    await expect(
      handleUpdateTagPath(toTree(data).traverse('People/Christina'), 'People/Chris', { color: null }),
    ).resolves.toBe(true);

    expect(api.upsertTags).not.toHaveBeenCalled();
    expect(api.updateTag).toHaveBeenCalledWith({ params: { id: christina.id }, body: { color: null, name: 'Chris' } });
  });

  test('moves under another parent, creating the parent path first', async ({ data, api }) => {
    const { christina, kids } = addTree(data);

    await handleUpdateTagPath(toTree(data).traverse('People/Christina'), 'Friends/Family/Christina');

    expect(api.upsertTags).toHaveBeenCalledWith({ body: { tags: ['Friends/Family'] } });
    const family = data.tagList().find(({ value }) => value === 'Friends/Family')!;
    expect(api.updateTag).toHaveBeenCalledWith({
      params: { id: christina.id },
      body: { name: 'Christina', parentId: family.id },
    });
    expect(data.getTag(kids.id)?.value).toBe('Friends/Family/Christina/Kids');
  });

  test('moves to the top level for a plain name', async ({ data, api }) => {
    const { christina } = addTree(data);

    await handleUpdateTagPath(toTree(data).traverse('People/Christina'), 'Christina');

    expect(api.upsertTags).not.toHaveBeenCalled();
    expect(api.updateTag).toHaveBeenCalledWith({
      params: { id: christina.id },
      body: { name: 'Christina', parentId: null },
    });
  });

  test('refuses to move a tag into itself or its children, and an empty name', async ({ data, api }) => {
    addTree(data);
    const danger = vi.spyOn(toastManager, 'danger');
    const christina = toTree(data).traverse('People/Christina');

    await expect(handleUpdateTagPath(christina, 'People/Christina/Kids/Christina')).resolves.toBe(false);
    await expect(handleUpdateTagPath(christina, ' / ')).resolves.toBe(false);

    expect(danger).toHaveBeenCalledWith('errors.tag_move_into_itself');
    expect(danger).toHaveBeenCalledWith('errors.tag_name_required');
    expect(api.upsertTags).not.toHaveBeenCalled();
    expect(api.updateTag).not.toHaveBeenCalled();
  });

  test('follows the tag on screen when it or a parent moves', async ({ data, router, api }) => {
    const { christina, friends } = addTree(data);
    await router.goto(Route.tags({ path: 'People/Christina/Kids' }));

    await handleUpdateTagPath(toTree(data).traverse('People/Christina'), 'Friends/Christina', {
      currentPath: 'People/Christina/Kids',
    });

    expect(api.upsertTags).toHaveBeenCalledWith({ body: { tags: ['Friends'] } });
    expect(api.updateTag).toHaveBeenCalledWith({
      params: { id: christina.id },
      body: { name: 'Christina', parentId: friends.id },
    });
    expect(router.url.href).toBe(new URL(Route.tags({ path: 'Friends/Christina/Kids' }), router.url).href);
  });

  test('stays on a tag elsewhere in the tree', async ({ data, router, api }) => {
    const { christina } = addTree(data);
    await router.goto(Route.tags({ path: 'Friends' }));

    await handleUpdateTagPath(toTree(data).traverse('People/Christina'), 'Christina', { currentPath: 'Friends' });

    expect(api.updateTag).toHaveBeenCalledWith({
      params: { id: christina.id },
      body: { name: 'Christina', parentId: null },
    });
    expect(router.url.href).toBe(new URL(Route.tags({ path: 'Friends' }), router.url).href);
  });
});

describe('handleMoveTag', () => {
  test('moves a dragged tag under the target after confirming', async ({ data, api }) => {
    const { christina, friends } = addTree(data);
    const showDialog = confirmDialog(true);
    const tree = toTree(data);

    await handleMoveTag(tree.traverse('People/Christina'), tree.traverse('Friends'));

    expect(showDialog).toHaveBeenCalledWith(expect.objectContaining({ title: 'tag_move_confirm' }));
    expect(api.upsertTags).toHaveBeenCalledWith({ body: { tags: ['Friends'] } });
    expect(api.updateTag).toHaveBeenCalledWith({
      params: { id: christina.id },
      body: { name: 'Christina', parentId: friends.id },
    });
  });

  test('moves to the top level when dropped on the tree root', async ({ data, api }) => {
    const { christina } = addTree(data);
    const showDialog = confirmDialog(true);
    const tree = toTree(data);

    await handleMoveTag(tree.traverse('People/Christina'), tree);

    expect(showDialog).toHaveBeenCalledWith(expect.objectContaining({ title: 'tag_move_to_top_level_confirm' }));
    expect(api.updateTag).toHaveBeenCalledWith({
      params: { id: christina.id },
      body: { name: 'Christina', parentId: null },
    });
  });

  test('does nothing when cancelled, or for a drop on its own parent or child', async ({ data, api }) => {
    addTree(data);
    const showDialog = confirmDialog(false);
    const tree = toTree(data);

    await handleMoveTag(tree.traverse('People/Christina'), tree.traverse('Friends'));
    await handleMoveTag(tree.traverse('People/Christina'), tree.traverse('People'));
    await handleMoveTag(tree.traverse('People'), tree.traverse('People/Christina/Kids'));

    expect(showDialog).toHaveBeenCalledOnce();
    expect(api.updateTag).not.toHaveBeenCalled();
  });
});
