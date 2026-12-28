import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../core/config.dart';
import '../../data/local/database_helper.dart';
import '../../data/remote/sync_service.dart';
import '../hr/hr_screen.dart';

class DashboardScreen extends StatefulWidget {
  final ValueChanged<int> onNavigateTab;
  const DashboardScreen({super.key, required this.onNavigateTab});

  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  double _todaySales = 0;
  double _todayCash = 0;
  double _activeDebt = 0;
  int _lowStockCount = 0;

  @override
  void initState() {
    super.initState();
    _loadLocalStats();
  }

  Future<void> _loadLocalStats() async {
    final db = await DatabaseHelper.instance.database;
    final todayPrefix = DateTime.now().toIso8601String().substring(0, 10);

    final salesRes = await db.rawQuery(
      "SELECT COALESCE(SUM(total_amount),0) as total, COALESCE(SUM(paid_amount),0) as paid FROM sales WHERE sold_at LIKE ?",
      ['$todayPrefix%'],
    );
    final debtRes = await db.rawQuery(
      "SELECT COALESCE(SUM(remaining_amount),0) as rem FROM debts WHERE status IN ('OPEN','PARTIAL','OVERDUE')",
    );
    final lowRes = await db.rawQuery(
      "SELECT COUNT(*) as c FROM products WHERE stock_qty <= min_stock",
    );

    if (!mounted) return;
    setState(() {
      _todaySales = (salesRes.first['total'] as num?)?.toDouble() ?? 0;
      _todayCash = (salesRes.first['paid'] as num?)?.toDouble() ?? 0;
      _activeDebt = (debtRes.first['rem'] as num?)?.toDouble() ?? 0;
      _lowStockCount = (lowRes.first['c'] as num?)?.toInt() ?? 0;
    });
  }

  @override
  Widget build(BuildContext context) {
    final sync = context.watch<SyncService>();
    final release = sync.latestAppRelease;

    return RefreshIndicator(
      onRefresh: () async {
        await sync.syncNow();
        await _loadLocalStats();
      },
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (release != null)
            Card(
              color: Colors.blue.shade50,
              margin: const EdgeInsets.only(bottom: 14),
              child: ListTile(
                leading: const Icon(Icons.system_update, color: Colors.blue),
                title: Text("Yangi versiya mavjud: v${release['version_name']}"),
                subtitle: Text(release['changelog'] ?? 'APK yangilanishini yuklab oling'),
                trailing: TextButton(
                  onPressed: () {
                    final url = release['resolved_download_url']?.toString() ?? '';
                    if (url.isNotEmpty) launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
                  },
                  child: const Text('Yangilash'),
                ),
              ),
            ),

          GridView.count(
            crossAxisCount: 2,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 12,
            crossAxisSpacing: 12,
            childAspectRatio: 1.45,
            children: [
              _kpiCard('Bugungi savdo', formatUZS(_todaySales), Icons.trending_up, Colors.blue),
              _kpiCard('Bugungi naqd', formatUZS(_todayCash), Icons.payments_outlined, Colors.green),
              _kpiCard('Jami nasiya', formatUZS(_activeDebt), Icons.account_balance_wallet, Colors.orange),
              _kpiCard('Kam qolgan tovar', '$_lowStockCount xil', Icons.warning_amber_rounded, Colors.red),
            ],
          ),

          const SizedBox(height: 20),
          const Text('Tezkor amallar', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
          const SizedBox(height: 10),
          GridView.count(
            crossAxisCount: 2,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 10,
            crossAxisSpacing: 10,
            childAspectRatio: 2.3,
            children: [
              _quickBtn(Icons.add_shopping_cart, 'Yangi savdo', Colors.blue, () => widget.onNavigateTab(1)),
              _quickBtn(Icons.inventory_2, 'Ombor / Kirim', Colors.teal, () => widget.onNavigateTab(2)),
              _quickBtn(Icons.receipt_long, 'Nasiyalar', Colors.orange, () => widget.onNavigateTab(3)),
              _quickBtn(Icons.access_time, 'Keldi-Ketdi', Colors.indigo, () {
                Navigator.push(context, MaterialPageRoute(builder: (_) => const HrScreen()));
              }),
            ],
          ),
        ],
      ),
    );
  }

  Widget _kpiCard(String title, String value, IconData icon, Color color) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(title, style: const TextStyle(fontSize: 12, color: Colors.black54)),
                Icon(icon, size: 18, color: color),
              ],
            ),
            Text(
              value,
              style: const TextStyle(fontSize: 17, fontWeight: FontWeight.bold),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ],
        ),
      ),
    );
  }

  Widget _quickBtn(IconData icon, String label, Color color, VoidCallback onTap) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(14),
      child: Ink(
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.1),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: color.withValues(alpha: 0.25)),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, color: color, size: 22),
            const SizedBox(width: 8),
            Text(label, style: TextStyle(fontWeight: FontWeight.w600, color: color)),
          ],
        ),
      ),
    );
  }
}
