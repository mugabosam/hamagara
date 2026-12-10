import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter_callkit_incoming/entities/entities.dart';
import 'package:flutter_callkit_incoming/flutter_callkit_incoming.dart';
import 'package:flutter_foreground_task/flutter_foreground_task.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:uuid/uuid.dart';
import 'package:web_socket_channel/io.dart';

import 'core_api.dart';

// The background service. It keeps one WebSocket open to Core so Hamagara can
// ring this phone at any time, shows incoming calls full screen, and shows
// Hamagara's notifications. It runs in its own isolate, kept alive by a
// foreground-service notification.

/// The incoming-call screen needs a UUID; Core's call ids aren't. Same input, same UUID.
String callkitIdFor(String callId) => const Uuid().v5(Namespace.url.value, 'hamagara:$callId');

void initForegroundService() {
  FlutterForegroundTask.init(
    androidNotificationOptions: AndroidNotificationOptions(
      channelId: 'hamagara_connection',
      channelName: 'Hamagara connection',
      channelDescription: 'Keeps Hamagara able to call you',
      onlyAlertOnce: true,
    ),
    iosNotificationOptions: const IOSNotificationOptions(showNotification: false, playSound: false),
    foregroundTaskOptions: ForegroundTaskOptions(
      eventAction: ForegroundTaskEventAction.repeat(15000),
      autoRunOnBoot: true,
      autoRunOnMyPackageReplaced: true,
      allowWakeLock: true,
      allowWifiLock: true,
    ),
  );
}

/// Start the service, or tell a running one to reconnect with new settings.
Future<void> startOrReconnectService() async {
  if (await FlutterForegroundTask.isRunningService) {
    FlutterForegroundTask.sendDataToTask({'cmd': 'reconnect'});
    return;
  }
  await FlutterForegroundTask.startService(
    serviceId: 256,
    serviceTypes: [ForegroundServiceTypes.remoteMessaging],
    notificationTitle: 'Hamagara',
    notificationText: 'Connecting…',
    callback: startCallback,
  );
}

@pragma('vm:entry-point')
void startCallback() {
  FlutterForegroundTask.setTaskHandler(HamagaraTask());
}

CallKitParams incomingCall({required String callId, required String title, required int ringSeconds}) {
  return CallKitParams(
    id: callkitIdFor(callId),
    nameCaller: 'Hamagara',
    appName: 'Hamagara',
    handle: title,
    type: 0,
    duration: ringSeconds * 1000,
    extra: <String, dynamic>{'callId': callId},
    missedCallNotification: const NotificationParams(showNotification: true, subtitle: 'Missed call from Hamagara', isShowCallback: false),
    android: const AndroidParams(
      isCustomNotification: true,
      isShowLogo: false,
      isShowCallID: true,
      isShowFullLockedScreen: true,
      ringtonePath: 'system_ringtone_default',
      backgroundColor: '#F1EADF',
      actionColor: '#C02A5E',
      textColor: '#1F1C1A',
      incomingCallNotificationChannelName: 'Hamagara calls',
      missedCallNotificationChannelName: 'Missed Hamagara calls',
      textAccept: 'Answer',
      textDecline: 'Decline',
    ),
  );
}

class HamagaraTask extends TaskHandler {
  IOWebSocketChannel? _socket;
  StreamSubscription<dynamic>? _messages;
  StreamSubscription<CallEvent?>? _callEvents;
  final _notifications = FlutterLocalNotificationsPlugin();
  bool _connecting = false;
  bool _connected = false;
  bool _stopped = false;
  int _failures = 0;
  int _noticeId = 1000;
  DateTime _nextTry = DateTime.fromMillisecondsSinceEpoch(0);
  String _statusText = 'Connecting…';

  @override
  Future<void> onStart(DateTime timestamp, TaskStarter starter) async {
    await _notifications.initialize(
      settings: const InitializationSettings(android: AndroidInitializationSettings('@mipmap/ic_launcher')),
    );
    _callEvents = FlutterCallkitIncoming.onEvent.listen(_onCallEvent);
    await _connect();
  }

