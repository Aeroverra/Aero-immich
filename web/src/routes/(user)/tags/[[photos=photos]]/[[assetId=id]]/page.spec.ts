import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import { Route } from '#lib/route.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { expect } from 'vitest';
import { page } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

test('creating a tag under the current tag shows it as a child', async ({ data, router, render, settle, app, api }) => {
  data.addTags(factory.tag({ name: 'Travel' }));
  await router.goto(Route.tags({ path: 'Travel' }));
  await render(Page, load);
  await settle();

  await app.tags.createButton.click();
  await app.tags.form.tagInput.fill('Japan');
  await app.tags.form.createButton.click();
  await settle();

  expect(api.upsertTags).toHaveBeenCalledWith({ body: { tags: ['Travel/Japan'] } });
  await expect.element(app.tags.child('Japan')).toBeVisible();
});

test('creating a hidden tag hides it right after creating it', async ({ data, router, render, settle, app, api }) => {
  data.addTags(factory.tag({ name: 'Travel' }));
  await router.goto(Route.tags({ path: 'Travel' }));
  await render(Page, load);
  await settle();

  await app.tags.createButton.click();
  await app.tags.form.tagInput.fill('Secret');
  await app.tags.form.hiddenSwitch.click();
  await app.tags.form.createButton.click();
  await settle();

  expect(api.upsertTags).toHaveBeenCalledWith({ body: { tags: ['Travel/Secret'] } });
  const secret = data.tagList().find(({ value }) => value === 'Travel/Secret')!;
  expect(api.updateTag).toHaveBeenCalledWith({ params: { id: secret.id }, body: { isHidden: true } });
  expect(secret.isHidden).toBe(true);
});

test('hiding the current tag saves it with the tag', async ({ data, router, render, settle, app, api }) => {
  const travel = factory.tag({ name: 'Travel' });
  data.addTags(travel);
  await router.goto(Route.tags({ path: 'Travel' }));
  await render(Page, load);
  await settle();

  await app.tags.editButton.click();
  await expect.element(app.tags.form.hiddenSwitch).toHaveAttribute('aria-checked', 'false');
  await app.tags.form.hiddenSwitch.click();
  await app.tags.form.saveButton.click();
  await settle();

  expect(api.updateTag).toHaveBeenCalledWith({
    params: { id: travel.id },
    body: { name: 'Travel', color: null, isHidden: true },
  });
});

test('moving the current tag by its path opens its new path', async ({ data, router, render, settle, app, api }) => {
  const travel = factory.tag({ name: 'Travel' });
  const japan = factory.tag({ name: 'Japan', value: 'Travel/Japan', parentId: travel.id });
  data.addTags([travel, japan]);
  await router.goto(Route.tags({ path: 'Travel/Japan' }));
  await render(Page, load);
  await settle();

  await app.tags.editButton.click();
  await expect.element(app.tags.form.pathInput).toHaveValue('Travel/Japan');
  await app.tags.form.pathInput.fill('Asia/Japan');
  await app.tags.form.saveButton.click();
  await settle();

  expect(api.upsertTags).toHaveBeenCalledWith({ body: { tags: ['Asia'] } });
  const asia = data.tagList().find(({ value }) => value === 'Asia')!;
  expect(api.updateTag).toHaveBeenCalledWith({
    params: { id: japan.id },
    body: { name: 'Japan', color: null, parentId: asia.id },
  });
  expect(router.url.href).toBe(new URL(Route.tags({ path: 'Asia/Japan' }), router.url).href);
  await expect.element(app.tags.explorerLink('Asia')).toBeVisible();
});

test('renaming the current tag opens its new path', async ({ data, router, render, settle, app, api }) => {
  const travel = factory.tag({ name: 'Travel' });
  data.addTags(travel);
  await router.goto(Route.tags({ path: 'Travel' }));
  await render(Page, load);
  await settle();

  await app.tags.editButton.click();
  await app.tags.form.pathInput.fill('Trips');
  await app.tags.form.saveButton.click();
  await settle();

  // isHidden only goes along when switched, so a tag hidden by its parent is not unhidden by a move
  expect(api.updateTag).toHaveBeenCalledWith({
    params: { id: travel.id },
    body: { name: 'Trips', color: null },
  });
  expect(router.url.href).toBe(new URL(Route.tags({ path: 'Trips' }), router.url).href);
  await expect.element(app.tags.explorerLink('Trips')).toBeVisible();
});

test('deleting the current tag opens its parent', async ({ data, router, render, settle, app, api }) => {
  const travel = factory.tag({ name: 'Travel' });
  const japan = factory.tag({ name: 'Japan', value: 'Travel/Japan', parentId: travel.id });
  data.addTags([travel, japan]);
  await router.goto(Route.tags({ path: 'Travel/Japan' }));
  await render(Page, load);
  await settle();

  await app.tags.deleteButton.click();
  await app.cancelButton.click();
  await settle();

  expect(api.deleteTag).not.toHaveBeenCalled();

  await app.tags.deleteButton.click();
  await app.tags.form.deleteButton.click();
  await settle();

  expect(api.deleteTag).toHaveBeenCalledWith({ params: { id: japan.id } });
  expect(router.url.href).toBe(new URL(Route.tags({ path: 'Travel' }), router.url).href);
  await expect.element(app.tags.explorerLink('Japan')).not.toBeInTheDocument();
});

test('deleting a tag names the views that use it', async ({ data, router, render, settle, app, api }) => {
  const travel = factory.tag({ name: 'Travel' });
  data.addTags(travel);
  data.serverFeatures.customViews = true;
  // the feature flags were loaded before the test changed them
  await featureFlagsManager.init();
  api.on({
    getCustomViews: () => ({ json: [factory.customView({ name: 'Trips', includeTagIds: [travel.id] })] }),
    // the view manager may load as well once the server has views
    getActiveCustomView: () => ({ json: { viewId: null, view: null, expiresAt: null } }),
  });
  await router.goto(Route.tags({ path: 'Travel' }));
  await render(Page, load);
  await settle();

  await app.tags.deleteButton.click();
  await settle();

  expect(api.getCustomViews).toHaveBeenCalledWith({ params: { tagId: travel.id } });
  // translations are keys in unit tests, so the prompt is the two keys joined
  await expect
    .element(page.getByRole('dialog').getByText('delete_tag_confirmation_prompt delete_tag_used_by_views'))
    .toBeVisible();
  await app.cancelButton.click();
  await settle();

  expect(api.deleteTag).not.toHaveBeenCalled();
});
