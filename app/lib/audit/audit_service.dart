import 'dart:async';

import 'audit_entry.dart';
import 'audit_store.dart';

/// Global audit service. Call [AuditService.log] from anywhere in the app.
class AuditService {
  AuditService._();
  static AuditService? _instance;
  static AuditService get I {
    assert(_instance != null, 'Call AuditService.init() first');
    return _instance!;
  }

  late final AuditStore _store;
  String _lastHash = '0' * 64;

  /// One-time setup at app start.
  static Future<void> init() async {
    if (_instance != null) return;
    final svc = AuditService._();
    svc._store = await AuditStore.instance();
    svc._lastHash = await svc._store.lastHash();
    _instance = svc;
    svc._record(
      category: AuditCategory.system,
      action: 'app_start',
      detail: 'Audit service initialised',
      actor: AuditActor.system,
    );
  }

  final _controller = StreamController<AuditEntry>.broadcast();

  /// Live stream of new entries — the UI listens here.
  Stream<AuditEntry> get stream => _controller.stream;

  AuditStore get store => _store;

  Future<void> _record({
    required AuditCategory category,
    required String action,
    required String detail,
    required AuditActor actor,
    Map<String, dynamic> metadata = const {},
  }) async {
    final entry = AuditEntry.create(
      category: category,
      action: action,
      detail: detail,
      actor: actor,
      previousHash: _lastHash,
      metadata: metadata,
    );
    await _store.append(entry);
    _lastHash = entry.hash;
    _controller.add(entry);
  }

  // ---- Public logging methods ----

  Future<void> logCall({required String action, required String detail, Map<String, dynamic> meta = const {}}) =>
      _record(category: AuditCategory.call, action: action, detail: detail, actor: AuditActor.user, metadata: meta);

  Future<void> logPermission({required String action, required String detail, Map<String, dynamic> meta = const {}}) =>
      _record(category: AuditCategory.permission, action: action, detail: detail, actor: AuditActor.user, metadata: meta);

  Future<void> logQuestion({required String action, required String detail, Map<String, dynamic> meta = const {}}) =>
      _record(category: AuditCategory.question, action: action, detail: detail, actor: AuditActor.user, metadata: meta);

  Future<void> logPresence({required String from, required String to}) =>
      _record(category: AuditCategory.presence, action: 'presence_change', detail: 'Changed from $from to $to', actor: AuditActor.user);

  Future<void> logSystem({required String action, required String detail}) =>
      _record(category: AuditCategory.system, action: action, detail: detail, actor: AuditActor.system);

  Future<void> logSettings({required String action, required String detail}) =>
      _record(category: AuditCategory.settings, action: action, detail: detail, actor: AuditActor.user);
}
