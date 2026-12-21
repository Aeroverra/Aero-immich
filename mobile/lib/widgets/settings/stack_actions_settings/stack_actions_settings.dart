import 'package:flutter/material.dart';
import 'package:flutter_hooks/flutter_hooks.dart' hide Store;
import 'package:hooks_riverpod/hooks_riverpod.dart';
import 'package:immich_mobile/data/store.dart';
import 'package:immich_mobile/domain/models/user_metadata.model.dart';
import 'package:immich_mobile/generated/translations.g.dart';
import 'package:immich_mobile/widgets/common/immich_toast.dart';
import 'package:immich_ui/immich_ui.dart';
import 'package:logging/logging.dart';

/// Whether actions on a selection with stacks include the stacked items, see the server-side stackActions preference
class StackActionsSettings extends HookConsumerWidget {
  const StackActionsSettings({super.key});

  static final _log = Logger('StackActionsSettings');

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final stored = ref.watch(
      Store.userMetadata.preferences().select((value) => value.valueOrNull?.stackActionMode ?? StackActionMode.ask),
    );
    final mode = useState(stored);

    useEffect(() {
      mode.value = stored;
      return null;
    }, [stored]);

    Future<void> onModeChanged(StackActionMode? newMode) async {
      if (newMode == null || newMode == mode.value) {
        return;
      }

      final previous = mode.value;
      mode.value = newMode;
      try {
        await ref.read(Store.userMetadata).setStackActionMode(newMode);
      } catch (error, stack) {
        _log.warning('Failed to update the stack actions preference', error, stack);
        mode.value = previous;
        if (context.mounted) {
          ImmichToast.show(
            context: context,
            msg: context.t.errors.unable_to_update_settings,
            toastType: ToastType.error,
          );
        }
      }
    }

    final settings = [
      SettingGroupTitle(
        title: context.t.stack_actions_mode,
        subtitle: context.t.stack_actions_mode_description,
        icon: Icons.burst_mode_outlined,
      ),
      SettingsRadioListTile<StackActionMode>(
        groups: [
          SettingsRadioGroup(title: context.t.stack_actions_mode_ask, value: StackActionMode.ask),
          SettingsRadioGroup(title: context.t.stack_actions_mode_primary, value: StackActionMode.primary),
          SettingsRadioGroup(title: context.t.stack_actions_mode_stack, value: StackActionMode.stack),
        ],
        groupBy: mode.value,
        onRadioChanged: onModeChanged,
      ),
    ];

    return SettingsSubPageScaffold(settings: settings);
  }
}
