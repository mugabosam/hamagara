import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_callkit_incoming/flutter_callkit_incoming.dart';
import 'package:speech_to_text/speech_to_text.dart';
import 'package:web_socket_channel/io.dart';

import 'call_audio.dart';
import 'core_api.dart';
import 'views/call_view.dart';

// A call with Hamagara. Core sends steps: "say" (speak this) and "prompt" (speak
// this, then wait for an answer: a spoken one, a menu choice or keypad press, or a PIN).
// The phone does the speaking and listening itself; only text goes over the network.

class CallScreen extends StatefulWidget {
  const CallScreen({super.key, required this.callId, this.callkitId, this.outgoing = false});

  final String callId;

  /// Set when the call came in through the ringing screen, so it can be cleared at the end.
  final String? callkitId;

  /// True when you called Hamagara.
  final bool outgoing;

  @override
  State<CallScreen> createState() => _CallScreenState();
}

class _CallScreenState extends State<CallScreen> {
  final _audio = CallAudio();
  final _stt = SpeechToText();
  IOWebSocketChannel? _socket;
  bool _sttReady = false;
  bool _failed = false;
  bool _ended = false;
  bool _speaking = false;
  bool _listening = false;
  bool _muted = false;
  bool _speaker = false;
  bool _keypad = false;
  String _caption = '';
  String? _reply;
  String _heard = '';
  String _pin = '';
  CallPrompt? _prompt;
  DateTime? _promptDeadline;
  int _listenTries = 0;
  DateTime? _connectedAt;
  Duration _talked = Duration.zero;
  Timer? _timeout;
  Timer? _clock;

  @override
  void initState() {
    super.initState();
    unawaited(_start());
  }

  @override
  void dispose() {
    _timeout?.cancel();
    _clock?.cancel();
    unawaited(_stt.cancel());
    unawaited(_quiet(_audio.end));
    unawaited(_socket?.sink.close());
    super.dispose();
  }

  /// Runs an audio command, ignoring failures: a call must go on even if the sound side complains.
  Future<void> _quiet(Future<void> Function() action) async {
    try {
      await action();
    } catch (_) {}
  }

