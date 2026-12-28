import 'package:intl/intl.dart';

class AppConfig {
  /// Productionda o'z domeningizni qo'ying: https://api.mebelpos.uz/api/v1
  static const String defaultApiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'https://api.mebelpos.uz/api/v1',
  );
  static const int currentVersionCode = 1;
  static const String currentVersionName = '1.0.0';
}

String formatUZS(num value) {
  final fmt = NumberFormat('#,##0', 'ru_RU');
  return "${fmt.format(value.round())} so'm";
}
