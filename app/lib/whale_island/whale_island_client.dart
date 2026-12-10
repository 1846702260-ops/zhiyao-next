// HTTP client for claiming a global sequential Whale Island number & DNA
// from `POST https://go.chimneys.ai/api/island/claim`.
//
// Sends the zero-scope GitHub OAuth bearer token only in the Authorization
// header and never logs or echoes credentials in exceptions or diagnostics.

import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;

import 'whale_island_dna.dart';

/// 鲸鱼岛/社交源（原版默认）。
///
/// 按 2026-12-10 隐私边界裁决：社交功能保留，用户主动发起时才请求；
/// **仅自动 pulse 默认关闭**（见 social_store 的 pulse DEFAULT 0）。
/// （原版角色素材的分发授权另按规划 §3 处理，与是否连接服务无关。）
const defaultWhaleIslandOrigin = String.fromEnvironment(
  'ZY_ISLAND_ORIGIN',
  defaultValue: 'https://go.chimneys.ai',
);

enum WhaleIslandClaimError {
  unauthorized('unauthorized'),
  notStarred('not_starred'),
  networkError('network_error');

  const WhaleIslandClaimError(this.wireCode);

  final String wireCode;
}

class WhaleIslandClaimException implements Exception {
  const WhaleIslandClaimException(this.error, {this.statusCode});

  final WhaleIslandClaimError error;
  final int? statusCode;

  @override
  String toString() => statusCode == null
      ? 'WhaleIslandClaimException(${error.wireCode})'
      : 'WhaleIslandClaimException(${error.wireCode}, status: $statusCode)';
}

/// Authoritative server-assigned Whale Island identity returned by `/api/island/claim`.
class WhaleIslandClaimResult {
  const WhaleIslandClaimResult({
    this.schemaVersion = whaleIslandDnaSchemaVersion,
    required this.serialNo,
    required this.githubId,
    required this.handle,
    required this.dna,
    required this.dnaHash,
    required this.claimedAt,
    required this.totalClaimed,
    this.workerSignature,
    this.fishId,
  });

  final int schemaVersion;
  final int serialNo;
  final int githubId;
  final String handle;
  final WhaleIslandDna dna;
  final String dnaHash;
  final String claimedAt;
  final int totalClaimed;
  final String? workerSignature;

  /// The social identity covered by the v2 proof. Required on network
  /// responses; locally constructed display data may omit it.
  final String? fishId;

  DateTime? get claimedAtTime => DateTime.tryParse(claimedAt);

  Map<String, Object?> toJson() => {
    'schemaVersion': schemaVersion,
    'serialNo': serialNo,
    'githubId': githubId,
    'handle': handle,
    'dnaHash': dnaHash,
    'dna': dna.toJson(),
    'claimedAt': claimedAt,
    'totalClaimed': totalClaimed,
    if (workerSignature != null) 'workerSignature': workerSignature,
    if (fishId != null) 'fishId': fishId,
  };

  static WhaleIslandClaimResult? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final schemaVersion = raw['schemaVersion'];
    if (schemaVersion != whaleIslandDnaSchemaVersion) return null;
    final serialNo = raw['serialNo'];
    final githubId = raw['githubId'];
    final handle = raw['handle'];
    final dnaHash = raw['dnaHash'];
    final claimedAt = raw['claimedAt'];
    final totalClaimed = raw['totalClaimed'];
    final dna = WhaleIslandDna.fromJson(raw['dna']);
    final fishId = raw['fishId'];
    if (serialNo is! int || serialNo < 1) return null;
    if (githubId is! int || githubId < 1) return null;
    if (handle is! String || handle.isEmpty) return null;
    if (dnaHash is! String || dnaHash.isEmpty) return null;
    if (claimedAt is! String || claimedAt.isEmpty) return null;
    if (totalClaimed is! int || totalClaimed < 1) return null;
    if (dna == null) return null;
    if (fishId is! String || !RegExp(r'^[0-9a-f]{20}$').hasMatch(fishId)) return null;
    return WhaleIslandClaimResult(
      schemaVersion: schemaVersion as int,
      serialNo: serialNo,
      githubId: githubId,
      handle: handle,
      dna: dna,
      dnaHash: dnaHash,
      claimedAt: claimedAt,
      totalClaimed: totalClaimed,
      workerSignature: raw['workerSignature'] is String ? raw['workerSignature'] as String : null,
      fishId: fishId,
    );
  }
}

class WhaleIslandClient {
  /// 知遥 Next（N1）：未配置源时 baseUrl 为空 Uri，调用返回「未接通」而不是外发。
  WhaleIslandClient({Uri? baseUrl, http.Client? client, this.timeout = const Duration(seconds: 15)})
    : baseUrl = baseUrl == null
          ? Uri()
          : _normalizeOrigin(baseUrl),
      _client = client,
      _ownsClient = client == null;

