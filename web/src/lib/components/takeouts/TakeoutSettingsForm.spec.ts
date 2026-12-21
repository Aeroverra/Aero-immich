import en from '#i18n/en.json';
import TakeoutSettingsForm from '#lib/components/takeouts/TakeoutSettingsForm.svelte';
import { takeoutFactory } from '#test/common/takeout-factories.ts';
import { renderWithTooltips } from '#test/unit/helpers.ts';
import { addMessages, init } from 'svelte-i18n';
import { beforeAll, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';

const inputValues = () =>
  page
    .getByRole('textbox')
    .elements()
    .map((input) => (input as HTMLInputElement).value);

describe('TakeoutSettingsForm component', () => {
  const settings = (customTags: string[]) => takeoutFactory.settings({ customTags });

  beforeAll(async () => {
    addMessages('en', en);
    await init({ fallbackLocale: 'en', initialLocale: 'en' });
  });

  it('lists {email} among the variables of the custom tags', async () => {
    await renderWithTooltips(TakeoutSettingsForm, { settings: settings([]) });

    await expect.element(page.getByText('{date} · {user} · {email} · {start}', { exact: true })).toBeInTheDocument();
  });

  it('resets the custom tags to the export date and the whole Google account email', async () => {
    // two Google accounts with the same name before the @ were both tagged "aeroverra" by {user}
    await renderWithTooltips(TakeoutSettingsForm, { settings: settings(['Mine']) });
    await expect.poll(inputValues).toContain('Mine');

    await page.getByRole('button', { name: 'Reset to default', exact: true }).click();

    await expect.poll(inputValues).toContain('Source/Google Photos/{date} {email}');
  });
});
