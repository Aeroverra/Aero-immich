import SchemaConfiguration from '#lib/components/SchemaConfiguration.svelte';
import SchemaPersonPicker from '#lib/components/SchemaPersonPicker.svelte';
import type { JSONSchemaProperty } from '#lib/types.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const ann = factory.person({ id: 'ann', name: 'Ann', thumbnailPath: '' });
const bob = factory.person({ id: 'bob', name: 'Bob', thumbnailPath: '' });
const unnamed = factory.person({ id: 'unnamed', name: '', thumbnailPath: '' });

const schema: JSONSchemaProperty = {
  type: 'object',
  properties: {
    people: { type: 'string', array: true, title: 'People', uiHint: { type: 'PersonId' } },
  },
};

const selected = () => page.getByTestId('person-picker-selected');
const choose = () => page.getByRole('button', { name: 'choose', exact: true });

test('shows the chosen people by name, also the ones that are gone', async ({ data, settle }) => {
  data.addPeople([ann, bob, unnamed]);

  await render(SchemaConfiguration, { schema, config: { people: ['ann', 'unnamed', 'gone'] }, root: true });
  await settle();

  await expect.element(selected().getByText('Ann', { exact: true })).toBeVisible();
  await expect.element(selected().getByText('no_name', { exact: true })).toBeVisible();
  await expect.element(selected().getByText('unknown', { exact: true })).toBeVisible();
  await expect.element(selected().getByText('Bob', { exact: true })).not.toBeInTheDocument();
});

test('removes a person from the list', async ({ data, settle }) => {
  data.addPeople([ann, bob]);

  await render(SchemaPersonPicker, { label: 'People', personIds: ['ann', 'bob'], array: true });
  await settle();
  await expect.element(selected().getByText('Ann', { exact: true })).toBeVisible();
  await selected().getByRole('button', { name: 'remove' }).first().click();

  await expect.element(selected().getByText('Ann', { exact: true })).not.toBeInTheDocument();
  await expect.element(selected().getByText('Bob', { exact: true })).toBeVisible();
});

test('offers to choose people when none are chosen yet', async ({ data, settle }) => {
  data.addPeople([ann]);

  await render(SchemaConfiguration, { schema, config: {}, root: true });
  await settle();

  await expect.element(choose()).toBeVisible();
  await expect.element(selected()).not.toBeInTheDocument();
});
