import 'package:flutter/material.dart';

import 'theme.dart';
import 'ui.dart';

/// The home screen's layout. All data comes in; all actions go out through callbacks.
class HomeView extends StatefulWidget {
  const HomeView({
    super.key,
    required this.linkUp,
    required this.linkText,
    required this.error,
    required this.presence,
    required this.loaded,
    required this.waiting,
    required this.timeline,
    required this.onSettings,
    required this.onRefresh,
    required this.onPresence,
    required this.onCallHamagara,
    required this.onTestCall,
    required this.onAnswer,
    required this.onTypeAnswer,
  });

  final bool linkUp;
  final String linkText;
  final String? error;
  final String presence;
  final bool loaded;
  final List<Map<String, dynamic>> waiting;
  final List<Map<String, dynamic>> timeline;
  final VoidCallback onSettings;
  final Future<void> Function() onRefresh;
  final ValueChanged<String> onPresence;
  final VoidCallback onCallHamagara;
  final VoidCallback onTestCall;
  final void Function(Map<String, dynamic> question, String answer) onAnswer;
  final ValueChanged<Map<String, dynamic>> onTypeAnswer;

  @override
  State<HomeView> createState() => _HomeViewState();
}

class _HomeViewState extends State<HomeView> {
  /// The card you picked; until then, Waiting when something is waiting.
  int? _card;

  @override
  Widget build(BuildContext context) {
    final w = widget;
    final card = _card ?? (w.waiting.isNotEmpty ? 0 : 1);
    final error = w.error;
    return Scaffold(
      body: AnnotatedRegion(
        value: paperOverlay,
        child: Paper(
          child: RefreshIndicator(
            color: Palette.pink,
            backgroundColor: Palette.card,
            onRefresh: w.onRefresh,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: EdgeInsets.only(bottom: MediaQuery.paddingOf(context).bottom + 32),
              children: [
                _Hero(linkUp: w.linkUp, presence: w.presence, waiting: w.waiting.length, onSettings: w.onSettings),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (error != null)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 16),
                          child: Rise(child: Notice(error, icon: Icons.error_outline_rounded, tone: Tone.danger)),
                        )
                      else if (!w.linkUp)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 16),
                          child: Rise(child: Notice(w.linkText, icon: Icons.sync_rounded)),
                        ),
                      Rise(
                        index: 1,
                        child: Seg<String>(
                          options: const [
                            (value: 'desk', label: 'At desk', icon: Icons.laptop_outlined),
                            (value: 'away', label: 'Away', icon: Icons.phone_iphone_outlined),
                          ],
                          value: w.presence,
                          onChanged: w.loaded ? w.onPresence : null,
                        ),
                      ),
                      const SizedBox(height: 14),
                      Rise(
                        index: 2,
                        child: Row(
                          children: [
                            Expanded(
                              child: PressButton('Call Hamagara', icon: Icons.call_outlined, kind: Btn.primary, expand: true, onPressed: w.onCallHamagara),
                            ),
                            const SizedBox(width: 12),
                            PressButton('Test', icon: Icons.ring_volume_outlined, onPressed: w.onTestCall),
                          ],
                        ),
                      ),
                      const SizedBox(height: 28),
                      Rise(
                        index: 3,
                        child: Deck(
                          tabs: [(label: 'Waiting', count: w.waiting.length), (label: 'Activity', count: 0)],
                          selected: card,
                          onSelect: (i) => setState(() => _card = i),
                          child: card == 0 ? _waitingPanel() : _activityPanel(),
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

  Widget _waitingPanel() {
    final waiting = widget.waiting;
    if (waiting.isEmpty) return const _Empty(icon: Icons.check_circle_outline_rounded, text: 'All clear');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (i, q) in waiting.indexed) ...[
          if (i > 0) const Divider(height: 1, thickness: 1, color: Palette.line),
          Rise(
            key: ValueKey(q['id']),
            index: i,
            child: _WaitingItem(question: q, onAnswer: widget.onAnswer, onTypeAnswer: widget.onTypeAnswer),
          ),
        ],
      ],
    );
  }

  Widget _activityPanel() {
    final timeline = widget.timeline;
    if (timeline.isEmpty) return const _Empty(icon: Icons.history_rounded, text: 'No activity yet');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (i, e) in timeline.indexed) ...[
          if (i > 0) const Divider(height: 1, thickness: 1, color: Palette.line),
          _EventRow(event: e),
        ],
      ],
    );
  }
}

class _Hero extends StatelessWidget {
  const _Hero({required this.linkUp, required this.presence, required this.waiting, required this.onSettings});

