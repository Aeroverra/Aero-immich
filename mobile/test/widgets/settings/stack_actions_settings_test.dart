import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:immich_mobile/data/db/main/dao/user_metadata.dart';
import 'package:immich_mobile/data/store.dart';
import 'package:immich_mobile/domain/models/user.model.dart';
import 'package:immich_mobile/domain/models/user_metadata.model.dart';
import 'package:immich_mobile/domain/services/user.service.dart';
import 'package:immich_mobile/providers/infrastructure/db.provider.dart';
import 'package:immich_mobile/providers/infrastructure/user.provider.dart';
import 'package:immich_mobile/providers/user.provider.dart';
import 'package:immich_mobile/widgets/settings/stack_actions_settings/stack_actions_settings.dart';
import 'package:mocktail/mocktail.dart';

import '../../infrastructure/repository.mock.dart';
import '../../test_utils.dart';
import '../../widget_tester_extensions.dart';

class _MockUserService extends Mock implements UserService {}

class _MockUserMetadataRepository extends Mock implements UserMetadataRepository {}

void main() {
  const userId = 'user-1';

  late MockUserApiRepository userApi;
  late _MockUserMetadataRepository userMetadata;
  late StreamController<Preferences?> preferences;

  setUpAll(() {
    TestUtils.init();
    registerFallbackValue(StackActionMode.ask);
  });

  setUp(() {
    userApi = MockUserApiRepository();
    userMetadata = _MockUserMetadataRepository();
    preferences = StreamController<Preferences?>.broadcast();
    when(() => userApi.setStackActionMode(any())).thenAnswer((_) async {});
    when(() => userMetadata.setStackActionMode(userId, any())).thenAnswer((invocation) async {
      preferences.add(Preferences(stackActionMode: invocation.positionalArguments[1] as StackActionMode));
    });
  });

  tearDown(() async {
    await preferences.close();
  });

  Future<void> pump(WidgetTester tester, {StackActionMode synced = StackActionMode.primary}) async {
    final userService = _MockUserService();
    final user = UserDto(id: userId, email: 'user@test.dev', name: 'user', profileChangedAt: DateTime(2026));
    when(() => userService.tryGetMyUser()).thenReturn(user);
    when(() => userService.watchMyUser()).thenAnswer((_) => const Stream.empty());
    final drift = MockDrift();
    when(() => drift.userMetadataRepository).thenReturn(userMetadata);

    await tester.pumpConsumerWidget(
      const StackActionsSettings(),
      overrides: [
        currentUserProvider.overrideWith((ref) => CurrentUserProvider(userService)),
        userApiRepositoryProvider.overrideWithValue(userApi),
        driftProvider.overrideWithValue(drift),
        Store.userMetadata.preferences().overrideWith((ref) => preferences.stream),
      ],
    );
    preferences.add(Preferences(stackActionMode: synced));
    await tester.pumpAndSettle();
  }

  StackActionMode? selectedMode(WidgetTester tester) =>
      tester.widget<RadioGroup<StackActionMode>>(find.byType(RadioGroup<StackActionMode>)).groupValue;

  testWidgets('shows the synced mode', (tester) async {
    await pump(tester);

    expect(selectedMode(tester), StackActionMode.primary);
    expect(find.text('Ask every time'), findsOneWidget);
    expect(find.text('Include stacked items'), findsOneWidget);
  });

  testWidgets('follows a synced change', (tester) async {
    await pump(tester);

    preferences.add(const Preferences(stackActionMode: StackActionMode.stack));
    await tester.pumpAndSettle();

    expect(selectedMode(tester), StackActionMode.stack);
  });

  testWidgets('saves a newly selected mode on the server and locally', (tester) async {
    await pump(tester);

    await tester.tap(find.text('Ask every time'));
    await tester.pumpAndSettle();

    verify(() => userApi.setStackActionMode(StackActionMode.ask)).called(1);
    verify(() => userMetadata.setStackActionMode(userId, StackActionMode.ask)).called(1);
    expect(selectedMode(tester), StackActionMode.ask);
  });

  testWidgets('restores the previous mode when saving fails', (tester) async {
    when(() => userApi.setStackActionMode(any())).thenThrow(Exception('offline'));
    await pump(tester);

    await tester.tap(find.text('Include stacked items'));
    await tester.pumpAndSettle();

    expect(selectedMode(tester), StackActionMode.primary);
    verifyNever(() => userMetadata.setStackActionMode(any(), any()));
    // let the error toast expire
    await tester.pump(const Duration(seconds: 5));
  });
}
