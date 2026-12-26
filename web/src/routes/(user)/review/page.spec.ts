import { ReviewQueue } from '#lib/constants.ts';
import { Route } from '#lib/route.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import type { MockRouter } from '#test/unit/mocks/router.ts';
import { PersonSuggestionAnswer, ReviewReason, ReviewSensitivity } from '@immich/sdk';
import { expect } from 'vitest';
import { userEvent } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

type Context = { router: MockRouter; render: Mock['render']; settle: Mock['settle'] };

const showReview = async ({ router, render, settle }: Context, params?: Parameters<typeof Route.review>[0]) => {
  await router.goto(Route.review(params));
  await render(Page, load);
  await settle();
};

const may = { queue: ReviewQueue.Months, month: '2024-05-01' };
const photo = (day: number, month = '05') =>
  factory.asset({ localDateTime: `2024-${month}-${String(day).padStart(2, '0')}T10:00:00.000Z` });

const keep = (ids: string[], isReviewed = true) => ({ body: { ids, isReviewed } });
const trash = (id: string, force = false) => ({ body: { ids: [id], force } });

test('shows how far every month is and where to go on', async ({ data, router, render, settle, app }) => {
  const [done, open, older] = [photo(1, '06'), photo(1), photo(1, '01')];
  data.addAssets([done, open, photo(2), older]).updateReviewed({ ids: [done.id], isReviewed: true });

  await showReview({ router, render, settle });

  const months = app.review.months.elements();
  // January to December, so a month is always in the same place
  expect(months.map((element) => element.dataset.month)).toEqual(['2024-01-01', '2024-05-01', '2024-06-01']);
  expect(months.map((element) => element.dataset.done)).toEqual(['false', 'false', 'true']);
  // the newest month that has something left
  await expect.element(app.review.continueLink).toHaveAttribute('href', Route.review(may));
  await expect.element(app.review.count(ReviewQueue.Months)).toHaveTextContent('3');
});

test('says so when there is nothing yet', async ({ router, render, settle, app }) => {
  await showReview({ router, render, settle });

  await expect.element(app.review.count(ReviewQueue.Months)).toHaveTextContent('0');
  expect(app.review.months.elements()).toHaveLength(0);
});

test('goes through a month with the keyboard', async ({ data, router, render, settle, app, api }) => {
  const [first, second, third] = [photo(1), photo(2), photo(3)];
  data.addAssets([first, second, third]);
  await showReview({ router, render, settle }, may);
  const { review } = app;
  await expect.element(review.photo).toHaveAttribute('data-asset', first.id);

  await userEvent.keyboard('k');
  await settle();
  expect(api.updateReviewAssets).toHaveBeenCalledWith(keep([first.id]));
  await expect.element(review.photo).toHaveAttribute('data-asset', second.id);
  await expect.element(review.count(ReviewQueue.Months)).toHaveTextContent('2');

  await userEvent.keyboard('n');
  await settle();
  await expect.element(review.photo).toHaveAttribute('data-asset', third.id);

  await userEvent.keyboard('x');
  await settle();
  expect(api.deleteAssets).toHaveBeenCalledWith(trash(third.id));
  // the skipped one is still there, and nothing was done to it
  await expect.element(review.end).toBeVisible();
  expect(data.reviewMonth('2024-05-01').assets.map(({ id }) => id)).toEqual([second.id]);

  await review.againButton.click();
  await settle();
  await expect.element(review.photo).toHaveAttribute('data-asset', second.id);
});

test('takes decisions back one after the other', async ({ data, router, render, settle, app, api }) => {
  const [first, second] = [photo(1), photo(2)];
  data.addAssets([first, second]);
  await showReview({ router, render, settle }, may);
  await expect.element(app.review.undoButton).toBeDisabled();

  await userEvent.keyboard('xk');
  await settle();
  expect(api.deleteAssets).toHaveBeenCalledWith(trash(first.id));
  expect(api.updateReviewAssets).toHaveBeenCalledWith(keep([second.id]));
  await expect.element(app.review.done).toBeVisible();

  await userEvent.keyboard('z');
  await settle();
  expect(api.updateReviewAssets).toHaveBeenCalledWith(keep([second.id], false));
  await expect.element(app.review.photo).toHaveAttribute('data-asset', second.id);

  await userEvent.keyboard('z');
  await settle();
  expect(api.restoreAssets).toHaveBeenCalledWith({ body: { ids: [first.id] } });
  await expect.element(app.review.photo).toHaveAttribute('data-asset', first.id);
  await expect.element(app.review.count(ReviewQueue.Months)).toHaveTextContent('2');
  await expect.element(app.review.undoButton).toBeDisabled();
});

test('puts a photo back when it could not be trashed', async ({ data, router, render, settle, app, api, logger }) => {
  const [first, second] = [photo(1), photo(2)];
  data.addAssets([first, second]);
  api.on({ deleteAssets: () => ({ status: 500, json: { message: 'Nope', statusCode: 500 } }) });
  await showReview({ router, render, settle }, may);

  await app.review.trashButton.click();
  await settle();

  await expect.element(app.review.photo).toHaveAttribute('data-asset', first.id);
  await expect.element(app.review.count(ReviewQueue.Months)).toHaveTextContent('2');
  expect(api.deleteAssets).toHaveBeenCalledWith(trash(first.id));
  await expect.element(app.review.undoButton).toBeDisabled();
  expect(logger.error).toHaveBeenCalled();
});

