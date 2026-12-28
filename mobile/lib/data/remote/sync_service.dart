import 'dart:async';
import 'dart:convert';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:sqflite/sqflite.dart';

import '../../core/config.dart';
import '../local/database_helper.dart';

class SyncService extends ChangeNotifier {
  final Dio _dio = Dio(BaseOptions(
    connectTimeout: const Duration(seconds: 12),
    receiveTimeout: const Duration(seconds: 20),
  ));

  bool isOnline = true;
  bool isSyncing = false;
  int pendingCount = 0;
  DateTime? lastSyncedAt;
  String? lastSyncError;
  Map<String, dynamic>? currentUser;
  Map<String, dynamic>? latestAppRelease;

  StreamSubscription? _connSub;

  Future<void> init() async {
    final prefs = await SharedPreferences.getInstance();
    final userJson = prefs.getString('user_json');
    if (userJson != null) {
      currentUser = jsonDecode(userJson) as Map<String, dynamic>;
    }
    final lastStr = prefs.getString('last_synced_at');
    if (lastStr != null) lastSyncedAt = DateTime.tryParse(lastStr);
    pendingCount = await DatabaseHelper.instance.getPendingSyncCount();

    final conn = await Connectivity().checkConnectivity();
    isOnline = !conn.contains(ConnectivityResult.none);

    _connSub = Connectivity().onConnectivityChanged.listen((results) {
      final nowOnline = !results.contains(ConnectivityResult.none);
      if (nowOnline && !isOnline) {
        isOnline = true;
        notifyListeners();
        syncNow();
      } else {
        isOnline = nowOnline;
        notifyListeners();
      }
    });
    notifyListeners();
  }

