import 'package:flutter/material.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:immich_mobile/domain/models/tag.model.dart';
import 'package:immich_mobile/generated/translations.g.dart';
import 'package:immich_mobile/widgets/common/tag_picker.dart';

/// Picks the tags a search needs and the tags it leaves out, one list at a time. A tag is in one list at most:
/// picking it in the other list moves it there.
class TagFilterPicker extends HookWidget {
  final Set<Tag> initialIncluded;
  final Set<Tag> initialExcluded;
  final void Function(Set<Tag> included, Set<Tag> excluded) onChanged;

  const TagFilterPicker({
    super.key,
    required this.initialIncluded,
    required this.initialExcluded,
    required this.onChanged,
  });

  @override
  Widget build(BuildContext context) {
    final excludeMode = useState(false);
    final included = useState<Set<Tag>>(initialIncluded);
    final excluded = useState<Set<Tag>>(initialExcluded);

    void update(Iterable<Tag> tags, {required bool exclude}) {
      final picked = tags.toSet();
      final pickedIds = picked.map((tag) => tag.id).toSet();
      Set<Tag> without(Set<Tag> other) => other.where((tag) => !pickedIds.contains(tag.id)).toSet();
      if (exclude) {
        excluded.value = picked;
        included.value = without(included.value);
      } else {
        included.value = picked;
        excluded.value = without(excluded.value);
      }
      onChanged(included.value, excluded.value);
    }

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8),
          child: SegmentedButton<bool>(
            key: const Key('tag-filter-mode'),
            segments: [
              ButtonSegment(
                value: false,
                label: Text(context.t.search_include_tags),
                icon: const Icon(Icons.sell_outlined),
              ),
              ButtonSegment(
                value: true,
                label: Text(context.t.search_exclude_tags),
                icon: const Icon(Icons.label_off_outlined),
              ),
            ],
            selected: {excludeMode.value},
            onSelectionChanged: (selection) => excludeMode.value = selection.first,
          ),
        ),
        Expanded(
          // a new picker per list, so each starts from its own selection
          child: excludeMode.value
              ? TagPicker(
                  key: const ValueKey('exclude'),
                  initialSelection: excluded.value.map((tag) => tag.id).toSet(),
                  onSelectExistingTag: (tags) => update(tags, exclude: true),
                )
              : TagPicker(
                  key: const ValueKey('include'),
                  initialSelection: included.value.map((tag) => tag.id).toSet(),
                  onSelectExistingTag: (tags) => update(tags, exclude: false),
                ),
        ),
      ],
    );
  }
}
