# Datos de demostración

`npm run db:seed` (o `docker compose exec api npx prisma db seed`) carga los datos con los que se puede demostrar cada historia. El seed es idempotente: se puede repetir y las fechas se recalculan respecto al día de la carga ("hoy" es el de El Salvador).

Todas las cuentas usan la contraseña `Demo1234!`.

## Cuentas

| Correo | Rol | Estado de verificación | Para qué se usa |
|---|---|---|---|
| `demo@example.com` | Arrendatario | Sin verificar (sin solicitudes) | Recorrido principal del arrendatario |
| `demo2@example.com` | Arrendatario | Rechazada, con motivo | Reintentar la verificación (H17) |
| `verificado@example.com` | Arrendatario | Verificado | Reservar bienes «Solo usuarios verificados» (H19) |
| `arrendador@example.com` | Arrendador | Sin verificar | Panel de reportes (H23 a H26), reservas recibidas, Taladro industrial |
| `arrendador2@example.com` | Arrendador | Sin verificar | Bien con reserva de `demo`; segundo arrendador para probar permisos |
| `arrendador3@example.com` | Arrendador | Verificado | Bienes de QA y de demostración, pagos, depósitos, reseñas |
| `arrendador4@example.com` | Arrendador | Sin verificar | Sin bienes, reservas ni avisos: estados vacíos |

## Qué demuestra cada historia

| Historia | Cuenta | Dato o recorrido |
|---|---|---|
| H0 Registro | Sin sesión | Crear una cuenta nueva como arrendador o arrendatario y entrar con ella |
| H1 Publicar | `arrendador3` | «Mis bienes» lista 14 bienes; publicar uno nuevo con fotos |
| H2 Detalle | `demo` | Cualquier bien; «Compresor de aire pausado» está INACTIVA |
| H3 Buscar | `demo` | 30 bienes de búsqueda en varios departamentos, para probar texto, ubicación y paginación |
| H4 Filtros | `demo` | Tipo, categoría, precio, capacidad y disponibilidad sobre los mismos 30 bienes |
| H5 Calendario | `demo` | «Salón con calendario lleno» (arrendador3): 40 reservas y 10 bloqueos en los próximos meses |
| H6 Solicitar reserva | `demo` | Solicitar fechas libres de «Cabaña en el lago por noche» y ver «En cola» → «Confirmada»; con fechas ocupadas o de un bien propio, el rechazo |
| H7 Bloqueos | `arrendador3` | «Salón con calendario lleno» ya tiene 10 bloqueos; crear uno nuevo, intentar uno sobre una reserva confirmada (conflicto) y eliminar |
| H8 Pago | `demo` | R20 «Cabaña por noche» (3 noches) y R21 «Sala por hora» están CONFIRMADAS y sin pago; pagar con `SIM-APRUEBA` o forzar un rechazo |
| H9 Comprobante | `demo` | El comprobante de R20 o R21 tras pagar; en R22 y R23, comprobantes ya generados; `verificado`: R6 con el pago pendiente (sin comprobante) |
| H10 Devolución | `arrendador3` | R22 (demo, Mezcladora pequeña) está EN_CURSO y termina mañana: registrar la devolución. Cierre automático: R1 y R2 de QA al correr la tarea diaria |
| H11 Resolver depósito | `arrendador3` | Tras la devolución de R22, resolver el depósito de $25.00 (liberar, retener o retener parte). R3 de QA tiene el depósito PENDIENTE dentro del plazo y R4 con el plazo vencido |
| H12 Consultar depósito | `demo` | Depósito de R22 (pendiente), R5 de QA con `demo2` (liberado automáticamente) y R1 del panel de ingresos (retenido) |
| H13 Mensajes sobre una publicación | `demo` / `arrendador` | Conversación del Taladro industrial (3 mensajes). `verificado` ↔ `arrendador3`: consulta de la cabaña sin respuesta |
| H14 Coordinar la entrega | `demo` | Conversación de la reserva R20 con `arrendador3` y de la reserva con `arrendador2`, con avisos «Mensaje sobre la entrega» |
| H15 Calificar bien y arrendador | `demo` | R23 (FINALIZADA, sin reseñas) para calificar el bien y al arrendador. R10 de QA ya tiene sus tres reseñas |
| H16 Calificar al arrendatario | `arrendador3` | R23 para calificar a `demo`; la reseña de R10 ya existe |
| H17 Enviar documento | `demo` / `demo2` | Subir un JPG, PNG o PDF desde el perfil; con `demo2` se ve el motivo del rechazo y el reenvío (esa cuenta no sirve para H19 después de reenviar y ser aprobada: repetir el seed la restaura) |
| H18 Resultado de la revisión | `demo` | Subir `cedula.pdf` (aprobada) o `rechazar.pdf` (rechazada) y ver el cambio de estado y el aviso en 10 a 20 s |
| H19 Solo usuarios verificados | `arrendador3` / `demo2` / `verificado` | «Consola de DJ solo verificados»: `demo2` (verificación rechazada) es bloqueado y `verificado` puede reservar. `arrendador3` ve el interruptor activo; los arrendadores sin verificar lo ven deshabilitado |
| H20 Registrar avisos | Todas | Los avisos aparecen al solicitar, pagar, resolver, enviar mensajes y revisar documentos |
| H21 Centro de notificaciones | `arrendador3` | 25 avisos de prueba más los de mensajes, pagos y verificación: paginación con «Cargar más», leídos y sin leer |
| H22 Avisos de reservas, pagos y depósitos | `arrendador`, `demo`, `demo2` | «Nueva solicitud de reserva», «Pago recibido» y «Depósito resuelto» ya cargados |
| H23 Ingresos | `arrendador` | Totales por bien en «Último mes», «Últimos 3 meses» y «Último año», con el depósito retenido aparte |
| H24 Ocupación | `arrendador` | Bien 1 = 50.0 %, Bien 2 «Sin días disponibles», Bien 3 = 0.0 %, Bien 4 = 100.0 % |
| H25 Calificaciones | `arrendador` | Bien 1 = 4.5 (2 reseñas), Bien 4 = 3.0, Bien 2 y 3 «Sin calificaciones» |
| H26 Resumen y CSV | `arrendador` | Tabla comparativa y exportación; con `arrendador3`, el título «=Parlante inalámbrico» se exporta como texto |
| H27 Reservas recibidas | `arrendador3` / `arrendador` | Lista paginada con estados y detalle de cada reserva |
| H28 Conexión con el frontend | Cualquiera | La API acepta los orígenes de `CORS_ORIGINS`; Swagger en `/api/docs` |