  Future<String> _apiBase() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString('api_base_url') ?? AppConfig.defaultApiBaseUrl;
  }

  Future<String?> _token() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString('access_token');
  }

  Future<void> login(String phone, String password, {String? customApiUrl}) async {
    final prefs = await SharedPreferences.getInstance();
    if (customApiUrl != null && customApiUrl.trim().isNotEmpty) {
      await prefs.setString('api_base_url', customApiUrl.trim());
    }
    final base = await _apiBase();
    final resp = await _dio.post('$base/auth/login/', data: {
      'phone': phone.trim(),
      'password': password,
    });
    final data = resp.data as Map<String, dynamic>;
    await prefs.setString('access_token', data['access']);
    await prefs.setString('refresh_token', data['refresh']);
    await prefs.setString('user_json', jsonEncode(data['user']));
    currentUser = data['user'] as Map<String, dynamic>;
    notifyListeners();
    await syncNow(fullPull: true);
    await checkAppUpdate();
  }

  Future<void> logout() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('access_token');
    await prefs.remove('refresh_token');
    await prefs.remove('user_json');
    await prefs.remove('sync_version');
    await DatabaseHelper.instance.clearAllLocalData();
    currentUser = null;
    pendingCount = 0;
    notifyListeners();
  }

  Future<void> refreshPendingCount() async {
    pendingCount = await DatabaseHelper.instance.getPendingSyncCount();
    notifyListeners();
  }

  Future<void> syncNow({bool fullPull = false}) async {
    final token = await _token();
    if (token == null || !isOnline || isSyncing) return;

    isSyncing = true;
    lastSyncError = null;
    notifyListeners();

    try {
      final base = await _apiBase();
      final headers = {'Authorization': 'Bearer $token'};
      final db = await DatabaseHelper.instance.database;

      // 1) PUSH offline queue
      final pendingOps = await DatabaseHelper.instance.getPendingSyncOps();
      if (pendingOps.isNotEmpty) {
        final payloadOps = pendingOps
            .map((op) => {
                  'client_uuid': op['client_uuid'],
                  'type': op['op_type'],
                  'payload': jsonDecode(op['payload_json'] as String),
                })
            .toList();

        final pushResp = await _dio.post(
          '$base/sync/push/',
          data: {'device_id': 'android-apk', 'operations': payloadOps},
          options: Options(headers: headers),
        );

        final results = (pushResp.data['results'] as List?) ?? [];
        for (final r in results) {
          final uuid = r['client_uuid'] as String?;
          final st = r['status'] as String?;
          if (uuid == null) continue;
          if (st == 'APPLIED' || st == 'ALREADY_APPLIED') {
            await DatabaseHelper.instance.markSyncOpApplied(uuid);
          } else {
            await DatabaseHelper.instance.markSyncOpFailed(uuid, (r['error'] ?? 'Xatolik').toString());
          }
        }
      }

      // 2) PULL delta changes from server
      final prefs = await SharedPreferences.getInstance();
      final sinceVersion = fullPull ? 0 : (prefs.getInt('sync_version') ?? 0);
      final pullResp = await _dio.get(
        '$base/sync/pull/',
        queryParameters: {'since_version': sinceVersion},
        options: Options(headers: headers),
      );
      final pull = pullResp.data as Map<String, dynamic>;

      await db.transaction((txn) async {
        for (final u in (pull['units'] as List? ?? [])) {
          await txn.insert(
            'units',
            {
              'id': u['id'],
              'client_uuid': u['client_uuid'],
              'name': u['name'],
              'short_name': u['short_name'],
            },
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
        }

        for (final p in (pull['products'] as List? ?? [])) {
          await txn.insert(
            'products',
            {
              'id': p['id'],
              'client_uuid': p['client_uuid'],
              'name': p['name'],
              'barcode': p['barcode'] ?? '',
              'base_unit_id': p['base_unit'],
              'base_unit_name': p['base_unit_name'] ?? 'dona',
              'cost_price': double.tryParse('${p['cost_price'] ?? 0}') ?? 0,
              'sell_price': double.tryParse('${p['sell_price'] ?? 0}') ?? 0,
              'stock_qty': double.tryParse('${p['stock_qty'] ?? 0}') ?? 0,
              'min_stock': double.tryParse('${p['min_stock'] ?? 5}') ?? 5,
              'warehouse_location': p['warehouse_location'] ?? '',
              'conversions_json': jsonEncode(p['conversions'] ?? []),
              'updated_at': p['updated_at'],
            },
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
        }

        for (final c in (pull['customers'] as List? ?? [])) {
          await txn.insert(
            'customers',
            {
              'id': c['id'],
              'client_uuid': c['client_uuid'],
              'full_name': c['full_name'],
              'phone': c['phone'],
              'address': c['address'] ?? '',
            },
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
        }

        for (final d in (pull['debts'] as List? ?? [])) {
          await txn.insert(
            'debts',
            {
              'id': d['id'],
              'client_uuid': d['client_uuid'],
              'customer_name': d['customer_name'] ?? '',
              'customer_phone': d['customer_phone'] ?? '',
              'items_summary': d['items_summary'] ?? '',
              'total_amount': double.tryParse('${d['total_amount'] ?? 0}') ?? 0,
              'initial_payment': double.tryParse('${d['initial_payment'] ?? 0}') ?? 0,
              'remaining_amount': double.tryParse('${d['remaining_amount'] ?? 0}') ?? 0,
              'issued_date': d['issued_date'] ?? '',
              'due_date': d['due_date'] ?? '',
              'status': d['status'] ?? 'OPEN',
              'synced': 1,
            },
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
        }

        for (final s in (pull['sales'] as List? ?? [])) {
          await txn.insert(
            'sales',
            {
              'id': s['id'],
              'client_uuid': s['client_uuid'],
              'customer_name': s['customer_name'] ?? 'Naqd mijoz',
              'customer_phone': s['customer_phone'] ?? '',
              'payment_type': s['payment_type'] ?? 'CASH',
              'total_amount': double.tryParse('${s['total_amount'] ?? 0}') ?? 0,
              'paid_amount': double.tryParse('${s['paid_amount'] ?? 0}') ?? 0,
              'debt_amount': double.tryParse('${s['debt_amount'] ?? 0}') ?? 0,
              'items_json': jsonEncode(s['items'] ?? []),
              'sold_at': s['sold_at'] ?? s['created_at'] ?? DateTime.now().toIso8601String(),
              'synced': 1,
            },
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
        }
      });

      final newVer = pull['current_sync_version'] as int? ?? sinceVersion;
      await prefs.setInt('sync_version', newVer);
      lastSyncedAt = DateTime.now();
      await prefs.setString('last_synced_at', lastSyncedAt!.toIso8601String());
    } catch (e) {
      lastSyncError = e.toString();
    } finally {
      pendingCount = await DatabaseHelper.instance.getPendingSyncCount();
      isSyncing = false;
      notifyListeners();
    }
  }

  Future<void> checkAppUpdate() async {
    try {
      final base = await _apiBase();
      final resp = await _dio.get('$base/shops/app/version/');
      final data = resp.data as Map<String, dynamic>;
      final code = data['version_code'] as int? ?? 1;
      if (code > AppConfig.currentVersionCode) {
        latestAppRelease = data;
        notifyListeners();
      }
    } catch (_) {
      // Ignore update check failure when offline
    }
  }

  @override
  void dispose() {
    _connSub?.cancel();
    super.dispose();
  }
}
