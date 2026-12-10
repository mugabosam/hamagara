import 'dart:convert';

import 'package:flutter_foreground_task/flutter_foreground_task.dart';
import 'package:http/http.dart' as http;

/// Where Core is and how to sign in. Stored with the foreground-task store, which
/// re-reads from disk each time, so the background service sees changes at once.
class CoreSettings {
  static const _urlKey = 'coreUrl';
  static const _tokenKey = 'coreToken';

  static Future<String> url() async => (await FlutterForegroundTask.getData<String>(key: _urlKey)) ?? '';
  static Future<String> token() async => (await FlutterForegroundTask.getData<String>(key: _tokenKey)) ?? '';

  static Future<void> save({required String url, required String token}) async {
    var clean = url.trim().replaceAll(RegExp(r'/+$'), '');
    if (clean.isNotEmpty && !clean.contains('://')) clean = 'http://$clean';
    await FlutterForegroundTask.saveData(key: _urlKey, value: clean);
    await FlutterForegroundTask.saveData(key: _tokenKey, value: token.trim());
  }
}

class CoreError implements Exception {
  CoreError(this.message);
  final String message;
  @override
  String toString() => message;
}

/// Talks to Hamagara Core over HTTP (through Tailscale).
class CoreApi {
  CoreApi(this.base, this.token);

  final String base;
  final String token;

  static Future<CoreApi> load() async => CoreApi(await CoreSettings.url(), await CoreSettings.token());

  bool get configured => base.isNotEmpty;

  Map<String, String> get authHeaders => {if (token.isNotEmpty) 'authorization': 'Bearer $token'};

  Uri wsUri(String path) {
    final uri = Uri.parse('$base$path');
    return uri.replace(scheme: uri.scheme == 'https' ? 'wss' : 'ws');
  }

  Future<dynamic> _send(String method, String path, [Object? body]) async {
    if (!configured) throw CoreError('Set the Core address in Settings');
    final request = http.Request(method, Uri.parse('$base$path'))..headers.addAll(authHeaders);
    if (body != null) {
      request.headers['content-type'] = 'application/json';
      request.body = jsonEncode(body);
    }
    final http.StreamedResponse response;
    try {
      response = await request.send().timeout(const Duration(seconds: 15));
    } catch (_) {
      throw CoreError("Can't reach $base. Check Tailscale on both devices.");
    }
    final text = await response.stream.bytesToString();
    final data = text.isEmpty ? null : jsonDecode(text);
    if (response.statusCode >= 400) {
      if (response.statusCode == 401) throw CoreError('Wrong API token');
      throw CoreError(data is Map && data['error'] is String ? data['error'] as String : 'Hamagara answered ${response.statusCode}');
    }
    return data;
  }

  Future<dynamic> get(String path) => _send('GET', path);
  Future<dynamic> post(String path, [Object? body]) => _send('POST', path, body ?? const <String, dynamic>{});
  Future<dynamic> patch(String path, Object body) => _send('PATCH', path, body);
  Future<dynamic> put(String path, Object body) => _send('PUT', path, body);
}
