import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_callkit_incoming/flutter_callkit_incoming.dart';
import 'package:flutter_foreground_task/flutter_foreground_task.dart';
import 'package:speech_to_text/speech_to_text.dart';

import 'core_api.dart';
import 'service.dart';
import 'views/settings_view.dart';
import 'views/ui.dart';

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  final _url = TextEditingController();
  final _token = TextEditingController();
  final _pin = TextEditingController();
  final _currentPin = TextEditingController();
  bool _hasPin = false;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    _url.dispose();
    _token.dispose();
    _pin.dispose();
    _currentPin.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    _url.text = await CoreSettings.url();
    _token.text = await CoreSettings.token();
    try {
      final settings = await (await CoreApi.load()).get('/settings') as Map<String, dynamic>;
      if (mounted) setState(() => _hasPin = settings['hasPin'] == true);
    } catch (_) {}
    if (mounted) setState(() {});
  }

  Future<void> _save() async {
    await CoreSettings.save(url: _url.text, token: _token.text);
    _url.text = await CoreSettings.url();
    try {
      final status = await (await CoreApi.load()).get('/status') as Map<String, dynamic>;
      final permission = await FlutterForegroundTask.checkNotificationPermission();
      if (permission != NotificationPermission.granted) await FlutterForegroundTask.requestNotificationPermission();
      await startOrReconnectService();
      if (!mounted) return;
      setState(() => _hasPin = status['hasPin'] == true);
      showToast(context, 'Connected');
    } catch (e) {
      if (mounted) showToast(context, e.toString(), error: true);
    }
  }

  Future<void> _savePin() async {
    try {
      await (await CoreApi.load()).put('/settings/pin', {
        'pin': _pin.text.trim(),
        if (_hasPin) 'currentPin': _currentPin.text.trim(),
      });
      _pin.clear();
      _currentPin.clear();
      if (!mounted) return;
      setState(() => _hasPin = true);
      showToast(context, 'PIN saved');
    } catch (e) {
      if (mounted) showToast(context, e.toString(), error: true);
    }
  }

  Future<void> _permissions() async {
    // Asks for the microphone the first time.
    await SpeechToText().initialize();
    await FlutterForegroundTask.requestNotificationPermission();
    if (!await FlutterCallkitIncoming.canUseFullScreenIntent()) await FlutterCallkitIncoming.requestFullIntentPermission();
    if (!await FlutterForegroundTask.isIgnoringBatteryOptimizations) await FlutterForegroundTask.requestIgnoreBatteryOptimization();
    if (mounted) showToast(context, 'Permissions checked');
  }

  @override
  Widget build(BuildContext context) {
    return SettingsView(
      url: _url,
      token: _token,
      pin: _pin,
      currentPin: _currentPin,
      hasPin: _hasPin,
      onSave: _save,
      onSavePin: _savePin,
      onPermissions: _permissions,
    );
  }
}
