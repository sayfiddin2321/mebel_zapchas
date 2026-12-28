import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:uuid/uuid.dart';
import '../../core/config.dart';
import '../../data/local/database_helper.dart';
import '../../data/remote/sync_service.dart';

class ProductsScreen extends StatefulWidget {
  const ProductsScreen({super.key});

  @override
  State<ProductsScreen> createState() => _ProductsScreenState();
}

class _ProductsScreenState extends State<ProductsScreen> {
  List<Map<String, dynamic>> _products = [];
  String _query = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final db = await DatabaseHelper.instance.database;
    final rows = _query.trim().isEmpty
        ? await db.query('products', orderBy: 'name ASC')
        : await db.query(
            'products',
            where: 'name LIKE ? OR warehouse_location LIKE ? OR barcode LIKE ?',
            whereArgs: ['%$_query%', '%$_query%', '%$_query%'],
            orderBy: 'name ASC',
          );
    if (mounted) setState(() => _products = rows);
  }

  Future<void> _showAddProductDialog() async {
    final nameCtrl = TextEditingController();
    final locCtrl = TextEditingController();
    final costCtrl = TextEditingController();
    final sellCtrl = TextEditingController();
    final qtyCtrl = TextEditingController(text: '0');

    await showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Yangi mahsulot'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(controller: nameCtrl, decoration: const InputDecoration(labelText: 'Mahsulot nomi')),
              const SizedBox(height: 10),
              TextField(controller: locCtrl, decoration: const InputDecoration(labelText: 'Ombordagi joyi (masalan A-01)')),
              const SizedBox(height: 10),
              TextField(controller: costCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Kelish narxi')),
              const SizedBox(height: 10),
              TextField(controller: sellCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Sotish narxi')),
              const SizedBox(height: 10),
              TextField(controller: qtyCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Boshlang\'ich qoldiq')),
            ],
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Bekor')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(minimumSize: const Size(110, 42)),
            onPressed: () async {
              if (nameCtrl.text.trim().isEmpty) return;
              final clientUuid = const Uuid().v4();
              final db = await DatabaseHelper.instance.database;
              final cost = double.tryParse(costCtrl.text) ?? 0;
              final sell = double.tryParse(sellCtrl.text) ?? 0;
              final qty = double.tryParse(qtyCtrl.text) ?? 0;

              await db.insert('products', {
                'client_uuid': clientUuid,
                'name': nameCtrl.text.trim(),
                'base_unit_name': 'dona',
                'cost_price': cost,
                'sell_price': sell,
                'stock_qty': qty,
                'min_stock': 5,
                'warehouse_location': locCtrl.text.trim(),
                'updated_at': DateTime.now().toIso8601String(),
              });
              await DatabaseHelper.instance.enqueueOperation(
                clientUuid: clientUuid,
                opType: 'product_upsert',
                payload: {
                  'name': nameCtrl.text.trim(),
                  'warehouse_location': locCtrl.text.trim(),
                  'cost_price': cost,
                  'sell_price': sell,
                  'initial_stock_qty': qty,
                },
              );
              if (ctx.mounted) Navigator.pop(ctx);
              await _load();
              if (mounted) {
                await context.read<SyncService>().refreshPendingCount();
                context.read<SyncService>().syncNow();
              }
            },
            child: const Text('Saqlash'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.all(12),
            child: TextField(
              onChanged: (v) {
                _query = v;
                _load();
              },
              decoration: const InputDecoration(
                hintText: 'Qidirish (nomi, A-01, shtrix-kod)...',
                prefixIcon: Icon(Icons.search),
              ),
            ),
          ),
          Expanded(
            child: ListView.builder(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              itemCount: _products.length,
              itemBuilder: (_, i) {
                final p = _products[i];
                final low = (p['stock_qty'] as num) <= (p['min_stock'] as num);
                final loc = (p['warehouse_location'] ?? '').toString();
                return Card(
                  margin: const EdgeInsets.only(bottom: 8),
                  child: ListTile(
                    title: Text(p['name'], style: const TextStyle(fontWeight: FontWeight.w600)),
                    subtitle: Row(
                      children: [
                        if (loc.isNotEmpty)
                          Container(
                            margin: const EdgeInsets.only(right: 8, top: 4),
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                            decoration: BoxDecoration(
                              color: Colors.blue.shade50,
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: Text('Joyi: $loc', style: TextStyle(fontSize: 11, color: Colors.blue.shade800, fontWeight: FontWeight.w600)),
                          ),
                        Padding(
                          padding: const EdgeInsets.only(top: 4),
                          child: Text(
                            'Qoldiq: ${p['stock_qty']} ${p['base_unit_name']}',
                            style: TextStyle(color: low ? Colors.red : Colors.black54, fontWeight: low ? FontWeight.bold : FontWeight.normal),
                          ),
                        ),
                      ],
                    ),
                    trailing: Text(
                      formatUZS(p['sell_price'] as num),
                      style: const TextStyle(fontWeight: FontWeight.bold),
                    ),
                  ),
                );
              },
            ),
          ),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _showAddProductDialog,
        icon: const Icon(Icons.add),
        label: const Text('Mahsulot'),
      ),
    );
  }
}