test('asks before deleting for good when the trash is off', async ({ data, router, render, settle, app, api }) => {
  const asset = photo(1);
  data.addAssets(asset);
  data.userConfig.trash.enabled = false;
  await showReview({ router, render, settle }, may);

  await userEvent.keyboard('x');
  await expect.element(app.review.confirmButton('permanently_delete')).toBeVisible();
  // the keys belong to the dialog now
  await userEvent.keyboard('k');
  expect(api.deleteAssets).not.toHaveBeenCalled();
  expect(api.updateReviewAssets).not.toHaveBeenCalled();

  await app.review.confirmButton('permanently_delete').click();
  await settle();

  expect(api.deleteAssets).toHaveBeenCalledWith(trash(asset.id, true));
  await expect.element(app.review.done).toBeVisible();
  await expect.element(app.review.undoButton).toBeDisabled();
});

test('favorites a photo without deciding about it', async ({ data, router, render, settle, app, api }) => {
  const asset = photo(1);
  data.addAssets(asset);
  await showReview({ router, render, settle }, may);

  await userEvent.keyboard('f');
  await settle();
  expect(api.updateAssets).toHaveBeenCalledWith({ body: { ids: [asset.id], isFavorite: true } });
  await expect.element(app.review.photo).toHaveAttribute('data-asset', asset.id);
  await expect.element(app.review.favoriteButton).toHaveAttribute('aria-label', 'unfavorite');

  await userEvent.keyboard('z');
  await settle();
  expect(api.updateAssets).toHaveBeenCalledWith({ body: { ids: [asset.id], isFavorite: false } });
});

test('marks the rest of a month and takes it back', async ({ data, router, render, settle, app, api }) => {
  const [first, second, older] = [photo(1), photo(2), photo(1, '01')];
  data.addAssets([first, second, older]);
  await showReview({ router, render, settle }, may);

  await app.review.markRestButton.click();
  await settle();
  expect(api.updateReviewAssets).toHaveBeenCalledWith({ body: { month: '2024-05-01', isReviewed: true } });
  await expect.element(app.review.done).toBeVisible();
  await expect.element(app.review.count(ReviewQueue.Months)).toHaveTextContent('1');
  await expect
    .element(app.review.nextMonthLink)
    .toHaveAttribute('href', Route.review({ queue: ReviewQueue.Months, month: '2024-01-01' }));

  await userEvent.keyboard('z');
  await settle();
  expect(api.updateReviewAssets).toHaveBeenCalledWith(keep([first.id, second.id], false));
  await expect.element(app.review.photo).toHaveAttribute('data-asset', first.id);
  await expect.element(app.review.count(ReviewQueue.Months)).toHaveTextContent('3');
});

test('says why a photo is among the blurry or dark ones', async ({ data, router, render, settle, app, api }) => {
  const [both, blurry] = [photo(1), photo(2)];
  data
    .addAssets(photo(3))
    .addLowQuality(both, [ReviewReason.Blurry, ReviewReason.Dark])
    .addLowQuality(blurry, [ReviewReason.Blurry]);
  await showReview({ router, render, settle }, { queue: ReviewQueue.Quality, sensitivity: ReviewSensitivity.High });

  expect(api.getReviewLowQuality).toHaveBeenCalledWith({ params: { sensitivity: ReviewSensitivity.High } });
  await expect.element(app.review.count(ReviewQueue.Quality)).toHaveTextContent('2');
  expect(app.review.reasons.elements()).toHaveLength(2);

  await app.review.keepButton.click();
  await settle();
  expect(api.updateReviewAssets).toHaveBeenCalledWith(keep([both.id]));
  expect(app.review.reasons.elements()).toHaveLength(1);
  await expect.element(app.review.count(ReviewQueue.Quality)).toHaveTextContent('1');
});

test('loads more blurry photos when there are more than fit', async ({ data, router, render, settle, app, api }) => {
  const [first, second] = [photo(1), photo(2)];
  data.addLowQuality(first, [ReviewReason.Blurry]).addLowQuality(second, [ReviewReason.Blurry]);
  api.on({
    getReviewLowQuality: () => {
      const { assets, total } = data.reviewLowQuality();
      return { json: { assets: assets.slice(0, 1), total } };
    },
  });
  await showReview({ router, render, settle }, { queue: ReviewQueue.Quality });

  await userEvent.keyboard('k');
  await settle();

  expect(api.updateReviewAssets).toHaveBeenCalledWith(keep([first.id]));
  await expect.element(app.review.photo).toHaveAttribute('data-asset', second.id);
});

