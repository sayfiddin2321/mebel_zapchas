import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:uuid/uuid.dart';
import '../../data/local/database_helper.dart';
import '../../data/remote/sync_service.dart';

class HrScreen extends StatefulWidget {
  const HrScreen({super.key});

  @override
  State<HrScreen> createState() => _HrScreenState();
}

class _HrScreenState extends State<HrScreen> {
  List<Map<String, dynamic>> _logs = [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final db = await DatabaseHelper.instance.database;
    final rows = await db.query('attendance', orderBy: 'date DESC');
    if (mounted) setState(() => _logs = rows);
  }

  Future<void> _markAttendance(bool isCheckIn) async {
    final now = DateTime.now();
    final today = now.toIso8601String().substring(0, 10);
    final db = await DatabaseHelper.instance.database;
    final existing = await db.query('attendance', where: 'date = ?', whereArgs: [today]);
    final opUuid = const Uuid().v4();

    if (existing.isEmpty) {
      await db.insert('attendance', {
        'client_uuid': opUuid,
        'date': today,
        'check_in': isCheckIn ? now.toIso8601String() : null,
        'check_out': isCheckIn ? null : now.toIso8601String(),
        'status': 'PRESENT',
        'synced': 0,
      });
    } else {
      await db.update(
        'attendance',
        isCheckIn ? {'check_in': now.toIso8601String()} : {'check_out': now.toIso8601String()},
        where: 'date = ?',
        whereArgs: [today],
      );
    }

    final updated = (await db.query('attendance', where: 'date = ?', whereArgs: [today])).first;
    await DatabaseHelper.instance.enqueueOperation(
      clientUuid: opUuid,
      opType: 'attendance_upsert',
      payload: {
        'date': today,
        'check_in': updated['check_in'],
        'check_out': updated['check_out'],
        'status': 'PRESENT',
      },
    );

    await _load();
    if (!mounted) return;
    await context.read<SyncService>().refreshPendingCount();
    context.read<SyncService>().syncNow();
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(isCheckIn ? 'Ishga kelish belgilandi!' : 'Ishdan ketish belgilandi!')),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Xodimlar — Keldi-Ketdi')),
      body: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          children: [
            Row(
              children: [
                Expanded(
                  child: ElevatedButton.icon(
                    style: ElevatedButton.styleFrom(backgroundColor: Colors.green),
                    onPressed: () => _markAttendance(true),
                    icon: const Icon(Icons.login),
                    label: const Text('Ishga keldim'),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: ElevatedButton.icon(
                    style: ElevatedButton.styleFrom(backgroundColor: Colors.orange),
                    onPressed: () => _markAttendance(false),
                    icon: const Icon(Icons.logout),
                    label: const Text('Ishdan ketdim'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 20),
            Expanded(
              child: ListView.builder(
                itemCount: _logs.length,
                itemBuilder: (_, i) {
                  final row = _logs[i];
                  return Card(
                    child: ListTile(
                      leading: const Icon(Icons.calendar_today),
                      title: Text(row['date'] ?? ''),
                      subtitle: Text(
                        'Keldi: ${(row['check_in'] ?? '-').toString().split('T').last.substring(0, (row['check_in'] != null ? 5 : 1))}   |   Ketdi: ${row['check_out'] != null ? row['check_out'].toString().split('T').last.substring(0, 5) : '-'}',
                      ),
                    ),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}
