import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamagara/views/call_view.dart';
import 'package:hamagara/views/home_view.dart';
import 'package:hamagara/views/theme.dart';

Widget _app(Widget child) => MaterialApp(theme: hamagaraTheme(), home: child);

/// A phone-sized screen (412 x 915 logical pixels).
void _phone(WidgetTester tester) {
  tester.view.physicalSize = const Size(1080, 2400);
  tester.view.devicePixelRatio = 1080 / 412;
  addTearDown(tester.view.reset);
}

void main() {
  testWidgets('home shows what is waiting and sends answers', (tester) async {
    _phone(tester);
    final answers = <String>[];
    String? presence;
    await tester.pumpWidget(_app(HomeView(
      linkUp: true,
      linkText: 'Connected',
      error: null,
      presence: 'away',
      loaded: true,
      waiting: const [
        {'id': 1, 'kind': 'permission', 'project': r'C:\code\BookIt', 'text': 'Claude wants to run the command: git push', 'risk': 'high'},
        {'id': 2, 'kind': 'question', 'project': 'C:/code/Shop', 'text': 'Which provider?', 'options': ['MTN MoMo', 'Airtel Money']},
      ],
      timeline: const [],
      onSettings: () {},
      onRefresh: () async {},
      onPresence: (p) => presence = p,
      onCallHamagara: () {},
      onTestCall: () {},
      onAnswer: (q, a) => answers.add('${q['id']}:$a'),
      onTypeAnswer: (_) {},
    )));

    expect(find.text('CONNECTED'), findsOneWidget);
    expect(find.text('2 need you'), findsOneWidget);
    expect(find.text('BOOKIT'), findsOneWidget);
    expect(find.text('SHOP'), findsOneWidget);
    expect(find.text('High risk'), findsOneWidget);
    expect(find.text('Allow with PIN'), findsOneWidget);

    await tester.tap(find.text('Airtel Money'));
    await tester.tap(find.text('Deny'));
    await tester.tap(find.text('At desk'));
    expect(answers, ['2:Airtel Money', '1:deny']);
    expect(presence, 'desk');

    // The other card shows the activity.
    await tester.tap(find.text('ACTIVITY').hitTestable());
    await tester.pumpAndSettle();
    expect(find.text('No activity yet'), findsOneWidget);
  });

  testWidgets('call screen works like a phone call: menu, keypad, controls, PIN', (tester) async {
    _phone(tester);
    final taps = <String>[];
    Widget call(CallPrompt? prompt, {bool keypad = false, String status = '00:12'}) => _app(CallView(
          status: status,
          caption: prompt?.text ?? 'Goodbye.',
          reply: null,
          prompt: prompt,
          speaking: false,
          listening: false,
          heard: '',
          pinLength: 2,
          muted: false,
          canListen: true,
          speaker: false,
          keypad: keypad,
          ended: false,
          onChoice: (k) => taps.add('choice $k'),
          onDigit: (d) => taps.add('digit $d'),
          onPinBack: () {},
          onPinOk: () => taps.add('ok'),
          onMute: () => taps.add('mute'),
          onSpeaker: () => taps.add('speaker'),
          onKeypad: () => taps.add('keypad'),
          onHangUp: () => taps.add('hangup'),
        ));

    const allow = [(key: '1', label: 'Allow'), (key: '2', label: 'Deny')];
    await tester.pumpWidget(call(CallPrompt('1', 'Allow it?', allow, true, false, 12000)));
    expect(find.text('Hamagara'), findsOneWidget);
    expect(find.text('00:12'), findsOneWidget);
    expect(find.text('Allow it?'), findsOneWidget);
    await tester.tap(find.text('Deny'));
    await tester.tap(find.text('Mute'));
    await tester.tap(find.text('Speaker'));
    await tester.tap(find.text('Keypad'));
    await tester.tap(find.byIcon(Icons.call_end_rounded));
    expect(taps, ['choice 2', 'mute', 'speaker', 'keypad', 'hangup']);

    // With the keypad open, numbers go to the call.
    taps.clear();
    await tester.pumpWidget(call(CallPrompt('1', 'Allow it?', allow, true, false, 12000), keypad: true));
    await tester.tap(find.text('1'));
    await tester.tap(find.text('#'));
    expect(taps, ['digit 1', 'digit #']);

    // A PIN opens the keypad by itself, with dots for the digits typed.
    taps.clear();
    await tester.pumpWidget(call(CallPrompt('2', 'Type your PIN.', const [], false, true, 30000)));
    expect(find.byKey(const ValueKey('pin-on-1')), findsOneWidget);
    expect(find.byKey(const ValueKey('pin-on-2')), findsNothing);
    await tester.tap(find.text('7'));
    await tester.tap(find.text('OK'));
    expect(taps, ['digit 7', 'ok']);
  });
}
