import DetailPanelSectionEditor from '#lib/components/asset-viewer/DetailPanelSectionEditor.svelte';
import { DetailPanelSection, defaultDetailPanelSections } from '#lib/utils/detail-panel-sections.ts';
import { test } from '#test/unit/fixtures.ts';
import { renderWithTooltips } from '#test/unit/helpers.ts';
import { expect, vi } from 'vitest';
import { page } from 'vitest/browser';

// i18n is not loaded here: translated parts come back as their keys
const setup = async (hidden: string[] = []) => {
  const onChange = vi.fn();
  const onReset = vi.fn();
  const onDone = vi.fn();
  await renderWithTooltips(DetailPanelSectionEditor, {
    order: defaultDetailPanelSections,
    hidden: new Set(hidden),
    onChange,
    onReset,
    onDone,
  });
  return { onChange, onReset, onDone };
};

const row = (section: DetailPanelSection) => page.getByTestId(`detail-panel-section-${section}`);
const up = (section: DetailPanelSection) => row(section).getByRole('button', { name: 'move_detail_panel_section_up' });
const down = (section: DetailPanelSection) =>
  row(section).getByRole('button', { name: 'move_detail_panel_section_down' });
const toggle = (section: DetailPanelSection, action: 'hide' | 'show') =>
  row(section).getByRole('button', { name: `${action}_detail_panel_section` });

test('lists every section in order', async () => {
  await setup();

  await expect.element(row(DetailPanelSection.Description)).toBeVisible();
  const rows = page.getByTestId('detail-panel-section-editor').getByRole('listitem').elements();
  expect(rows.map((element) => element.dataset.testid)).toEqual(
    defaultDetailPanelSections.map((section) => `detail-panel-section-${section}`),
  );
});

test('moves a section up and down with the arrows', async () => {
  const { onChange } = await setup();

  await up(DetailPanelSection.Tags).click();
  const moved = onChange.mock.calls[0][0] as DetailPanelSection[];
  expect(moved.at(-1)).toBe(DetailPanelSection.Metadata);
  expect(moved.at(-2)).toBe(DetailPanelSection.Tags);

  await down(DetailPanelSection.Description).click();
  const second = onChange.mock.calls[1][0] as DetailPanelSection[];
  expect(second.slice(0, 2)).toEqual([DetailPanelSection.Rating, DetailPanelSection.Description]);
});

test('disables moving past the ends', async () => {
  await setup();

  await expect.element(up(DetailPanelSection.Description)).toBeDisabled();
  await expect.element(down(DetailPanelSection.Tags)).toBeDisabled();
  await expect.element(down(DetailPanelSection.Description)).toBeEnabled();
});

test('moves a section with drag and drop', async () => {
  const { onChange } = await setup();

  const dataTransfer = new DataTransfer();
  const drag = (type: string, section: DetailPanelSection) =>
    row(section)
      .element()
      .dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));

  drag('dragstart', DetailPanelSection.Tags);
  drag('dragover', DetailPanelSection.Description);
  drag('drop', DetailPanelSection.Description);
  drag('dragend', DetailPanelSection.Tags);

  expect(onChange).toHaveBeenCalledOnce();
  const order = onChange.mock.calls[0][0] as DetailPanelSection[];
  expect(order.slice(0, 2)).toEqual([DetailPanelSection.Tags, DetailPanelSection.Description]);
  expect(order).toHaveLength(defaultDetailPanelSections.length);
});

test('hides and shows sections', async () => {
  const { onChange } = await setup([DetailPanelSection.Map]);

  await expect.element(toggle(DetailPanelSection.Map, 'show')).toHaveAttribute('aria-pressed', 'true');
  await toggle(DetailPanelSection.People, 'hide').click();
  expect(onChange.mock.calls[0][1]).toEqual([DetailPanelSection.Map, DetailPanelSection.People]);

  await toggle(DetailPanelSection.Map, 'show').click();
  expect(onChange.mock.calls[1][1]).toEqual([]);
});

test('resets and finishes', async () => {
  const { onReset, onDone } = await setup();

  await page.getByRole('button', { name: 'reset_to_default' }).click();
  await page.getByRole('button', { name: 'done' }).click();

  expect(onReset).toHaveBeenCalledOnce();
  expect(onDone).toHaveBeenCalledOnce();
});