test('keeps every duplicate unless it is marked', async ({ data, router, render, settle, app, api }) => {
  const assets = [factory.asset(), factory.asset()];
  data.addDuplicates(assets);
  const [{ duplicateId }] = data.duplicateList();
  await showReview({ router, render, settle }, { queue: ReviewQueue.Duplicates });
  const { review } = app;
  expect(review.copies.elements().map((element) => element.dataset.marked)).toEqual(['false', 'false']);

  await userEvent.keyboard('{Enter}');
  await settle();

  expect(api.resolveDuplicates).toHaveBeenCalledWith({
    body: { groups: [{ duplicateId, keepAssetIds: assets.map(({ id }) => id), trashAssetIds: [] }] },
  });
  await expect.element(review.done).toBeVisible();
});

test('trashes the marked copies and brings them back', async ({ data, router, render, settle, app, api }) => {
  const assets = [factory.asset(), factory.asset(), factory.asset()];
  const ids = assets.map(({ id }) => id);
  data.addDuplicates(assets).addDuplicates([factory.asset(), factory.asset()]);
  const [{ duplicateId }] = data.duplicateList();
  await showReview({ router, render, settle }, { queue: ReviewQueue.Duplicates });
  const { review } = app;

  // keep the first, trash the second, and leave the third alone
  await userEvent.keyboard('kx');
  expect(review.copies.elements().map((element) => element.dataset.marked)).toEqual(['false', 'true', 'false']);
  await userEvent.keyboard('{Enter}');
  await settle();
  expect(api.resolveDuplicates).toHaveBeenCalledWith({
    body: { groups: [{ duplicateId, keepAssetIds: [ids[0], ids[2]], trashAssetIds: [ids[1]] }] },
  });
  await expect.element(review.count(ReviewQueue.Duplicates)).toHaveTextContent('1');
  // the marks do not carry over to the next group
  expect(review.copies.elements().map((element) => element.dataset.marked)).toEqual(['false', 'false']);

  await userEvent.keyboard('z');
  await settle();
  expect(api.restoreAssets).toHaveBeenCalledWith({ body: { ids: [ids[1]] } });
  expect(api.updateAssets).toHaveBeenCalledWith({ body: { ids, duplicateId } });
  expect(review.copies.elements()).toHaveLength(3);
  await expect.element(review.count(ReviewQueue.Duplicates)).toHaveTextContent('2');
});

test('asks before trashing every copy', async ({ data, router, render, settle, app, api }) => {
  data.addDuplicates([factory.asset(), factory.asset()]);
  await showReview({ router, render, settle }, { queue: ReviewQueue.Duplicates });

  await userEvent.keyboard('xx{Enter}');
  await app.review.confirmButton('cancel').click();
  await settle();

  expect(api.resolveDuplicates).not.toHaveBeenCalled();
});

test('skips a group and takes marks back with Z', async ({ data, router, render, settle, app, api }) => {
  const second = [factory.asset(), factory.asset()];
  data.addDuplicates([factory.asset(), factory.asset()]).addDuplicates(second);
  await showReview({ router, render, settle }, { queue: ReviewQueue.Duplicates });

  await userEvent.keyboard('n');
  await expect.element(app.review.copies.first()).toHaveAttribute('data-asset', second[0].id);
  await app.review.copies.first().getByRole('button').click();
  await expect.element(app.review.copies.first()).toHaveAttribute('data-marked', 'true');
  await userEvent.keyboard('z');
  await expect.element(app.review.copies.first()).toHaveAttribute('data-marked', 'false');
  await userEvent.keyboard('n');

  await expect.element(app.review.end).toBeVisible();
  expect(api.resolveDuplicates).not.toHaveBeenCalled();
});

test('answers "same person?" with the same keys', async ({ data, router, render, settle, app, api }) => {
  const suggestions = ['Anna', 'Ben', 'Cleo'].map((name) =>
    factory.personSuggestion({ target: factory.personSuggestionSide({ person: factory.person({ name }) }) }),
  );
  data.addPersonSuggestions(suggestions);
  await showReview({ router, render, settle }, { queue: ReviewQueue.People });
  await expect.element(app.review.count(ReviewQueue.People)).toHaveTextContent('3');
  await expect.element(app.people.review.sameButton).toMatchTextContent(/K$/);

  for (const key of ['k', 'x', 'n']) {
    await userEvent.keyboard(key);
    await settle();
  }

  const answers = [PersonSuggestionAnswer.Same, PersonSuggestionAnswer.Different, PersonSuggestionAnswer.Skipped];
  for (const [index, answer] of answers.entries()) {
    expect(api.answerPersonSuggestion).toHaveBeenCalledWith({
      params: { id: suggestions[index].id },
      body: { answer, name: undefined },
    });
  }
  await expect.element(app.review.count(ReviewQueue.People)).toHaveTextContent('0');

  await userEvent.keyboard('z');
  await settle();
  expect(api.undoPersonSuggestionAnswer).toHaveBeenCalledWith({ params: { id: suggestions[2].id } });
  await expect.element(app.review.count(ReviewQueue.People)).toHaveTextContent('1');
});

test('switches between the lists with the number keys', async ({ router, render, settle }) => {
  await showReview({ router, render, settle });

  await userEvent.keyboard('3');
  await settle();

  expect(router.url.pathname + router.url.search).toBe(Route.review({ queue: ReviewQueue.Duplicates }));
});