  Future<void> _start() async {
    await _quiet(() => _audio.start());
    try {
      _sttReady = await _stt.initialize(onStatus: _onListenStatus, onError: (_) => _onListenStatus('notListening'));
    } catch (_) {
      _sttReady = false;
    }
    if (!_sttReady) _muted = true;
    try {
      final api = await CoreApi.load();
      final socket = IOWebSocketChannel.connect(
        api.wsUri('/app/calls/${widget.callId}/ws'),
        headers: api.authHeaders,
        connectTimeout: const Duration(seconds: 15),
      );
      await socket.ready;
      if (!mounted) return;
      _socket = socket;
      if (widget.callkitId != null) unawaited(FlutterCallkitIncoming.setCallConnected(widget.callkitId!));
      setState(() => _connectedAt = DateTime.now());
      _clock = Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted && !_ended) setState(() {});
      });
      socket.stream.listen(_onMessage, onDone: _onEnded, onError: (_) => _onEnded());
    } catch (_) {
      if (mounted) setState(() => _failed = true);
      _onEnded();
    }
  }

  void _onMessage(dynamic raw) {
    final msg = jsonDecode(raw as String) as Map<String, dynamic>;
    if (msg['type'] == 'end') {
      _onEnded();
      return;
    }
    if (msg['type'] == 'step') unawaited(_onStep(msg['step'] as Map<String, dynamic>));
  }

  Future<void> _onStep(Map<String, dynamic> step) async {
    final id = step['id'] as String;
    final text = step['text'] as String;
    setState(() {
      _caption = text;
      _reply = null;
    });
    if (step['type'] == 'say') {
      await _speak(text);
      _send({'type': 'done', 'stepId': id, 'reply': {'kind': 'timeout'}});
      return;
    }
    final prompt = CallPrompt(
      id,
      text,
      [for (final c in (step['choices'] as List? ?? const [])) (key: c['key'] as String, label: c['label'] as String)],
      step['listen'] == true,
      step['pin'] == true,
      (step['timeoutMs'] as num?)?.toInt() ?? 12000,
    );
    setState(() {
      _prompt = prompt;
      _pin = '';
      _heard = '';
      _listenTries = 0;
    });
    await _speak(text);
    if (_prompt?.id != id) return; // answered while it was speaking
    _promptDeadline = DateTime.now().add(Duration(milliseconds: prompt.timeoutMs));
    _timeout = Timer(Duration(milliseconds: prompt.timeoutMs), () => _answer(id, {'kind': 'timeout'}));
    if (prompt.listen) await _listen(prompt);
  }

  Future<void> _speak(String text) async {
    if (_ended) return;
    setState(() => _speaking = true);
    try {
      await _audio.speak(text);
    } catch (_) {}
    if (mounted) setState(() => _speaking = false);
  }

  /// Listens for a spoken answer, the way the other side of a phone call does.
  Future<void> _listen(CallPrompt prompt) async {
    if (!_sttReady || _muted || _ended || _prompt?.id != prompt.id || !prompt.listen || _stt.isListening) return;
    final left = _promptDeadline?.difference(DateTime.now()) ?? Duration(milliseconds: prompt.timeoutMs);
    if (left < const Duration(seconds: 2)) return;
    _listenTries++;
    setState(() {
      _listening = true;
      _heard = '';
    });
    try {
      await _stt.listen(
        onResult: (r) {
          if (_prompt?.id != prompt.id) return;
          setState(() => _heard = r.recognizedWords);
          if (r.finalResult && r.recognizedWords.trim().isNotEmpty) {
            _answer(prompt.id, {'kind': 'speech', 'text': r.recognizedWords.trim()});
          }
        },
        listenOptions: SpeechListenOptions(
          partialResults: true,
          cancelOnError: true,
          listenMode: ListenMode.dictation,
          listenFor: left,
          pauseFor: const Duration(seconds: 3),
        ),
      );
    } catch (_) {
      if (mounted) setState(() => _listening = false);
    }
  }

  /// The recogniser stops after a silence; keep listening while the question is still open.
  void _onListenStatus(String status) {
    if (status != 'done' && status != 'notListening') return;
    if (!mounted) return;
    setState(() => _listening = false);
    final prompt = _prompt;
    if (prompt == null || _listenTries >= 4) return;
    Timer(const Duration(milliseconds: 400), () {
      if (mounted && _prompt?.id == prompt.id && !_listening) unawaited(_listen(prompt));
    });
  }

  void _answer(String stepId, Map<String, dynamic> reply) {
    final prompt = _prompt;
    if (prompt == null || prompt.id != stepId) return;
    _timeout?.cancel();
    unawaited(_stt.cancel());
    unawaited(_quiet(_audio.stop));
    setState(() {
      _reply = switch (reply['kind']) {
        'key' when prompt.pin => 'PIN entered',
        'key' => prompt.choices.where((c) => c.key == reply['key']).map((c) => c.label).firstOrNull ?? reply['key'] as String,
        'speech' => '“${reply['text']}”',
        _ => null,
      };
      _prompt = null;
      _listening = false;
      _heard = '';
      _pin = '';
    });
    _send({'type': 'done', 'stepId': stepId, 'reply': reply});
  }

  /// A keypad press: part of a PIN, or the number of a menu option.
  void _digit(String d) {
    final prompt = _prompt;
    if (prompt == null) return;
    if (prompt.pin) {
      if (RegExp(r'^\d$').hasMatch(d)) setState(() => _pin = _pin.length < 8 ? '$_pin$d' : _pin);
      return;
    }
    if (prompt.choices.any((c) => c.key == d)) _answer(prompt.id, {'kind': 'key', 'key': d});
  }

  void _pinOk() {
    final prompt = _prompt;
    if (prompt != null && prompt.pin && _pin.length >= 4) _answer(prompt.id, {'kind': 'key', 'key': _pin});
  }

  void _toggleMute() {
    final prompt = _prompt;
    setState(() {
      _muted = !_muted;
      if (_muted) _listening = false;
    });
    if (_muted) {
      unawaited(_stt.cancel());
    } else if (prompt != null && !_speaking) {
      _listenTries = 0;
      unawaited(_listen(prompt));
    }
  }

  void _toggleSpeaker() {
    setState(() => _speaker = !_speaker);
    unawaited(_quiet(() => _audio.setSpeaker(_speaker)));
  }

  void _send(Map<String, dynamic> msg) {
    try {
      _socket?.sink.add(jsonEncode(msg));
    } catch (_) {}
  }

  void _hangUp() {
    _send({'type': 'hangup'});
    _onEnded();
  }

  void _onEnded() {
    if (_ended) return;
    _ended = true;
    final connectedAt = _connectedAt;
    if (connectedAt != null) _talked = DateTime.now().difference(connectedAt);
    _timeout?.cancel();
    _clock?.cancel();
    unawaited(_stt.cancel());
    unawaited(_quiet(_audio.end));
    unawaited(_socket?.sink.close());
    if (widget.callkitId != null) unawaited(FlutterCallkitIncoming.endCall(widget.callkitId!));
    if (!mounted) return;
    setState(() {
      _prompt = null;
      _listening = false;
      _speaking = false;
      _keypad = false;
    });
    Future.delayed(const Duration(milliseconds: 1800), () {
      if (mounted) Navigator.of(context).maybePop();
    });
  }

  static String _clockText(Duration d) {
    String two(int n) => n.toString().padLeft(2, '0');
    final h = d.inHours;
    return h > 0 ? '$h:${two(d.inMinutes % 60)}:${two(d.inSeconds % 60)}' : '${two(d.inMinutes)}:${two(d.inSeconds % 60)}';
  }

  String get _status {
    if (_failed) return 'Could not connect';
    final connectedAt = _connectedAt;
    if (_ended) return connectedAt == null ? 'Call ended' : 'Call ended · ${_clockText(_talked)}';
    if (connectedAt == null) return widget.outgoing ? 'Calling…' : 'Connecting…';
    return _clockText(DateTime.now().difference(connectedAt));
  }

  @override
  Widget build(BuildContext context) {
    final prompt = _prompt;
    return PopScope(
      canPop: _ended,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _hangUp();
      },
      child: CallView(
        status: _status,
        caption: _caption,
        reply: _reply,
        prompt: prompt,
        speaking: _speaking,
        listening: _listening,
        heard: _heard,
        pinLength: _pin.length,
        muted: _muted,
        canListen: _sttReady,
        speaker: _speaker,
        keypad: _keypad,
        ended: _ended,
        onChoice: (key) {
          if (prompt != null) _answer(prompt.id, {'kind': 'key', 'key': key});
        },
        onDigit: _digit,
        onPinBack: () => setState(() => _pin = _pin.isEmpty ? '' : _pin.substring(0, _pin.length - 1)),
        onPinOk: _pinOk,
        onMute: _toggleMute,
        onSpeaker: _toggleSpeaker,
        onKeypad: () => setState(() => _keypad = !_keypad),
        onHangUp: _hangUp,
      ),
    );
  }
}
