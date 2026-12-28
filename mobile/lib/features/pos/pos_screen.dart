import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:uuid/uuid.dart';
import '../../core/config.dart';
import '../../data/local/database_helper.dart';
import '../../data/remote/sync_service.dart';

class PosScreen extends StatefulWidget {
  const PosScreen({super.key});

  @override
  State<PosScreen> createState() => _PosScreenState();
}

class _PosScreenState extends State<PosScreen> {
  final _searchCtrl = TextEditingController();
  List<Map<String, dynamic>> _products = [];
  final List<Map<String, dynamic>> _cart = [];

  @override
  void initState() {
    super.initState();
    _loadProducts();
  }

  Future<void> _loadProducts([String query = '']) async {
    final db = await DatabaseHelper.instance.database;
    final rows = query.trim().isEmpty
        ? await db.query('products', orderBy: 'name ASC')
        : await db.query(
            'products',
            where: 'name LIKE ? OR barcode LIKE ? OR warehouse_location LIKE ?',
            whereArgs: ['%$query%', '%$query%', '%$query%'],
            orderBy: 'name ASC',
          );
    if (mounted) setState(() => _products = rows);
  }

  double get _cartTotal => _cart.fold(0.0, (sum, item) => sum + ((item['qty'] as double) * (item['price'] as double)));

  void _addToCart(Map<String, dynamic> prod) {
    final existingIdx = _cart.indexWhere((c) => c['product_uuid'] == prod['client_uuid']);
    setState(() {
      if (existingIdx >= 0) {
        _cart[existingIdx]['qty'] = (_cart[existingIdx]['qty'] as double) + 1;
      } else {
        _cart.add({
          'product_id': prod['id'],
          'product_uuid': prod['client_uuid'],
          'name': prod['name'],
          'unit_id': prod['base_unit_id'],
          'unit_name': prod['base_unit_name'] ?? 'dona',
          'qty': 1.0,
          'price': (prod['sell_price'] as num).toDouble(),
        });
      }
    });
  }

