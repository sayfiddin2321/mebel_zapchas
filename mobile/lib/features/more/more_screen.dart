import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:uuid/uuid.dart';
import '../../core/config.dart';
import '../../data/local/database_helper.dart';
import '../../data/remote/sync_service.dart';
import '../hr/hr_screen.dart';

class MoreScreen extends StatelessWidget {
  const MoreScreen({super.key});

  Future<void> _addExpenseDialog(BuildContext context) async {
    final amountCtrl = TextEditingController();
    final noteCtrl = TextEditingController();
    String category = 'OTHER';

    await showDialog(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setD) => AlertDialog(
          title: const Text('Yangi chiqim (xarajat)'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              DropdownButtonFormField<String>(
                value: category,
                items: const [
                  DropdownMenuItem(value: 'RENT', child: Text('Ijara')),
                  DropdownMenuItem(value: 'TRANSPORT', child: Text('Transport')),
                  DropdownMenuItem(value: 'UTILITIES', child: Text('Kommunal')),
                  DropdownMenuItem(value: 'FOOD', child: Text('Tushlik')),
                  DropdownMenuItem(value: 'OTHER', child: Text('Boshqa')),
                ],
                onChanged: (v) => setD(() => category = v ?? 'OTHER'),
              ),
              const SizedBox(height: 10),
              TextField(controller: amountCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Summa (so\'m)')),
              const SizedBox(height: 10),
              TextField(controller: noteCtrl, decoration: const InputDecoration(labelText: 'Izoh')),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Bekor')),
            ElevatedButton(
              style: ElevatedButton.styleFrom(minimumSize: const Size(100, 42)),
              onPressed: () async {
                final amount = double.tryParse(amountCtrl.text) ?? 0;
                if (amount <= 0) return;
                final opUuid = const Uuid().v4();
                final db = await DatabaseHelper.instance.database;
                await db.insert('expenses', {
                  'client_uuid': opUuid,
                  'category': category,
                  'amount': amount,
                  'payment_method': 'CASH',
                  'note': noteCtrl.text.trim(),
                  'created_at': DateTime.now().toIso8601String(),
                  'synced': 0,
                });
                await DatabaseHelper.instance.enqueueOperation(
                  clientUuid: opUuid,
                  opType: 'expense_create',
                  payload: {'category': category, 'amount': amount, 'payment_method': 'CASH', 'note': noteCtrl.text.trim()},
                );
                if (ctx.mounted) Navigator.pop(ctx);
                if (context.mounted) {
                  await context.read<SyncService>().refreshPendingCount();
                  context.read<SyncService>().syncNow();
                  ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Xarajat saqlandi!')));
                }
              },
              child: const Text('Saqlash'),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final sync = context.watch<SyncService>();
    final user = sync.currentUser;

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: ListTile(
            leading: const CircleAvatar(child: Icon(Icons.person)),
            title: Text(user?['full_name'] ?? 'Foydalanuvchi', style: const TextStyle(fontWeight: FontWeight.bold)),
            subtitle: Text('${user?['phone'] ?? ''} · ${user?['role'] == 'SHOP_OWNER' ? 'Do\'kon egasi' : 'Xodim'}'),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: Column(
            children: [
              ListTile(
                leading: const Icon(Icons.money_off, color: Colors.red),
                title: const Text('Chiqim / Xarajat kiritish'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => _addExpenseDialog(context),
              ),
              const Divider(height: 1),
              ListTile(
                leading: const Icon(Icons.access_time, color: Colors.indigo),
                title: const Text('Xodimlar — Keldi-Ketdi'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const HrScreen())),
              ),
              const Divider(height: 1),
              ListTile(
                leading: const Icon(Icons.sync, color: Colors.blue),
                title: const Text('To\'liq sinxronlash (Serverdan yuklash)'),
                subtitle: Text('Navbatda: ${sync.pendingCount} ta · Versiya: v${AppConfig.currentVersionName}'),
                onTap: () => sync.syncNow(fullPull: true),
              ),
              const Divider(height: 1),
              ListTile(
                leading: const Icon(Icons.system_update, color: Colors.teal),
                title: const Text('Ilova yangilanishini tekshirish (APK)'),
                onTap: () async {
                  await sync.checkAppUpdate();
                  if (!context.mounted) return;
                  ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(
                      content: Text(sync.latestAppRelease != null
                          ? 'Yangi versiya topildi: v${sync.latestAppRelease!['version_name']}'
                          : 'Siz eng oxirgi versiyadan foydalanmoqdasiz.'),
                    ),
                  );
                },
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        OutlinedButton.icon(
          style: OutlinedButton.styleFrom(
            foregroundColor: Colors.red,
            minimumSize: const Size.fromHeight(48),
          ),
          onPressed: () => sync.logout(),
          icon: const Icon(Icons.logout),
          label: const Text('Tizimdan chiqish'),
        ),
      ],
    );
  }
}
