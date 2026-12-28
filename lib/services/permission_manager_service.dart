import 'package:flutter/material.dart';
import 'package:flutter_overlay_window/flutter_overlay_window.dart';
import 'package:permission_handler/permission_handler.dart';

import 'inbox_service.dart';
import 'screen_automation_service.dart';

enum AppPermissionType {
  microphone,
  sms,
  contacts,
  notifications,
  accessibility,
  overlay,
  notificationListener,
  batteryOptimization,
}

class AppPermissionInfo {
  final AppPermissionType type;
  final String title;
  final String description;
  final IconData icon;
  final bool isGranted;
  final bool isSystemSettingsOnly;

  const AppPermissionInfo({
    required this.type,
    required this.title,
    required this.description,
    required this.icon,
    required this.isGranted,
    this.isSystemSettingsOnly = false,
  });
}

/// Centralized permissions manager that audits and requests all Android permissions
/// for hands-free voice, SMS inbox, email triage, and device automation.
class PermissionManagerService extends ChangeNotifier {
  PermissionManagerService._();
  static final PermissionManagerService instance = PermissionManagerService._();

  List<AppPermissionInfo> _permissions = [];
  bool _isLoading = false;

  List<AppPermissionInfo> get permissions => List.unmodifiable(_permissions);
  bool get isLoading => _isLoading;

  int get grantedCount => _permissions.where((p) => p.isGranted).length;
  int get totalCount => _permissions.length;

  Future<void> refresh() async {
    _isLoading = true;
    notifyListeners();

    final micStatus = await Permission.microphone.isGranted;
    final smsStatus = await Permission.sms.isGranted;
    final contactsStatus = await Permission.contacts.isGranted;
    final notifStatus = await Permission.notification.isGranted;
    final batteryStatus = await Permission.ignoreBatteryOptimizations.isGranted;

    final accessibilityStatus =
        await ScreenAutomationService.instance.isServiceEnabled();
    final overlayStatus =
        await FlutterOverlayWindow.isPermissionGranted();
    final notifListenerStatus =
        await InboxService.instance.isNotificationListenerEnabled();

    _permissions = [
      AppPermissionInfo(
        type: AppPermissionType.microphone,
        title: 'Microfono y Entrada de Voz',
        description: 'Habilita la deteccion de "Oye Zero" y la escucha continua manos libres.',
        icon: Icons.mic_rounded,
        isGranted: micStatus,
      ),
      AppPermissionInfo(
        type: AppPermissionType.sms,
        title: 'Bandeja SMS y Mensajes',
        description: 'Permite leer SMS entrantes, codigos de verificacion y redactar respuestas.',
        icon: Icons.sms_outlined,
        isGranted: smsStatus,
      ),
      AppPermissionInfo(
        type: AppPermissionType.contacts,
        title: 'Acceso a Contactos',
        description: 'Resuelve nombres para comandos de voz como "Llama a mama" o "Manda mensaje a Juan".',
        icon: Icons.contacts_outlined,
        isGranted: contactsStatus,
      ),
      AppPermissionInfo(
        type: AppPermissionType.notificationListener,
        title: 'Acceso a Email y Notificaciones',
        description: 'Habilita el triaje de correos entrantes y resumenes de notificaciones de Gmail y Outlook.',
        icon: Icons.mark_email_unread_outlined,
        isGranted: notifListenerStatus,
        isSystemSettingsOnly: true,
      ),
      AppPermissionInfo(
        type: AppPermissionType.accessibility,
        title: 'Servicio de Accesibilidad',
        description: 'Permite a Zero tocar, escribir, desplazar y ejecutar tareas autonomas en otras apps.',
        icon: Icons.accessibility_new_rounded,
        isGranted: accessibilityStatus,
        isSystemSettingsOnly: true,
      ),
      AppPermissionInfo(
        type: AppPermissionType.overlay,
        title: 'Mostrar Sobre Otras Apps',
        description: 'Permite la burbuja holografica flotante y el panel de transcripcion sobre otras aplicaciones.',
        icon: Icons.layers_outlined,
        isGranted: overlayStatus,
        isSystemSettingsOnly: true,
      ),
      AppPermissionInfo(
        type: AppPermissionType.notifications,
        title: 'Notificaciones del Sistema',
        description: 'Envia alertas de calendario, briefings matutinos y actualizaciones de estado en segundo plano.',
        icon: Icons.notifications_active_outlined,
        isGranted: notifStatus,
      ),
      AppPermissionInfo(
        type: AppPermissionType.batteryOptimization,
        title: 'Bateria Sin Restricciones',
        description: 'Evita que Android suspenda o termine la escucha continua en modo escritorio.',
        icon: Icons.battery_charging_full_rounded,
        isGranted: batteryStatus,
        isSystemSettingsOnly: true,
      ),
    ];

    _isLoading = false;
    notifyListeners();
  }

  /// Requests or navigates to the setting for a specific permission.
  Future<bool> requestPermission(AppPermissionType type) async {
    switch (type) {
      case AppPermissionType.microphone:
        final status = await Permission.microphone.request();
        await refresh();
        return status.isGranted;

      case AppPermissionType.sms:
        final status = await Permission.sms.request();
        await refresh();
        return status.isGranted;

      case AppPermissionType.contacts:
        final status = await Permission.contacts.request();
        await refresh();
        return status.isGranted;

      case AppPermissionType.notifications:
        final status = await Permission.notification.request();
        await refresh();
        return status.isGranted;

      case AppPermissionType.accessibility:
        await ScreenAutomationService.instance.openAccessibilitySettings();
        return false;

      case AppPermissionType.overlay:
        await InboxService.instance.openOverlaySettings();
        return false;

      case AppPermissionType.notificationListener:
        await InboxService.instance.openNotificationListenerSettings();
        return false;

      case AppPermissionType.batteryOptimization:
        await InboxService.instance.openBatteryOptimizationSettings();
        return false;
    }
  }

  /// Requests all standard runtime dialog permissions in one batch.
  Future<void> requestAllCorePermissions() async {
    await [
      Permission.microphone,
      Permission.sms,
      Permission.contacts,
      Permission.notification,
    ].request();
    await refresh();
  }

  /// Opens the Android App Info page where all permissions can be managed.
  Future<void> openAppInfo() async {
    await openAppSettings();
  }
}

