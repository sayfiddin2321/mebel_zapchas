import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'core/theme.dart';
import 'data/remote/sync_service.dart';
import 'features/auth/login_screen.dart';
import 'features/home/main_shell.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final syncService = SyncService();
  await syncService.init();

  runApp(
    ChangeNotifierProvider.value(
      value: syncService,
      child: const MebelPOSApp(),
    ),
  );
}

class MebelPOSApp extends StatelessWidget {
  const MebelPOSApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'MebelPOS',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light,
      home: Consumer<SyncService>(
        builder: (_, sync, __) {
          if (sync.currentUser == null) {
            return const LoginScreen();
          }
          return const MainShell();
        },
      ),
    );
  }
}
