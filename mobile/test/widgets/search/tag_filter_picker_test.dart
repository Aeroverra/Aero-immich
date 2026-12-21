import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:immich_mobile/data/store.dart';
import 'package:immich_mobile/domain/models/tag.model.dart';
import 'package:immich_mobile/widgets/search/search_filter/tag_filter_picker.dart';

import '../../test_utils.dart';
import '../../widget_tester_extensions.dart';

const _work = Tag(id: 'work', value: 'Work');
const _holiday = Tag(id: 'holiday', value: 'Holiday');

void main() {
  setUpAll(TestUtils.init);

  testWidgets('a tag moves between the tags a search needs and the ones it leaves out', (tester) async {
    // the upstream TagPicker draws its ListTiles in a coloured DecoratedBox, which debug builds report
    final reportError = FlutterError.onError;
    FlutterError.onError = (details) {
      if (!details.exceptionAsString().contains('ListTile background color or ink splashes may be invisible')) {
        reportError?.call(details);
      }
    };
    addTearDown(() => FlutterError.onError = reportError);
    (Set<Tag>, Set<Tag>)? changed;
    await tester.pumpConsumerWidget(
      Scaffold(
        body: TagFilterPicker(
          initialIncluded: {_work},
          initialExcluded: const {},
          onChanged: (included, excluded) => changed = (included, excluded),
        ),
      ),
      overrides: [
        Store.tags.all().overrideWith((ref) async => const [_work, _holiday]),
      ],
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byIcon(Icons.label_off_outlined));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Holiday'));
    await tester.pumpAndSettle();
    expect(changed?.$1, {_work});
    expect(changed?.$2, {_holiday});

    // picking an excluded tag as a needed one takes it out of the excluded list
    await tester.tap(find.byIcon(Icons.sell_outlined));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Holiday'));
    await tester.pumpAndSettle();
    expect(changed?.$1, {_work, _holiday});
    expect(changed?.$2, isEmpty);
  });
}
