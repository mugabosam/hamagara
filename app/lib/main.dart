import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_callkit_incoming/entities/entities.dart';
import 'package:flutter_callkit_incoming/flutter_callkit_incoming.dart';
import 'package:flutter_foreground_task/flutter_foreground_task.dart';

import 'call_screen.dart';
import 'core_api.dart';
import 'service.dart';
import 'settings_screen.dart';
import 'views/home_view.dart';
import 'views/theme.dart';
import 'views/ui.dart';

final navigatorKey = GlobalKey<NavigatorState>();
final _openCalls = <String>{};

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  FlutterForegroundTask.initCommunicationPort();
  initForegroundService();
  runApp(const HamagaraApp());
}

/// Open the call screen for a call you accepted on the ringing screen (once per call).
void openAcceptedCall(CallKitParams params) {
  final callId = params.extra?['callId'];
  if (callId is! String || !_openCalls.add(callId)) return;
  navigatorKey.currentState?.push(MaterialPageRoute(builder: (_) => CallScreen(callId: callId, callkitId: params.id)));
}

class HamagaraApp extends StatefulWidget {
  const HamagaraApp({super.key});

  @override
  State<HamagaraApp> createState() => _HamagaraAppState();
}

class _HamagaraAppState extends State<HamagaraApp> {
  StreamSubscription<CallEvent?>? _callEvents;

  @override
  void initState() {
    super.initState();
    _callEvents = FlutterCallkitIncoming.onEvent.listen((event) {
      if (event is CallEventActionCallAccept) openAcceptedCall(event.callKitParams);
    });
    // Answering from the lock screen can start the app: pick up the accepted call.
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      for (final call in await FlutterCallkitIncoming.activeCalls()) {
        if (call.isAccepted) openAcceptedCall(call);
      }
    });
  }

  @override
  void dispose() {
    _callEvents?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Hamagara',
      navigatorKey: navigatorKey,
      debugShowCheckedModeBanner: false,
      theme: hamagaraTheme(),
      home: const WithForegroundTask(child: HomeScreen()),
    );
  }
}

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  CoreApi? _api;
  Map<String, dynamic>? _status;
  List<dynamic> _waiting = const [];
  List<dynamic> _timeline = const [];
  String? _error;
  bool _linkUp = false;
  String _linkText = 'Starting…';
  Timer? _refresh;

  @override
  void initState() {
    super.initState();
    FlutterForegroundTask.addTaskDataCallback(_onServiceData);
    unawaited(_boot());
    _refresh = Timer.periodic(const Duration(seconds: 10), (_) => _load());
  }

  @override
  void dispose() {
    FlutterForegroundTask.removeTaskDataCallback(_onServiceData);
    _refresh?.cancel();
    super.dispose();
  }

  void _onServiceData(Object data) {
    if (data is Map && mounted) {
      setState(() {
        _linkUp = data['connected'] == true;
        _linkText = data['text'] as String? ?? '';
      });
    }
  }

  Future<void> _boot() async {
    _api = await CoreApi.load();
    if (!_api!.configured) {
      if (mounted) await _openSettings();
      return;
    }
    final permission = await FlutterForegroundTask.checkNotificationPermission();
    if (permission != NotificationPermission.granted) await FlutterForegroundTask.requestNotificationPermission();
    await startOrReconnectService();
    FlutterForegroundTask.sendDataToTask({'cmd': 'status'});
    await _load();
  }

  Future<void> _load() async {
    final api = _api;
    if (api == null || !api.configured) return;
    try {
      final results = await Future.wait([api.get('/status'), api.get('/questions'), api.get('/timeline?limit=30')]);
      if (!mounted) return;
      setState(() {
        _status = results[0] as Map<String, dynamic>;
        _waiting = results[1] as List<dynamic>;
        _timeline = results[2] as List<dynamic>;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
  }

  Future<void> _openSettings() async {
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const SettingsScreen()));
    _api = await CoreApi.load();
    await _load();
  }

  Future<void> _run(Future<void> Function() action) async {
    try {
      await action();
    } catch (e) {
      if (mounted) showToast(context, e.toString(), error: true);
    }
    await _load();
  }

  Future<void> _setPresence(String presence) => _run(() async {
        await _api!.patch('/settings', {'presence': presence});
      });

  Future<void> _callHamagara() => _run(() async {
        final res = await _api!.post('/app/calls') as Map<String, dynamic>;
        if (!mounted) return;
        await Navigator.of(context).push(MaterialPageRoute(builder: (_) => CallScreen(callId: res['callId'] as String, outgoing: true)));
      });

  Future<void> _testCall() => _run(() async {
        await _api!.post('/calls/test');
        if (mounted) showToast(context, 'Ringing this phone');
      });

  Future<String?> _askPin() async {
    final controller = TextEditingController();
    return showPaperSheet<String>(
      context,
      title: 'Enter PIN',
      body: (context) => Field(
        controller: controller,
        autofocus: true,
        obscure: true,
        digits: true,
        maxLength: 8,
        onSubmitted: (v) => Navigator.pop(context, v),
      ),
      actions: (context) => [
        PressButton('Cancel', kind: Btn.quiet, onPressed: () => Navigator.pop(context)),
        PressButton('Allow', icon: Icons.lock_open_rounded, kind: Btn.primary, onPressed: () => Navigator.pop(context, controller.text)),
      ],
    );
  }

  Future<String?> _askText(String question) async {
    final controller = TextEditingController();
    return showPaperSheet<String>(
      context,
      title: 'Reply',
      body: (context) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(question, style: Txt.body),
          const SizedBox(height: 14),
          Field(controller: controller, autofocus: true, maxLines: 5),
        ],
      ),
      actions: (context) => [
        PressButton('Cancel', kind: Btn.quiet, onPressed: () => Navigator.pop(context)),
        PressButton('Send', icon: Icons.send_rounded, kind: Btn.primary, onPressed: () => Navigator.pop(context, controller.text.trim())),
      ],
    );
  }

  Future<void> _answer(Map<String, dynamic> q, String answer) async {
    String? pin;
    if (q['kind'] == 'permission' && answer == 'allow' && q['risk'] == 'high') {
      pin = await _askPin();
      if (pin == null || pin.isEmpty) return;
    }
    await _run(() async {
      await _api!.post('/questions/${q['id']}/answer', {'answer': answer, 'pin': ?pin});
    });
  }

  Future<void> _typeAnswer(Map<String, dynamic> q) async {
    final text = await _askText(q['text'] as String? ?? '');
    if (text != null && text.isNotEmpty) await _answer(q, text);
  }

  @override
  Widget build(BuildContext context) {
    return HomeView(
      linkUp: _linkUp,
      linkText: _linkText,
      error: _error,
      presence: _status?['presence'] as String? ?? 'desk',
      loaded: _status != null,
      waiting: _waiting.cast<Map<String, dynamic>>(),
      timeline: _timeline.cast<Map<String, dynamic>>(),
      onSettings: _openSettings,
      onRefresh: _load,
      onPresence: _setPresence,
      onCallHamagara: _callHamagara,
      onTestCall: _testCall,
      onAnswer: _answer,
      onTypeAnswer: _typeAnswer,
    );
  }
}
