import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';

import 'audit_entry.dart';

/// Stores audit entries as one JSON-lines file per day, keyed by UTC date.
/// Each line is a self-contained JSON object so appending is atomic.
class AuditStore {
  AuditStore._();
  static AuditStore? _instance;

  static Future<AuditStore> instance() async {
    if (_instance != null) return _instance!;
    final store = AuditStore._();
    await store._init();
    _instance = store;
    return store;
  }

  late final Directory _root;

  Future<void> _init() async {
    final docs = await getApplicationDocumentsDirectory();
    _root = Directory('${docs.path}/audit_log');
    if (!_root.existsSync()) _root.createSync(recursive: true);
  }

  File _file(DateTime date) {
    final key = '${date.year}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}';
    return File('${_root.path}/$key.jsonl');
  }

  /// Append an entry to its day file.
  Future<void> append(AuditEntry entry) async {
    final file = _file(entry.timestamp);
    await file.writeAsString('${jsonEncode(entry.toJson())}\n', mode: FileMode.append);
  }

  /// Read all entries for a UTC date.
  Future<List<AuditEntry>> forDate(DateTime date) async {
    final file = _file(date);
    if (!file.existsSync()) return const [];
    final lines = await file.readAsLines();
    return lines
        .where((l) => l.trim().isNotEmpty)
        .map((l) => AuditEntry.fromJson(jsonDecode(l) as Map<String, dynamic>))
        .toList();
  }

  /// Get the hash of the last entry recorded, or the genesis hash.
  Future<String> lastHash() async {
    // Walk backwards from today to find the most recent entry.
    var date = DateTime.now().toUtc();
    for (var i = 0; i < 365; i++) {
      final entries = await forDate(date);
      if (entries.isNotEmpty) return entries.last.hash;
      date = date.subtract(const Duration(days: 1));
    }
    return '0' * 64; // genesis
  }

  /// All dates that have entries, most recent first.
  Future<List<DateTime>> activeDates() async {
    if (!_root.existsSync()) return const [];
    final files = _root.listSync().whereType<File>().toList()
      ..sort((a, b) => b.path.compareTo(a.path));
    return files
        .map((f) {
          final name = f.uri.pathSegments.last.replaceAll('.jsonl', '');
          return DateTime.tryParse(name);
        })
        .whereType<DateTime>()
        .toList();
  }

  /// Verify the full hash chain for a given date. Returns the index of the
  /// first broken entry, or -1 if the chain is intact.
  Future<int> verifyChain(DateTime date) async {
    final entries = await forDate(date);
    for (var i = 0; i < entries.length; i++) {
      if (!entries[i].verifyIntegrity()) return i;
      if (i > 0 && entries[i].previousHash != entries[i - 1].hash) return i;
    }
    return -1;
  }

  /// Export a day's entries as a formatted JSON string.
  Future<String> exportDay(DateTime date) async {
    final entries = await forDate(date);
    final data = {
      'exportedAt': DateTime.now().toUtc().toIso8601String(),
      'date': '${date.year}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}',
      'entryCount': entries.length,
      'chainIntact': (await verifyChain(date)) == -1,
      'entries': entries.map((e) => e.toJson()).toList(),
    };
    return const JsonEncoder.withIndent('  ').convert(data);
  }
}