  @override
  void onRepeatEvent(DateTime timestamp) {
    if (!_connected && !_connecting && DateTime.now().isAfter(_nextTry)) unawaited(_connect());
  }

  @override
  void onReceiveData(Object data) {
    if (data is Map && data['cmd'] == 'reconnect') {
      _failures = 0;
      _drop();
      unawaited(_connect());
    } else if (data is Map && data['cmd'] == 'status') {
      _report();
    }
  }

  @override
  Future<void> onDestroy(DateTime timestamp, bool isTimeout) async {
    _stopped = true;
    await _callEvents?.cancel();
    _drop();
  }

  Future<void> _connect() async {
    if (_connecting || _stopped) return;
    _connecting = true;
    try {
      final api = await CoreApi.load();
      if (!api.configured) {
        _setStatus(false, 'Set the Core address in Settings');
        return;
      }
      final socket = IOWebSocketChannel.connect(
        api.wsUri('/app/ws'),
        headers: api.authHeaders,
        pingInterval: const Duration(seconds: 25),
        connectTimeout: const Duration(seconds: 15),
      );
      await socket.ready;
      _socket = socket;
      _failures = 0;
      socket.sink.add(jsonEncode({'type': 'hello', 'device': 'Android phone'}));
      _messages = socket.stream.listen(_onMessage, onDone: _onClosed, onError: (_) => _onClosed());
      _setStatus(true, 'Connected');
    } catch (_) {
      _failures++;
      const steps = [2, 5, 10, 20, 30, 60];
      final wait = Duration(seconds: steps[min(_failures - 1, steps.length - 1)]);
      _nextTry = DateTime.now().add(wait);
      _setStatus(false, 'Offline · retrying in ${wait.inSeconds}s');
    } finally {
      _connecting = false;
    }
  }

  void _onClosed() {
    _drop();
    if (_stopped) return;
    _failures++;
    _nextTry = DateTime.now().add(const Duration(seconds: 2));
    _setStatus(false, 'Reconnecting…');
  }

  void _drop() {
    unawaited(_messages?.cancel());
    _messages = null;
    unawaited(_socket?.sink.close());
    _socket = null;
    _connected = false;
  }

  void _setStatus(bool connected, String text) {
    _connected = connected;
    _statusText = text;
    unawaited(FlutterForegroundTask.updateService(notificationTitle: 'Hamagara', notificationText: text));
    _report();
  }

  void _report() => FlutterForegroundTask.sendDataToMain({'connected': _connected, 'text': _statusText});

  Future<void> _onMessage(dynamic raw) async {
    final Map<String, dynamic> msg;
    try {
      msg = jsonDecode(raw as String) as Map<String, dynamic>;
    } catch (_) {
      return;
    }
    switch (msg['type']) {
      case 'ring':
        await FlutterCallkitIncoming.showCallkitIncoming(incomingCall(
          callId: msg['callId'] as String,
          title: msg['title'] as String? ?? 'Hamagara',
          ringSeconds: (msg['ringSeconds'] as num?)?.toInt() ?? 45,
        ));
      case 'cancel':
        await FlutterCallkitIncoming.endCall(callkitIdFor(msg['callId'] as String));
      case 'notify':
        final high = msg['priority'] == 'high';
        final body = msg['body'] as String? ?? '';
        await _notifications.show(
          id: _noticeId++,
          title: msg['title'] as String? ?? 'Hamagara',
          body: body,
          notificationDetails: NotificationDetails(
            android: AndroidNotificationDetails(
              high ? 'hamagara_important' : 'hamagara_updates',
              high ? 'Hamagara: needs you' : 'Hamagara updates',
              importance: high ? Importance.high : Importance.defaultImportance,
              priority: high ? Priority.high : Priority.defaultPriority,
              styleInformation: BigTextStyleInformation(body),
            ),
          ),
        );
    }
  }

  Future<void> _onCallEvent(CallEvent? event) async {
    if (event is! CallEventActionCallDecline) return;
    final callId = event.callKitParams.extra?['callId'];
    if (callId is! String) return;
    try {
      final api = await CoreApi.load();
      await api.post('/app/calls/$callId/decline');
    } catch (_) {
      // Core stops ringing on its own after the ring time.
    }
  }
}
