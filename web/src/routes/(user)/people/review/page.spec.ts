import { Route } from '#lib/route.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import type { MockRouter } from '#test/unit/mocks/router.ts';
import {
  PersonSuggestionAnswer,
  PersonSuggestionStatus,
  type PersonResponseDto,
  type PersonSuggestionResponseDto,
} from '@immich/sdk';
import { expect, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

type Context = { router: MockRouter; render: Mock['render']; settle: Mock['settle'] };

const showReview = async ({ router, render, settle }: Context, personId?: string) => {
  await router.goto(Route.peopleSuggestions({ personId }));
  await render(Page, load);
  await settle();
};

const faces = (count: number) => Array.from({ length: count }, () => factory.personSuggestionFace());

const question = (
  target: PersonResponseDto | null,
  candidate: PersonResponseDto | null = factory.person({ name: '' }),
  overrides: Partial<PersonSuggestionResponseDto> = {},
) =>
  factory.personSuggestion({
    candidate: factory.personSuggestionSide({ person: candidate, assetCount: 3, faces: faces(3) }),
    target: factory.personSuggestionSide({ person: target, assetCount: 120, faces: faces(4) }),
    ...overrides,
  });

const answerBody = (answer: PersonSuggestionAnswer, name?: string) => ({ answer, name });

test('asks whether the candidate is the named person and shows both sides', async ({
  data,
  router,
  render,
  settle,
  app,
}) => {
  const anna = factory.person({ name: 'Anna' });
  const suggestion = question(anna);
  data.addPersonSuggestions(suggestion);

  await showReview({ router, render, settle });

  const review = app.people.review;
  await expect.element(review.title).toHaveTextContent('same_person_question_named');
  expect(review.faces.elements()).toHaveLength(7);
  const [firstFace] = suggestion.candidate.faces;
  expect(review.faces.first().element().getAttribute('src')).toContain(`/faces/${firstFace.id}/thumbnail`);
  expect(review.faces.nth(3).element().getAttribute('src')).toContain(
    `/faces/${suggestion.target.faces[0].id}/thumbnail`,
  );
  // a face opens its photo with the face pointed out
  expect(review.faces.first().element().closest('a')?.getAttribute('href')).toBe(
    `/photos/${firstFace.assetId}?face=${firstFace.id}`,
  );
  await expect.element(review.sideTitles.first()).toHaveTextContent('same_person_this_person');
  await expect.element(review.sideTitles.nth(1)).toHaveTextContent('Anna');
});

test('calls a face without a person a face', async ({ data, router, render, settle, app }) => {
  data.addPersonSuggestions(question(factory.person({ name: 'Anna' }), null));

  await showReview({ router, render, settle });

  await expect.element(app.people.review.sideTitles.first()).toHaveTextContent('same_person_this_face');
  // only the named person can be opened, a face has no person yet
  expect(app.people.review.sidePeople.elements()).toHaveLength(1);
});

test('opens either person in a new tab to check everyone in it', async ({ data, router, render, settle, app }) => {
  const anna = factory.person({ name: 'Anna' });
  const cluster = factory.person({ name: '' });
  data.addPersonSuggestions(question(anna, cluster));

  await showReview({ router, render, settle });

  const links = app.people.review.sidePeople.elements();
  expect(links.map((link) => link.getAttribute('href'))).toEqual([`/people/${cluster.id}`, `/people/${anna.id}`]);
  for (const link of links) {
    expect(link.getAttribute('target')).toBe('_blank');
  }
});

test('asks the next question after an answer and takes the answer back', async ({
  data,
  router,
  render,
  settle,
  app,
  api,
}) => {
  const first = question(factory.person({ name: 'Anna' }));
  const second = question(factory.person({ name: 'Ben' }));
  data.addPersonSuggestions([first, second]);
  await showReview({ router, render, settle });
  const review = app.people.review;
  await expect.element(review.sideTitles.nth(1)).toHaveTextContent('Anna');

  await review.differentButton.click();
  await settle();

  expect(api.answerPersonSuggestion).toHaveBeenCalledWith({
    params: { id: first.id },
    body: answerBody(PersonSuggestionAnswer.Different),
  });
  await expect.element(review.sideTitles.nth(1)).toHaveTextContent('Ben');
  expect(review.answers.elements()).toHaveLength(1);

  await userEvent.keyboard('z');
  await settle();

  expect(api.undoPersonSuggestionAnswer).toHaveBeenCalledWith({ params: { id: first.id } });
  await expect.element(review.sideTitles.nth(1)).toHaveTextContent('Anna');
  expect(review.answers.elements()).toHaveLength(0);
});

test('answers with the keyboard', async ({ data, router, render, settle, app, api }) => {
  const [same, different, skipped] = [
    question(factory.person()),
    question(factory.person()),
    question(factory.person()),
  ];
  data.addPersonSuggestions([same, different, skipped]);
  await showReview({ router, render, settle });

  for (const key of ['s', 'd', 'n']) {
    await userEvent.keyboard(key);
    await settle();
  }

  expect(api.answerPersonSuggestion).toHaveBeenCalledWith({
    params: { id: same.id },
    body: answerBody(PersonSuggestionAnswer.Same),
  });
  expect(api.answerPersonSuggestion).toHaveBeenCalledWith({
    params: { id: different.id },
    body: answerBody(PersonSuggestionAnswer.Different),
  });
  expect(api.answerPersonSuggestion).toHaveBeenCalledWith({
    params: { id: skipped.id },
    body: answerBody(PersonSuggestionAnswer.Skipped),
  });
  await expect.element(app.people.review.empty).toBeVisible();
});

test('takes back an earlier answer from the list', async ({ data, router, render, settle, app, api }) => {
  const answered = question(factory.person({ name: 'Ben' }), undefined, {
    status: PersonSuggestionStatus.Same,
    answeredAt: '2026-10-06T10:00:00.000Z',
  });
  data.addPersonSuggestions(answered);
  await showReview({ router, render, settle });
  const review = app.people.review;
  await expect.element(review.empty).toBeVisible();

  await review.undoAnswerButton(0).click();
  await settle();

  expect(api.undoPersonSuggestionAnswer).toHaveBeenCalledWith({ params: { id: answered.id } });
  await expect.element(review.question).toBeVisible();
  await expect.element(review.sideTitles.nth(1)).toHaveTextContent('Ben');
});

test('asks for a name when two unnamed people are the same', async ({ data, router, render, settle, app, api }) => {
  const suggestion = question(factory.person({ name: '' }));
  data.addPersonSuggestions(suggestion);
  await showReview({ router, render, settle });
  const review = app.people.review;
  await expect.element(review.title).toHaveTextContent('same_person_question_unnamed');

  await review.sameButton.click();
  await expect.element(review.nameForm).toBeVisible();
  // the shortcuts are off while typing
  await review.nameInput.click();
  await userEvent.keyboard('Dana');
  await expect.element(review.mergeButton).toHaveTextContent('same_person_merge_and_name');
  await userEvent.keyboard('{Enter}');
  await settle();

  expect(api.answerPersonSuggestion).toHaveBeenCalledWith({
    params: { id: suggestion.id },
    body: answerBody(PersonSuggestionAnswer.Same, 'Dana'),
  });
});

test('merges without a name with S and Enter', async ({ data, router, render, settle, app, api }) => {
  const suggestion = question(factory.person({ name: '' }));
  data.addPersonSuggestions(suggestion);
  await showReview({ router, render, settle });

  await userEvent.keyboard('s');
  await expect.element(app.people.review.mergeButton).toHaveTextContent('same_person_merge_without_name');
  await userEvent.keyboard('{Enter}');
  await settle();

  expect(api.answerPersonSuggestion).toHaveBeenCalledWith({
    params: { id: suggestion.id },
    body: answerBody(PersonSuggestionAnswer.Same),
  });
});

test('goes back to the question on escape', async ({ data, router, render, settle, app, api }) => {
  data.addPersonSuggestions(question(factory.person({ name: '' })));
  await showReview({ router, render, settle });
  const review = app.people.review;

  await review.sameButton.click();
  await review.nameInput.click();
  await userEvent.keyboard('{Escape}');

  await expect.element(review.nameForm).not.toBeInTheDocument();
  expect(api.answerPersonSuggestion).not.toHaveBeenCalled();
});

test('merges into a person who already has the given name', async ({ data, router, render, settle, app, api }) => {
  const unnamed = factory.person({ name: '' });
  const katie = factory.person({ name: 'Katie Scannell' });
  data.addPeople([unnamed, katie]);
  const suggestion = question(unnamed);
  data.addPersonSuggestions(suggestion);
  await showReview({ router, render, settle });
  const review = app.people.review;

  await review.sameButton.click();
  await review.nameInput.fill('katie scannell');
  await expect.element(review.nameExisting).toBeVisible();
  await userEvent.keyboard('{Enter}');
  await settle();

  expect(api.answerPersonSuggestion).toHaveBeenCalledWith({
    params: { id: suggestion.id },
    body: answerBody(PersonSuggestionAnswer.Same),
  });
  expect(api.mergePeople).toHaveBeenCalledWith({ body: { ids: [katie.id, unnamed.id] } });
});

test('asks only about the person it was opened for', async ({ data, router, render, settle, app, api }) => {
  const anna = factory.person({ name: 'Anna' });
  data.addPeople(anna);
  const aboutAnna = question(anna);
  data.addPersonSuggestions([aboutAnna, question(factory.person({ name: 'Ben' }))]);
  await showReview({ router, render, settle }, anna.id);
  const review = app.people.review;

  expect(api.getPersonSuggestions).toHaveBeenCalledWith({ params: { size: 10, personId: anna.id } });
  await expect.element(review.filter).toMatchTextContent(/same_person_about/);
  await expect.element(review.showAllLink).toHaveAttribute('href', '/people/review');

  await review.differentButton.click();
  await settle();

  expect(api.answerPersonSuggestion).toHaveBeenCalledWith({
    params: { id: aboutAnna.id },
    body: answerBody(PersonSuggestionAnswer.Different),
  });
  await expect.element(review.empty).toMatchTextContent(/same_person_no_questions_about/);
  await expect.element(review.backToPersonLink).toHaveAttribute('href', `/people/${anna.id}`);
  await expect.element(review.lookButton).not.toBeInTheDocument();
});

test('looks for more questions when there are none', async ({ data, router, render, settle, app, api }) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await showReview({ router, render, settle });
    const review = app.people.review;

    await review.lookButton.click();
    await settle();

    expect(api.refreshPersonSuggestions).toHaveBeenCalled();
    await expect.element(review.looking).toBeVisible();

    data.addPersonSuggestions(question(factory.person({ name: 'Anna' })));
    await vi.advanceTimersByTimeAsync(3500);
    await settle();

    await expect.element(review.question).toBeVisible();
    await expect.element(review.looking).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});
