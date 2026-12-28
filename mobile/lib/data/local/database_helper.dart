import 'dart:convert';
import 'package:path/path.dart';
import 'package:sqflite/sqflite.dart';

class DatabaseHelper {
  static final DatabaseHelper instance = DatabaseHelper._init();
  static Database? _database;

  DatabaseHelper._init();

  Future<Database> get database async {
    if (_database != null) return _database!;
    _database = await _initDB('mebelpos_offline.db');
    return _database!;
  }

  Future<Database> _initDB(String fileName) async {
    final dbPath = await getDatabasesPath();
    final path = join(dbPath, fileName);
    return openDatabase(path, version: 1, onCreate: _createDB);
  }

  Future<void> _createDB(Database db, int version) async {
    await db.execute('''
      CREATE TABLE units (
        id INTEGER,
        client_uuid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        short_name TEXT NOT NULL
      )
    ''');

    await db.execute('''
      CREATE TABLE products (
        id INTEGER,
        client_uuid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        barcode TEXT DEFAULT '',
        base_unit_id INTEGER,
        base_unit_name TEXT DEFAULT 'dona',
        cost_price REAL DEFAULT 0,
        sell_price REAL DEFAULT 0,
        stock_qty REAL DEFAULT 0,
        min_stock REAL DEFAULT 5,
        warehouse_location TEXT DEFAULT '',
        conversions_json TEXT DEFAULT '[]',
        updated_at TEXT
      )
    ''');

    await db.execute('''
      CREATE TABLE customers (
        id INTEGER,
        client_uuid TEXT PRIMARY KEY,
        full_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        address TEXT DEFAULT ''
      )
    ''');

    await db.execute('''
      CREATE TABLE sales (
        id INTEGER,
        client_uuid TEXT PRIMARY KEY,
        customer_name TEXT DEFAULT 'Naqd mijoz',
        customer_phone TEXT DEFAULT '',
        payment_type TEXT NOT NULL,
        total_amount REAL NOT NULL,
        paid_amount REAL NOT NULL,
        debt_amount REAL NOT NULL,
        items_json TEXT DEFAULT '[]',
        sold_at TEXT NOT NULL,
        synced INTEGER DEFAULT 0
      )
    ''');

    await db.execute('''
      CREATE TABLE debts (
        id INTEGER,
        client_uuid TEXT PRIMARY KEY,
        customer_name TEXT NOT NULL,
        customer_phone TEXT NOT NULL,
        items_summary TEXT DEFAULT '',
        total_amount REAL NOT NULL,
        initial_payment REAL DEFAULT 0,
        remaining_amount REAL NOT NULL,
        issued_date TEXT NOT NULL,
        due_date TEXT NOT NULL,
        status TEXT NOT NULL,
        synced INTEGER DEFAULT 0
      )
    ''');

    await db.execute('''
      CREATE TABLE expenses (
        id INTEGER,
        client_uuid TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        amount REAL NOT NULL,
        payment_method TEXT DEFAULT 'CASH',
        note TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        synced INTEGER DEFAULT 0
      )
    ''');

    await db.execute('''
      CREATE TABLE attendance (
        client_uuid TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        check_in TEXT,
        check_out TEXT,
        status TEXT DEFAULT 'PRESENT',
        synced INTEGER DEFAULT 0
      )
    ''');

    await db.execute('''
      CREATE TABLE sync_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_uuid TEXT UNIQUE NOT NULL,
        op_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT DEFAULT 'PENDING',
        error_text TEXT DEFAULT '',
        created_at TEXT NOT NULL
      )
    ''');
  }

  Future<void> enqueueOperation({
    required String clientUuid,
    required String opType,
    required Map<String, dynamic> payload,
  }) async {
    final db = await database;
    await db.insert(
      'sync_queue',
      {
        'client_uuid': clientUuid,
        'op_type': opType,
        'payload_json': jsonEncode(payload),
        'status': 'PENDING',
        'created_at': DateTime.now().toIso8601String(),
      },
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<List<Map<String, dynamic>>> getPendingSyncOps() async {
    final db = await database;
    return db.query('sync_queue', where: "status != 'APPLIED'", orderBy: 'id ASC');
  }

  Future<int> getPendingSyncCount() async {
    final db = await database;
    final res = await db.rawQuery("SELECT COUNT(*) as c FROM sync_queue WHERE status != 'APPLIED'");
    return Sqflite.firstIntValue(res) ?? 0;
  }

  Future<void> markSyncOpApplied(String clientUuid) async {
    final db = await database;
    await db.update('sync_queue', {'status': 'APPLIED', 'error_text': ''}, where: 'client_uuid = ?', whereArgs: [clientUuid]);
  }

  Future<void> markSyncOpFailed(String clientUuid, String err) async {
    final db = await database;
    await db.update('sync_queue', {'status': 'FAILED', 'error_text': err}, where: 'client_uuid = ?', whereArgs: [clientUuid]);
  }

  Future<void> clearAllLocalData() async {
    final db = await database;
    for (final t in ['units', 'products', 'customers', 'sales', 'debts', 'expenses', 'attendance', 'sync_queue']) {
      await db.delete(t);
    }
  }
}
