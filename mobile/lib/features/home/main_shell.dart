import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../data/remote/sync_service.dart';
import '../dashboard/dashboard_screen.dart';
import '../inventory/products_screen.dart';
import '../more/more_screen.dart';
import '../nasiya/nasiya_screen.dart';
import '../pos/pos_screen.dart';

class MainShell extends StatefulWidget {
  const MainShell({super.key});

  @override
  State<MainShell> createState() => _MainShellState();
}

class _MainShellState extends State<MainShell> {
  int _tab = 0;

  @override
  Widget build(BuildContext context) {
    final sync = context.watch<SyncService>();
    final shopName = sync.currentUser?['shop_name'] ?? 'MebelPOS';

    final pages = [
      DashboardScreen(onNavigateTab: (i) => setState(() => _tab = i)),
      const PosScreen(),
      const ProductsScreen(),
      const NasiyaScreen(),
      const MoreScreen(),
    ];

    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(shopName, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.bold)),
            Row(
              children: [
                Icon(
                  sync.isOnline ? Icons.cloud_done_outlined : Icons.cloud_off_rounded,
                  size: 13,
                  color: sync.isOnline ? Colors.green : Colors.orange,
                ),
                const SizedBox(width: 4),
                Text(
                  sync.isOnline
                      ? (sync.pendingCount > 0 ? 'Sinxron kutilmoqda: ${sync.pendingCount}' : 'Online · Sinxronlangan')
                      : 'Offline rejim (saqlanmoqda: ${sync.pendingCount})',
                  style: TextStyle(
                    fontSize: 11,
                    color: sync.isOnline ? Colors.black54 : Colors.orange.shade800,
                  ),
                ),
              ],
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Sinxronlash',
            onPressed: sync.isSyncing ? null : () => sync.syncNow(),
            icon: sync.isSyncing
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : Badge(
                    isLabelVisible: sync.pendingCount > 0,
                    label: Text('${sync.pendingCount}'),
                    child: const Icon(Icons.sync_rounded),
                  ),
          ),
        ],
      ),
      body: pages[_tab],
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (i) => setState(() => _tab = i),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home), label: 'Asosiy'),
          NavigationDestination(icon: Icon(Icons.point_of_sale_outlined), selectedIcon: Icon(Icons.point_of_sale), label: 'Savdo'),
          NavigationDestination(icon: Icon(Icons.inventory_2_outlined), selectedIcon: Icon(Icons.inventory_2), label: 'Ombor'),
          NavigationDestination(icon: Icon(Icons.account_balance_wallet_outlined), selectedIcon: Icon(Icons.account_balance_wallet), label: 'Nasiya'),
          NavigationDestination(icon: Icon(Icons.grid_view_outlined), selectedIcon: Icon(Icons.grid_view), label: 'Ko\'proq'),
        ],
      ),
    );
  }
}
