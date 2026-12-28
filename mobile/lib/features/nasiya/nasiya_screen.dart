import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:uuid/uuid.dart';
import '../../core/config.dart';
import '../../data/local/database_helper.dart';
import '../../data/remote/sync_service.dart';

class NasiyaScreen extends StatefulWidget {
  const NasiyaScreen({super.key});

  @override
  State<NasiyaScreen> createState() => _NasiyaScreenState();
}

class _NasiyaScreenState extends State<NasiyaScreen> {
  List<Map<String, dynamic>> _debts = [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final db = await DatabaseHelper.instance.database;
    final rows = await db.query('debts', orderBy: "CASE WHEN status='PAID' THEN 1 ELSE 0 END, due_date ASC");
    if (mounted) setState(() => _debts = rows);
  }

  Future<void> _payDebtDialog(Map<String, dynamic> debt) async {
    final rem = (debt['remaining_amount'] as num).toDouble();
    final ctrl = TextEditingController(text: rem.round().toString());
    await showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('${debt['customer_name']} — To\'lov qabul qilish'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Qolgan qarz: ${formatUZS(rem)}', style: const TextStyle(fontWeight: FontWeight.bold)),
            const SizedBox(height: 12),
            TextField(
              controller: ctrl,
              keyboardType: TextInputType.number,
              decoration: const InputDecoration(labelText: 'To\'lov summasi (so\'m)'),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Bekor')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(minimumSize: const Size(120, 42)),
            onPressed: () async {
              final amount = double.tryParse(ctrl.text) ?? 0;
              if (amount <= 0) return;
              final newRem = (rem - amount).clamp(0.0, rem);
              final newStatus = newRem == 0 ? 'PAID' : 'PARTIAL';
              final db = await DatabaseHelper.instance.database;

              await db.update(
                'debts',
                {'remaining_amount': newRem, 'status': newStatus},
                where: 'client_uuid = ?',
                whereArgs: [debt['client_uuid']],
              );
              await DatabaseHelper.instance.enqueueOperation(
                clientUuid: const Uuid().v4(),
                opType: 'debt_payment_create',
                payload: {
                  'debt_id': debt['id'],
                  'debt_uuid': debt['client_uuid'],
                  'amount': amount,
                  'payment_method': 'CASH',
                },
              );
              if (ctx.mounted) Navigator.pop(ctx);
              await _load();
              if (mounted) {
                await context.read<SyncService>().refreshPendingCount();
                context.read<SyncService>().syncNow();
              }
            },
            child: const Text('Qabul qilish'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (_debts.isEmpty) {
      return const Center(child: Text('Hozircha nasiyalar yo\'q'));
    }
    return ListView.builder(
      padding: const EdgeInsets.all(12),
      itemCount: _debts.length,
      itemBuilder: (_, i) {
        final d = _debts[i];
        final isPaid = d['status'] == 'PAID';
        final isOverdue = d['status'] == 'OVERDUE';
        return Card(
          margin: const EdgeInsets.only(bottom: 10),
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: Text(d['customer_name'], style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
                    ),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                      decoration: BoxDecoration(
                        color: isPaid
                            ? Colors.green.shade50
                            : (isOverdue ? Colors.red.shade50 : Colors.amber.shade50),
                        borderRadius: BorderRadius.circular(20),
                      ),
                      child: Text(
                        isPaid ? 'Yopilgan' : (isOverdue ? 'Muddati o\'tgan' : 'Muddat: ${d['due_date']}'),
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          color: isPaid ? Colors.green.shade800 : (isOverdue ? Colors.red.shade800 : Colors.amber.shade900),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 4),
                Text('${d['customer_phone']}  ·  ${d['items_summary'] ?? ''}', style: const TextStyle(fontSize: 12, color: Colors.black54)),
                const SizedBox(height: 10),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('Qolgan qarz', style: TextStyle(fontSize: 11, color: Colors.black54)),
                        Text(
                          formatUZS(d['remaining_amount'] as num),
                          style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: isPaid ? Colors.green : Colors.red.shade700),
                        ),
                      ],
                    ),
                    if (!isPaid)
                      ElevatedButton(
                        style: ElevatedButton.styleFrom(minimumSize: const Size(120, 40)),
                        onPressed: () => _payDebtDialog(d),
                        child: const Text('To\'lov'),
                      ),
                  ],
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}
