import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:hooks_riverpod/hooks_riverpod.dart';
import 'package:immich_mobile/data/server/face.dart';
import 'package:immich_mobile/data/server/person.dart';
import 'package:immich_mobile/data/store.dart';
import 'package:immich_mobile/domain/models/person.model.dart';
import 'package:immich_mobile/domain/models/private_mode.model.dart';
import 'package:immich_mobile/providers/infrastructure/db.provider.dart';
import 'package:immich_mobile/providers/private_mode.provider.dart';
import 'package:mocktail/mocktail.dart';

import '../../medium/repository_context.dart';

class _MockPersonApi extends Mock implements PersonApiRepository {}

class _MockFaceApi extends Mock implements FaceApiRepository {}

void main() {
  late MediumRepositoryContext ctx;
  late _MockPersonApi api;
  late _MockFaceApi faceApi;
  late ProviderContainer container;

  setUp(() {
    ctx = MediumRepositoryContext();
    api = _MockPersonApi();
    faceApi = _MockFaceApi();
    container = ProviderContainer(
      overrides: [
        driftProvider.overrideWithValue(ctx.db),
        personApiRepositoryProvider.overrideWithValue(api),
        faceApiRepositoryProvider.overrideWithValue(faceApi),
        // No stored preferences: the default minimum face count applies
        Store.userMetadata.preferences().overrideWith((ref) => Stream.value(null)),
        // No session: private assets stay hidden
        privateModeFilterProvider.overrideWithValue(PrivateModeFilter.off),
      ],
    );
    addTearDown(container.dispose);
    addTearDown(ctx.dispose);
  });

  Future<Person?> byId(String personId) => container.read(Store.people.byId(personId).future);

  test('forAsset serves the people on the asset', () async {
    final user = await ctx.newUser();
    final asset = await ctx.newRemoteAsset(ownerId: user.id);
    final person = await ctx.newPerson(ownerId: user.id);
    await ctx.newFace(assetId: asset.id, personId: person.id);

    final people = await container.read(Store.people.forAsset(asset.id).future);

    expect(people.map((p) => p.id), [person.id]);
  });

  test('all serves named people, hiding unnamed ones lacking the face count', () async {
    final user = await ctx.newUser();
    final asset = await ctx.newRemoteAsset(ownerId: user.id);
    final named = await ctx.newPerson(ownerId: user.id, name: 'Alice');
    final unnamed = await ctx.newPerson(ownerId: user.id, name: '');

    await ctx.newFace(assetId: asset.id, personId: named.id);
    await ctx.newFace(assetId: asset.id, personId: unnamed.id);

    final people = await container.read(Store.people.all().future);

    expect(people.map((p) => p.id), [named.id]);
  });

  test('forAsset re-emits when a person is renamed', () async {
    final user = await ctx.newUser();
    final asset = await ctx.newRemoteAsset(ownerId: user.id);
    final person = await ctx.newPerson(ownerId: user.id, name: 'Old');
    await ctx.newFace(assetId: asset.id, personId: person.id);

    when(() => api.update(person.id, name: 'New')).thenAnswer((_) async => Person(id: person.id, name: 'New'));

    final renamed = Completer<void>();

    final provider = Store.people.forAsset(asset.id);
    container.listen(provider, (_, next) {
      if (next.valueOrNull?.single.name == 'New' && !renamed.isCompleted) {
        renamed.complete();
      }
    });
    await container.read(provider.future);

    await container.read(Store.people).updateName(person.id, 'New');

    await expectLater(renamed.future, completes);
  });

  test('forAsset does not push updates unnecessarily', () async {
    final user = await ctx.newUser();
    final asset = await ctx.newRemoteAsset(ownerId: user.id);
    final person = await ctx.newPerson(ownerId: user.id, name: 'Old');
    await ctx.newFace(assetId: asset.id, personId: person.id);

    var emissions = 0;

    final provider = Store.people.forAsset(asset.id);
    container.listen(provider, (_, _) => emissions += 1);
    await container.read(provider.future);

    await ctx.newPerson(ownerId: user.id, name: 'Unrelated');

    await pumpEventQueue();
    // Only should have received the first, loaded event
    expect(emissions, 1);
  });

  test('updateName pushes to the server, then saves locally', () async {
    final user = await ctx.newUser();
    final person = await ctx.newPerson(ownerId: user.id, name: 'Old');

    when(() => api.update(person.id, name: 'New')).thenAnswer((_) async => Person(id: person.id, name: 'New'));

    await container.read(Store.people).updateName(person.id, 'New');

    verify(() => api.update(person.id, name: 'New')).called(1);
    expect((await byId(person.id))?.name, 'New');
  });

  test('updateName leaves the DB untouched when the server rejects', () async {
    final user = await ctx.newUser();
    final person = await ctx.newPerson(ownerId: user.id, name: 'Old');
    when(() => api.update(person.id, name: 'New')).thenThrow(Exception('rejected'));

    await expectLater(container.read(Store.people).updateName(person.id, 'New'), throwsException);

    expect((await byId(person.id))?.name, 'Old');
  });

  test('updateBirthday pushes to the server, then saves locally', () async {
    final user = await ctx.newUser();
    final person = await ctx.newPerson(ownerId: user.id);
    final birthday = DateTime.utc(1990, 4, 2);

    when(
      () => api.update(person.id, birthday: birthday),
    ).thenAnswer((_) async => Person(id: person.id, name: person.name, birthDate: birthday));

    await container.read(Store.people).updateBirthday(person.id, birthday);

    verify(() => api.update(person.id, birthday: birthday)).called(1);
    expect((await byId(person.id))?.birthDate, birthday);
  });

  test('videoFrameTimestamps serves the moments each person was found in the video', () async {
    when(() => faceApi.getVideoFrameTimestamps('asset-1')).thenAnswer(
      (_) async => {
        'person-a': [2000, 4000],
      },
    );

    // listened, so the auto disposing provider stays alive until the request completes
    final timestamps = await container.listen(Store.people.videoFrameTimestamps('asset-1').future, (_, _) {}).read();

    expect(timestamps, {
      'person-a': [2000, 4000],
    });
  });

  test('videoFrameTimestamps is empty when the server cannot be reached', () async {
    when(() => faceApi.getVideoFrameTimestamps('asset-1')).thenThrow(Exception('offline'));

    final timestamps = await container.listen(Store.people.videoFrameTimestamps('asset-1').future, (_, _) {}).read();

    expect(timestamps, isEmpty);
  });

  test('addToVideos adds every person and merges what the server reports', () async {
    when(() => api.addToAssets('ann', any())).thenAnswer((_) async => (added: ['video-1'], photos: ['photo-1']));
    when(
      () => api.addToAssets('bob', any()),
    ).thenAnswer((_) async => (added: ['video-1', 'video-2'], photos: ['photo-1']));

    final result = await container.read(Store.people).addToVideos(['ann', 'bob'], ['video-1', 'video-2', 'photo-1']);

    expect(result.added, {'video-1', 'video-2'});
    expect(result.photos, {'photo-1'});
    verify(() => api.addToAssets('ann', ['video-1', 'video-2', 'photo-1'])).called(1);
    verify(() => api.addToAssets('bob', ['video-1', 'video-2', 'photo-1'])).called(1);
  });

  test('addToVideos reports nothing when no video got a person', () async {
    when(() => api.addToAssets(any(), any())).thenAnswer((_) async => (added: <String>[], photos: <String>[]));

    final result = await container.read(Store.people).addToVideos(['ann'], ['video-1']);

    expect(result.added, isEmpty);
    expect(result.photos, isEmpty);
  });
}
