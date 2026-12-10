import 'package:flutter/material.dart';

import 'theme.dart';
import 'ui.dart';

/// The settings screen's layout.
class SettingsView extends StatelessWidget {
  const SettingsView({
    super.key,
    required this.url,
    required this.token,
    required this.pin,
    required this.currentPin,
    required this.hasPin,
    required this.onSave,
    required this.onSavePin,
    required this.onPermissions,
  });

  final TextEditingController url;
  final TextEditingController token;
  final TextEditingController pin;
  final TextEditingController currentPin;
  final bool hasPin;
  final VoidCallback onSave;
  final VoidCallback onSavePin;
  final VoidCallback onPermissions;

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.paddingOf(context).bottom;
    return Scaffold(
      body: AnnotatedRegion(
        value: paperOverlay,
        child: Paper(
          child: SafeArea(
            bottom: false,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(10, 10, 16, 10),
                  child: Row(
                    children: [
                      RoundIconButton(icon: Icons.arrow_back_rounded, tooltip: 'Back', onPressed: () => Navigator.of(context).maybePop()),
                      const SizedBox(width: 12),
                      const Text('Settings', style: TextStyle(fontFamily: Fonts.display, fontSize: 21, height: 1.1, color: Palette.ink)),
                    ],
                  ),
                ),
                Expanded(
                  child: ListView(
                    padding: EdgeInsets.fromLTRB(16, 8, 16, bottom + 32),
                    children: [
                      Rise(
                        child: _Section(
                          title: 'Connection',
                          children: [
                            Field(label: 'Core address', controller: url, keyboard: TextInputType.url),
                            Field(label: 'API token', controller: token, obscure: true),
                            PressButton('Connect', icon: Icons.link_rounded, kind: Btn.primary, expand: true, onPressed: onSave),
                          ],
                        ),
                      ),
                      const SizedBox(height: 16),
                      Rise(
                        index: 1,
                        child: _Section(
                          title: 'Approval PIN',
                          trailing: hasPin ? const Tag('Set', tone: Tone.ok) : const Tag('Not set', tone: Tone.warn),
                          children: [
                            if (hasPin) Field(label: 'Current PIN', controller: currentPin, obscure: true, digits: true, maxLength: 8),
                            Field(label: hasPin ? 'New PIN · 4–8 digits' : 'PIN · 4–8 digits', controller: pin, obscure: true, digits: true, maxLength: 8),
                            PressButton(hasPin ? 'Change PIN' : 'Set PIN', icon: Icons.lock_outline_rounded, expand: true, onPressed: onSavePin),
                          ],
                        ),
                      ),
                      const SizedBox(height: 16),
                      Rise(
                        index: 2,
                        child: _Section(
                          title: 'Permissions',
                          children: [
                            PressButton('Check permissions', icon: Icons.verified_user_outlined, expand: true, onPressed: onPermissions),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.title, required this.children, this.trailing});

  final String title;
  final List<Widget> children;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    return PaperCard(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 22),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(child: Text(title, style: Txt.heading)),
              ?trailing,
            ],
          ),
          for (final child in children) ...[const SizedBox(height: 16), child],
        ],
      ),
    );
  }
}