  final bool linkUp;
  final String presence;
  final int waiting;
  final VoidCallback onSettings;

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final away = presence == 'away';
    final stampWord = away ? 'AWAY • ' : 'AT DESK • ';
    return SizedBox(
      height: top + 226,
      child: Stack(
        children: [
          const Positioned(left: 0, right: 0, bottom: 0, height: 110, child: Hills()),
          Positioned(
            left: 16,
            right: 130,
            top: top + 18,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: Wordmark()),
                const SizedBox(height: 6),
                Row(
                  children: [
                    Container(
                      width: 8,
                      height: 8,
                      decoration: BoxDecoration(shape: BoxShape.circle, color: linkUp ? Palette.sage : Palette.danger),
                    ),
                    const SizedBox(width: 8),
                    Kicker(linkUp ? 'Connected' : 'Offline', color: linkUp ? Palette.sageInk : Palette.danger),
                  ],
                ),
                if (waiting > 0) ...[
                  const SizedBox(height: 14),
                  Transform.rotate(
                    angle: -.05,
                    alignment: Alignment.centerLeft,
                    child: Stack(
                      children: [
                        Positioned(left: 0, right: 0, bottom: 5, height: 9, child: Container(color: Palette.pinkSoft)),
                        Text(
                          waiting == 1 ? '1 needs you' : '$waiting need you',
                          style: const TextStyle(fontFamily: Fonts.hand, fontWeight: FontWeight.w600, fontSize: 24, height: 1.1, color: Palette.ink),
                        ),
                      ],
                    ),
                  ),
                ],
              ],
            ),
          ),
          Positioned(
            right: 14,
            top: top + 12,
            child: RoundIconButton(icon: Icons.tune_rounded, tooltip: 'Settings', onPressed: onSettings),
          ),
          Positioned(
            right: 24,
            top: top + 66,
            child: Stamp(
              text: stampWord * (38 / stampWord.length).round(),
              icon: away ? Icons.phone_in_talk_outlined : Icons.laptop_outlined,
            ),
          ),
        ],
      ),
    );
  }
}

class _Empty extends StatelessWidget {
  const _Empty({required this.icon, required this.text});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 44),
      child: Column(
        children: [
          Icon(icon, size: 34, color: Palette.sage),
          const SizedBox(height: 12),
          Text(text, style: Txt.label.copyWith(fontSize: 14)),
        ],
      ),
    );
  }
}

class _WaitingItem extends StatelessWidget {
  const _WaitingItem({required this.question, required this.onAnswer, required this.onTypeAnswer});

  final Map<String, dynamic> question;
  final void Function(Map<String, dynamic> question, String answer) onAnswer;
  final ValueChanged<Map<String, dynamic>> onTypeAnswer;

  @override
  Widget build(BuildContext context) {
    final q = question;
    final project = (q['project'] as String? ?? '').split(RegExp(r'[\\/]')).where((p) => p.isNotEmpty).lastOrNull ?? '';
    final permission = q['kind'] == 'permission';
    final high = q['risk'] == 'high';
    final options = (q['options'] as List? ?? const []).cast<String>();
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(child: Kicker(project, color: Palette.pinkInk)),
              const SizedBox(width: 8),
              if (!permission)
                const Tag('Question')
              else if (high)
                const Tag('High risk', tone: Tone.danger)
              else
                const Tag('Approval', tone: Tone.warn),
            ],
          ),
          const SizedBox(height: 8),
          Text(q['text'] as String? ?? '', style: Txt.body.copyWith(fontSize: 15)),
          const SizedBox(height: 14),
          Wrap(
            spacing: 10,
            runSpacing: 12,
            children: permission
                ? [
                    PressButton(
                      high ? 'Allow with PIN' : 'Allow',
                      icon: high ? Icons.lock_outline_rounded : Icons.check_rounded,
                      kind: Btn.primary,
                      small: true,
                      onPressed: () => onAnswer(q, 'allow'),
                    ),
                    PressButton('Deny', small: true, onPressed: () => onAnswer(q, 'deny')),
                  ]
                : [
                    for (final o in options) PressButton(o, small: true, onPressed: () => onAnswer(q, o)),
                    PressButton('Type answer', icon: Icons.edit_outlined, kind: Btn.quiet, small: true, onPressed: () => onTypeAnswer(q)),
                  ],
          ),
        ],
      ),
    );
  }
}

class _EventRow extends StatelessWidget {
  const _EventRow({required this.event});

  final Map<String, dynamic> event;

  static const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  @override
  Widget build(BuildContext context) {
    final (label, color) = switch (event['type'] as String?) {
      'claude_result' => ('Claude', Palette.sageInk),
      'approval' => ('Decision', Palette.pinkInk),
      'call' => ('Call', Palette.ink2),
      'reminder' => ('Reminder', Palette.warn),
      'note' => ('Note', Palette.ink2),
      _ => ('Hamagara', Palette.ink3),
    };
    final at = DateTime.tryParse(event['createdAt'] as String? ?? '')?.toLocal();
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 66,
            child: at == null
                ? null
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(_time(at), style: Txt.display(17, shadow: 1.5)),
                      const SizedBox(height: 5),
                      Kicker(_day(at)),
                    ],
                  ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Kicker(label, color: color),
                const SizedBox(height: 4),
                Text(event['summary'] as String? ?? '', style: Txt.body.copyWith(fontSize: 13.5, height: 1.45)),
              ],
            ),
          ),
        ],
      ),
    );
  }

  static String _time(DateTime t) => '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';

  static String _day(DateTime t) {
    final now = DateTime.now();
    final days = DateTime(now.year, now.month, now.day).difference(DateTime(t.year, t.month, t.day)).inDays;
    if (days == 0) return 'Today';
    if (days == 1) return 'Yesterday';
    return '${t.day} ${_months[t.month - 1]}';
  }
}