## Repetir la demostración

Volver a correr el seed deja la demostración como nueva. Además de restaurar los datos del seed, elimina lo que se hizo sobre ellos:

- Las reservas y los bloqueos que se crearon sobre los bienes del seed de ingresos y QA, y los pagos, depósitos, devoluciones, reseñas y conversaciones de las reservas del seed (R20 a R23 vuelven a su estado inicial).
- Las solicitudes de verificación que enviaron los usuarios del seed, con su documento y sus avisos (`demo` vuelve a estar sin verificar tras H18).
- Los mensajes que se escribieron después en las consultas previas, y los avisos vuelven a su estado leído o sin leer.

Los bienes que se publicaron y los usuarios que se registraron no se tocan. Las tareas diarias (`TAREA_RESERVAS_ACTIVA`) vuelven a cerrar R1 y R2 de QA al arrancar la API, igual que la primera vez.

## Notas

- Las reservas R1 y R2 de QA (EN_CURSO vencidas) y R4 (depósito pendiente con plazo vencido) son la entrada de las tareas diarias. Con `TAREA_RESERVAS_ACTIVA=true` se resuelven apenas arranca la aplicación; volver a correr el seed las deja como estaban.
- Las solicitudes EN_COLA se resuelven con el procesador de la cola (`COLA_RESERVAS_ACTIVA=true`).
- Los datos de reportes de `arrendador` no cambian con las reservas nuevas: todas pertenecen a `arrendador3`.
- **Fotos:** el seed escribe una imagen de relleno («Foto de ejemplo») en `UPLOADS_DIR` por cada foto de los bienes (los de búsqueda, los de ingresos y los de QA), sin pisar archivos existentes. Con Docker hay que correrlo dentro del contenedor de la API para que queden en el volumen: `docker compose exec api npx prisma db seed`. Desde el host, los archivos van a la carpeta `UPLOADS_DIR` local (`uploads/` por defecto), la misma que sirve la API cuando corre en local.