  final Uri baseUrl;
  final Duration timeout;
  http.Client? _client;
  final bool _ownsClient;

  static Uri _normalizeOrigin(Uri uri) => Uri(scheme: uri.scheme, host: uri.host, port: uri.hasPort ? uri.port : null);

  Uri get claimUri => baseUrl.resolve('/api/island/claim');
  Uri get statsUri => baseUrl.resolve('/api/island/stats');

  /// Claims (or idempotently fetches) the caller's global sequential Whale
  /// Island and requests its proof for [fishId].
  ///
  /// Throws [WhaleIslandClaimException] with a stable [WhaleIslandClaimError]
  /// on authentication failure, unstarred repository, or network/upstream error.
  Future<WhaleIslandClaimResult> claim(String githubAccessToken, {required String fishId}) async {
    // 知遥 Next（N1）：未配置源（baseUrl 为空）时明确不可用，不外发请求。
    if (baseUrl.host.isEmpty) {
      throw const WhaleIslandClaimException(WhaleIslandClaimError.networkError);
    }
    final token = githubAccessToken.trim();
    if (token.isEmpty) {
      throw const WhaleIslandClaimException(WhaleIslandClaimError.unauthorized);
    }

    final client = _client ?? http.Client();
    final disposeAfter = _ownsClient && _client == null;
    try {
      final response = await client
          .post(
            claimUri,
            headers: {
              'Authorization': 'Bearer $token',
              'Accept': 'application/json',
              'Content-Type': 'application/json',
            },
            body: jsonEncode({'fishId': fishId}),
          )
          .timeout(timeout);

      if (response.statusCode == 401) {
        throw const WhaleIslandClaimException(WhaleIslandClaimError.unauthorized, statusCode: 401);
      }
      if (response.statusCode == 403) {
        throw const WhaleIslandClaimException(WhaleIslandClaimError.notStarred, statusCode: 403);
      }
      if (response.statusCode != 200) {
        throw WhaleIslandClaimException(WhaleIslandClaimError.networkError, statusCode: response.statusCode);
      }

      final Object? decoded;
      try {
        decoded = jsonDecode(response.body);
      } on FormatException {
        throw const WhaleIslandClaimException(WhaleIslandClaimError.networkError, statusCode: 200);
      }
      final result = WhaleIslandClaimResult.fromJson(decoded);
      if (result == null) {
        throw const WhaleIslandClaimException(WhaleIslandClaimError.networkError, statusCode: 200);
      }
      return result;
    } on WhaleIslandClaimException {
      rethrow;
    } on Object {
      throw const WhaleIslandClaimException(WhaleIslandClaimError.networkError);
    } finally {
      if (disposeAfter) client.close();
    }
  }

  /// Fetches the public count of claimed Whale Islands from `GET /api/island/stats`.
  ///
  /// Fails silently by returning `null` on any network, HTTP, or schema error
  /// so UI entry points are never blocked.
  Future<int?> fetchTotalClaimed() async {
    final client = _client ?? http.Client();
    final disposeAfter = _ownsClient && _client == null;
    try {
      final response = await client.get(statsUri, headers: const {'Accept': 'application/json'}).timeout(timeout);
      if (response.statusCode != 200) return null;
      final Object? decoded;
      try {
        decoded = jsonDecode(response.body);
      } on FormatException {
        return null;
      }
      if (decoded is! Map) return null;
      if (decoded['schemaVersion'] != whaleIslandDnaSchemaVersion) return null;
      final totalClaimed = decoded['totalClaimed'];
      if (totalClaimed is! int || totalClaimed < 0) return null;
      return totalClaimed;
    } on Object {
      return null;
    } finally {
      if (disposeAfter) client.close();
    }
  }

  void close() {
    if (_ownsClient) {
      _client?.close();
      _client = null;
    }
  }
}

/// Formats a sequential Whale Island number as zero-padded digits (`00043`)
/// for templates that already include the `NO.` prefix.
String formatWhaleIslandSerialDigits(int serialNo) => serialNo.toString().padLeft(5, '0');

/// 知遥 Next（N1）：鲸鱼岛/社交源。未配置时返回空 Uri，
/// 由调用方按「未接通」处理——**不再回落上游**。
final whaleIslandOriginProvider = Provider<Uri?>((_) {
  const configured = String.fromEnvironment(
    'ZY_ISLAND_ORIGIN',
    defaultValue: defaultWhaleIslandOrigin,
  );
  if (configured.trim().isEmpty) return null;
  return Uri.tryParse(configured.trim());
});

final whaleIslandClientProvider = Provider<WhaleIslandClient>((ref) {
  final client = WhaleIslandClient(baseUrl: ref.watch(whaleIslandOriginProvider));
  ref.onDispose(client.close);
  return client;
});

final whaleIslandTotalClaimedProvider = FutureProvider<int?>((ref) {
  return ref.watch(whaleIslandClientProvider).fetchTotalClaimed();
});
