// Dsh ZhiYao 自有云主机（Cloudflare + 域名）配置。
//
// 传输层是 Cloudflare Tunnel（HTTPS/WSS），不是 SSH：
//   客户端 -> https://<domain>/<path> -> Cloudflare -> 部署机 dsh web (127.0.0.1:<port>)
// 登录仍走 DSH 自身的启动令牌 + Host 守卫（与 dsh web --trusted-host 一致）。
//
// 凭据（一次性启动令牌）只存 SecretStore，本配置不存明文。

import 'dart:math' as math;

/// 一个已保存的自有云主机。持久化为 JSON 存 SharedPreferences（不含凭据）。
class CloudHostConfig {
  const CloudHostConfig({
    required this.id,
    required this.name,
    required this.domain,
    this.port = 443,
    this.path = '/',
  });

  /// 稳定 id（`cloud-<hex>`）；也是 SecretStore 里的命名空间。
  final String id;

  /// 显示名，如 "知遥云主机"。
  final String name;

  /// 对外域名，如 dsh.example.com（不含 https://）。
  final String domain;

  /// 对外端口：Cloudflare 一般是 443；非 443 时会写进 Host 守卫头。
  final int port;

  /// 挂载路径，默认根路径 `/`；若用 `/zy/` 要与 dsh web --prefix、Cloudflare 两侧一致。
  final String path;

  /// 对外基址，供 DshClient.connect 的 baseUri。
  Uri get baseUri => Uri(
    scheme: 'https',
    host: domain,
    port: port == 443 ? null : port,
    path: path.endsWith('/') ? path : '$path/',
  );

  /// 传给 DshClient 的 Host 守卫头；必须与部署机 dsh web 的 --trusted-host 一致。
  String get hostHeader => port == 443 ? domain : '$domain:$port';

  /// 改变连接目标的字段变化时，需要重连。
  String get connectionKey => [domain, port, path].join('\u0000');

  CloudHostConfig copyWith({String? name, String? domain, int? port, String? path}) => CloudHostConfig(
    id: id,
    name: name ?? this.name,
    domain: domain ?? this.domain,
    port: port ?? this.port,
    path: path ?? this.path,
  );

  Map<String, Object?> toJson() => {
    'id': id,
    'name': name,
    'domain': domain,
    'port': port,
    'path': path,
  };

  static CloudHostConfig? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final id = raw['id'];
    final domain = raw['domain'];
    if (id is! String || domain is! String || id.isEmpty || domain.isEmpty) return null;
    final name = raw['name'];
    final port = raw['port'];
    final path = raw['path'];
    return CloudHostConfig(
      id: id,
      name: name is String && name.trim().isNotEmpty ? name : domain,
      domain: domain.trim(),
      port: port is int && port > 0 && port < 65536 ? port : 443,
      path: path is String && path.trim().isNotEmpty ? path.trim() : '/',
    );
  }

  static String newId([math.Random? random]) {
    final r = random ?? math.Random.secure();
    final hex = List.generate(8, (_) => r.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
    return 'cloud-$hex';
  }

  /// SecretStore 里启动令牌的 key。
  static String tokenKey(String hostId) => 'cloud.$hostId.token';

  @override
  bool operator ==(Object other) =>
      other is CloudHostConfig && other.id == id && other.name == name && other.domain == domain && other.port == port && other.path == path;

  @override
  int get hashCode => Object.hash(id, name, domain, port, path);
}