  Future<void> _openCheckoutDialog() async {
    String paymentType = 'CASH';
    final nameCtrl = TextEditingController();
    final phoneCtrl = TextEditingController(text: '+998');
    final paidCtrl = TextEditingController(text: '0');
    DateTime dueDate = DateTime.now().add(const Duration(days: 7));

    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheet) => Padding(
          padding: EdgeInsets.fromLTRB(20, 20, 20, MediaQuery.of(ctx).viewInsets.bottom + 20),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('Jami: ${formatUZS(_cartTotal)}', style: const TextStyle(fontSize: 22, fontWeight: FontWeight.bold)),
                const SizedBox(height: 14),
                SegmentedButton<String>(
                  segments: const [
                    ButtonSegment(value: 'CASH', label: Text('Naqd')),
                    ButtonSegment(value: 'CARD', label: Text('Karta')),
                    ButtonSegment(value: 'NASIYA', label: Text('Nasiya')),
                  ],
                  selected: {paymentType},
                  onSelectionChanged: (v) => setSheet(() => paymentType = v.first),
                ),
                if (paymentType == 'NASIYA') ...[
                  const SizedBox(height: 14),
                  TextField(controller: nameCtrl, decoration: const InputDecoration(labelText: 'Mijoz ism-familiyasi')),
                  const SizedBox(height: 10),
                  TextField(
                    controller: phoneCtrl,
                    keyboardType: TextInputType.phone,
                    decoration: const InputDecoration(labelText: 'Telefon raqami (+998...)'),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: paidCtrl,
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(labelText: 'Boshlang\'ich to\'lov (ixtiyoriy)'),
                  ),
                  const SizedBox(height: 10),
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: const Text('Qaytarish sanasi'),
                    subtitle: Text(dueDate.toIso8601String().substring(0, 10)),
                    trailing: const Icon(Icons.calendar_month),
                    onTap: () async {
                      final picked = await showDatePicker(
                        context: ctx,
                        initialDate: dueDate,
                        firstDate: DateTime.now(),
                        lastDate: DateTime.now().add(const Duration(days: 365)),
                      );
                      if (picked != null) setSheet(() => dueDate = picked);
                    },
                  ),
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(color: Colors.amber.shade50, borderRadius: BorderRadius.circular(10)),
                    child: const Text(
                      'SMS: Nasiya yaratilganda darhol + qaytarishdan 3, 2, 1 kun oldin va qaytarish kuni (jami 5 ta SMS) avtomatik yuboriladi.',
                      style: TextStyle(fontSize: 12),
                    ),
                  ),
                ],
                const SizedBox(height: 16),
                ElevatedButton(
                  onPressed: () async {
                    if (paymentType == 'NASIYA' && (nameCtrl.text.trim().isEmpty || phoneCtrl.text.trim().length < 9)) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(content: Text('Nasiya uchun mijoz ismi va telefon raqamini kiriting!')),
                      );
                      return;
                    }
                    Navigator.pop(ctx);
                    await _completeSaleOfflineFirst(
                      paymentType: paymentType,
                      customerName: nameCtrl.text.trim(),
                      customerPhone: phoneCtrl.text.trim(),
                      initialPayment: double.tryParse(paidCtrl.text) ?? 0,
                      dueDate: dueDate.toIso8601String().substring(0, 10),
                    );
                  },
                  child: const Text('Savdoni yakunlash'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _completeSaleOfflineFirst({
    required String paymentType,
    required String customerName,
    required String customerPhone,
    required double initialPayment,
    required String dueDate,
  }) async {
    final uuid = const Uuid();
    final saleUuid = uuid.v4();
    final debtUuid = uuid.v4();
    final total = _cartTotal;
    final paid = paymentType == 'NASIYA' ? initialPayment : total;
    final debt = paymentType == 'NASIYA' ? (total - paid).clamp(0.0, total) : 0.0;
    final nowIso = DateTime.now().toIso8601String();
    final db = await DatabaseHelper.instance.database;

    // 1) Write immediately to local SQLite (works 100% OFFLINE!)
    await db.transaction((txn) async {
      await txn.insert('sales', {
        'client_uuid': saleUuid,
        'customer_name': customerName.isEmpty ? 'Naqd mijoz' : customerName,
        'customer_phone': customerPhone,
        'payment_type': paymentType,
        'total_amount': total,
        'paid_amount': paid,
        'debt_amount': debt,
        'items_json': jsonEncode(_cart),
        'sold_at': nowIso,
        'synced': 0,
      });

      for (final item in _cart) {
        await txn.rawUpdate(
          'UPDATE products SET stock_qty = stock_qty - ? WHERE client_uuid = ?',
          [item['qty'], item['product_uuid']],
        );
      }

      if (debt > 0) {
        await txn.insert('debts', {
          'client_uuid': debtUuid,
          'customer_name': customerName,
          'customer_phone': customerPhone,
          'items_summary': _cart.map((e) => '${e['name']} (${e['qty']} ${e['unit_name']})').join(', '),
          'total_amount': total,
          'initial_payment': paid,
          'remaining_amount': debt,
          'issued_date': nowIso.substring(0, 10),
          'due_date': dueDate,
          'status': paid > 0 ? 'PARTIAL' : 'OPEN',
          'synced': 0,
        });
      }
    });

    // 2) Enqueue idempotent sync operation for server
    await DatabaseHelper.instance.enqueueOperation(
      clientUuid: saleUuid,
      opType: 'sale_create',
      payload: {
        'payment_type': paymentType,
        'paid_amount': paid,
        'customer_name': customerName,
        'customer_phone': customerPhone,
        'due_date': dueDate,
        'debt_client_uuid': debt > 0 ? debtUuid : null,
        'sold_at': nowIso,
        'items': _cart
            .map((e) => {
                  'product_id': e['product_id'],
                  'product_uuid': e['product_uuid'],
                  'unit_id': e['unit_id'],
                  'quantity': e['qty'],
                  'unit_price': e['price'],
                })
            .toList(),
      },
    );

    setState(() => _cart.clear());
    await _loadProducts(_searchCtrl.text);
    if (!mounted) return;
    final sync = context.read<SyncService>();
    await sync.refreshPendingCount();
    sync.syncNow(); // background sync if online (schedules & fires SMS immediately!)

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(sync.isOnline
            ? 'Savdo saqlandi va server bilan sinxronlanmoqda!'
            : 'Offline saqlandi! Internet qaytgach avtomatik yuboriladi va SMS ketadi.'),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.all(12),
          child: TextField(
            controller: _searchCtrl,
            onChanged: _loadProducts,
            decoration: const InputDecoration(
              hintText: 'Mahsulot nomi, shtrix-kod yoki joyi (A-01)...',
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
              return Card(
                margin: const EdgeInsets.only(bottom: 8),
                child: ListTile(
                  title: Text(p['name'], style: const TextStyle(fontWeight: FontWeight.w600)),
                  subtitle: Text(
                    'Qoldiq: ${p['stock_qty']} ${p['base_unit_name']}  ·  Joyi: ${p['warehouse_location']?.toString().isNotEmpty == true ? p['warehouse_location'] : '-'}',
                  ),
                  trailing: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Text(formatUZS((p['sell_price'] as num)), style: const TextStyle(fontWeight: FontWeight.bold, color: Color(0xFF1D4ED8))),
                      const Text('+ Savatga', style: TextStyle(fontSize: 11, color: Colors.green)),
                    ],
                  ),
                  onTap: () => _addToCart(p),
                ),
              );
            },
          ),
        ),
        if (_cart.isNotEmpty)
          Container(
            padding: const EdgeInsets.all(14),
            decoration: const BoxDecoration(
              color: Colors.white,
              border: Border(top: BorderSide(color: Color(0xFFE2E8F0))),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('${_cart.length} xil tovar', style: const TextStyle(fontSize: 12, color: Colors.black54)),
                      Text(formatUZS(_cartTotal), style: const TextStyle(fontSize: 19, fontWeight: FontWeight.bold)),
                    ],
                  ),
                ),
                ElevatedButton(
                  style: ElevatedButton.styleFrom(minimumSize: const Size(150, 48)),
                  onPressed: _openCheckoutDialog,
                  child: const Text('Rasmiylashtirish'),
                ),
              ],
            ),
          ),
      ],
    );
  }
}
