# Recuperación inicial de push de un nuevo checkout

La recuperación permanece **apagada por defecto**. No reemplaza el envío normal, el reintento existente ni la cola de correo. No cambia destinatarios. No intenta recuperar pedidos históricos, ni reconstruir retrospectivamente la elegibilidad de una instalación.

## Activación separada

1. Desplegar el código sin `TINTIN_INITIAL_ORDER_PUSH_EPOCH` y verificar que el checkout, el correo y los reintentos previos siguen normales.
2. Preparar y validar por separado el índice Firestore de colección `auditLog`: ascendente por `initialOrderPushEpoch`, `initialOrderPushVersion` e `initialOrderPushAt`, con el desempate ascendente de documento. Confirmar también la consulta por `enabled` y `initialSubscriptionEpoch` en `adminPushDevices`. Los emuladores validan el contrato, no el estado del índice remoto. Estos cambios **no aplican índices**.
3. Sólo con las comprobaciones vigentes y capacidad validada, establecer explícitamente una época nueva y no reutilizada, con `TINTIN_PUSH_ENABLED` activo. El Super Admin guarda la activación de push usando su ajuste existente y **cada instalación confirma su propio registro** por el flujo normal. Sólo son elegibles pedidos posteriores al sello de política y suscripción. No migrar registros viejos, no reusar épocas y no disparar pedidos o avisos reales como prueba de despliegue.

## Operación y retiro

La tarea OIDC sólo arranca con señal de activación y en un paso independiente del correo. Vigilar fallos de índice o tarea, examinados, aceptados por FCM, rechazos, ambiguos, omitidos y atraso con datos sintéticos; no confundir aceptación con presentación en el dispositivo. El tope por corrida es tres marcadores, seis llamadas al proveedor y 25 s; la ventana de descubrimiento no supera una hora y deja dos minutos de margen. Antes de activar, dimensionar la capacidad y verificar ese margen: compras vencidas o sin prueba de elegibilidad no se recuperan. La falta de prueba en recuperación nunca invalida al productor normal. Las reservas con resultado incierto no se reenvían.

Para detener la recuperación, quitar primero la época de configuración y comprobar que el paso adicional se omite. Para retirar el código, usar después el flujo de release normal; para retirar un índice, confirmar sus consumidores primero. No borrar reservas ni marcadores para forzar reenvíos.
