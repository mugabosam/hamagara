import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:uuid/uuid.dart';

enum AuditCategory { call, permission, question, presence, system, settings }

enum AuditActor { user, system, claude }

class AuditEntry {
  AuditEntry({
    required this.id,
    required this.timestamp,
    required this.category,
    required this.action,
    required this.detail,
    required this.actor,
    required this.previousHash,
    required this.hash,
    this.metadata = const {},
  });

  final String id;
  final DateTime timestamp;
  final AuditCategory category;
  final String action;
  final String detail;
  final AuditActor actor;
  final String previousHash;
  final String hash;
  final Map<String, dynamic> metadata;

  static const _uuid = Uuid();

  /// Build a new entry chained to the previous hash.
  factory AuditEntry.create({
    required AuditCategory category,
    required String action,
    required String detail,
    required AuditActor actor,
    required String previousHash,
    Map<String, dynamic> metadata = const {},
  }) {
    final id = _uuid.v4();
    final timestamp = DateTime.now().toUtc();
    final payload = '$id|${timestamp.toIso8601String()}|${category.name}|$action|$detail|${actor.name}|$previousHash';
    final hash = sha256.convert(utf8.encode(payload)).toString();
    return AuditEntry(
      id: id,
      timestamp: timestamp,
      category: category,
      action: action,
      detail: detail,
      actor: actor,
      previousHash: previousHash,
      hash: hash,
      metadata: metadata,
    );
  }

  /// Recompute the hash and check it matches. Returns false if tampered.
  bool verifyIntegrity() {
    final payload = '$id|${timestamp.toIso8601String()}|${category.name}|$action|$detail|${actor.name}|$previousHash';
    final expected = sha256.convert(utf8.encode(payload)).toString();
    return expected == hash;
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'timestamp': timestamp.toIso8601String(),
        'category': category.name,
        'action': action,
        'detail': detail,
        'actor': actor.name,
        'previousHash': previousHash,
        'hash': hash,
        'metadata': metadata,
      };

  factory AuditEntry.fromJson(Map<String, dynamic> json) => AuditEntry(
        id: json['id'] as String,
        timestamp: DateTime.parse(json['timestamp'] as String),
        category: AuditCategory.values.byName(json['category'] as String),
        action: json['action'] as String,
        detail: json['detail'] as String,
        actor: AuditActor.values.byName(json['actor'] as String),
        previousHash: json['previousHash'] as String,
        hash: json['hash'] as String,
        metadata: (json['metadata'] as Map<String, dynamic>?) ?? const {},
      );
}
