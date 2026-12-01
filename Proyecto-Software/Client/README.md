# Arre — Frontend

Interfaz web de **1800 Aura Farmers**, una plataforma para publicar y alquilar propiedades, espacios y equipos. Este repositorio contiene exclusivamente la aplicación frontend; la **documentación oficial del proyecto completo** (frontend, backend, base de datos, arquitectura, API, historias y despliegue) se mantiene en el repositorio backend.

**Documentación principal:** [README del proyecto en backend](https://github.com/ErickGomezUCA/1800-aura-farmers-proyecto4-backend/blob/main/README.md)  
**Repositorio backend:** [https://github.com/ErickGomezUCA/1800-aura-farmers-proyecto4-backend](https://github.com/ErickGomezUCA/1800-aura-farmers-proyecto4-backend)  
**Versión objetivo:** `v1.0.0`.

**Enlace para acceder al frontend:** https://arre.live:3001

## Funcionalidades

La interfaz se organiza según el recorrido de alquiler y los dos roles del sistema:

- **Acceso y perfil:** registro como arrendador o arrendatario, inicio y cierre de sesión, renovación del JWT y verificación de identidad.
- **Catálogo:** portada, búsqueda, filtros, detalle de publicaciones y calendario de disponibilidad.
- **Arrendador:** publicación y listado de bienes, bloqueo de fechas, reservas recibidas, registro de devolución, resolución del depósito y panel de reportes de ingresos, ocupación, calificaciones y resumen.
- **Arrendatario:** solicitud y seguimiento de reservas, pago simulado, comprobante, consulta del depósito y calificación del bien y del arrendador.
- **Comunicación:** consultas por publicación, conversaciones vinculadas a reservas, coordinación de entregas y notificaciones.

Los cobros y la revisión de documentos son **simulados**, conforme al alcance académico.

## Tecnologías y estructura

| Tecnología | Uso |
|---|---|
| Next.js 16 (App Router) y React 19 | Rutas, componentes de servidor y de cliente |
| TypeScript | Tipos y validación estática |
| Tailwind CSS 4 | Estilos y sistema visual «Arre» |
| Vitest y React Testing Library | Pruebas de lógica e interfaz |
| ESLint | Análisis estático |

| Ruta | Contenido |
|---|---|
| `app/` | Páginas, layouts, server actions y rutas `app/api/` |
| `components/` | Componentes compartidos, formularios y diseño visual |
| `components/ui/` | Sistema de diseño «Arre» |
| `lib/` | Clientes API, sesiones, validaciones, formatos y reglas de presentación |
| `public/` | Recursos estáticos e iconos |
| `proxy.ts` | Protección de navegación y gestión de sesión |

## Ejecutar en local

**Requisitos:** Node.js compatible con Next.js 16, npm y backend operativo.

```bash
npm ci
cp .env.example .env
```

Configurar `.env` (no subirlo al repositorio):

```dotenv
API_URL=http://localhost:3000/api/v1
REFRESH_TOKEN_EXPIRES_IN_DAYS=7
PORT=3001
```

La vigencia del refresh token debe coincidir con `REFRESH_TOKEN_EXPIRES_IN_DAYS` del backend. `API_URL` incluye el prefijo `/api/v1`.

```bash
npm run dev
```

Abrir **http://localhost:3001**. El script `scripts/next-con-puerto.mjs` permite leer `PORT` desde `.env`; el backend utiliza normalmente el puerto `3000`.

## Integración con el backend y seguridad

El frontend consume la API REST de NestJS. El servidor de Next.js utiliza `API_URL` para consultar el backend y rutas `app/api/` como intermediarias cuando una funcionalidad necesita peticiones desde el navegador. Los JWT se mantienen en cookies **`httpOnly`** (`access_token`, `refresh_token`); las rutas protegidas validan la sesión y el backend es la autoridad final sobre roles y propiedad de los recursos.

El token de acceso se renueva mediante `/auth/refresh` cuando corresponde. La coordinación de peticiones simultáneas se implementa en `lib/sesion-vigente.ts` dentro de un mismo proceso de Next.js. La interfaz muestra errores de permisos, estados vacíos y fallos de conexión sin sustituir las validaciones del backend.

## Rutas principales

| Ruta | Función |
|---|---|
| `/`, `/buscar`, `/bienes/[bienId]` | Portada, búsqueda y detalle público |
| `/registro`, `/login`, `/perfil` | Cuenta y verificación |
| `/publicar`, `/mis-bienes` | Publicación y gestión de bienes |
| `/mis-bienes/[id]/bloqueos` | Bloqueos de disponibilidad |
| `/reservas`, `/reservas-recibidas` | Reservas del arrendatario y del arrendador |
| `/reservas/[reservaId]` | Detalle de reserva |
| `/reservas/[reservaId]/pago` | Pago simulado |
| `/pagos/[pagoId]/comprobante` | Comprobante |
| `/reservas/[reservaId]/devolucion` | Registrar devolución |
| `/reservas/[reservaId]/deposito` | Consulta de depósito |
| `/reservas/[reservaId]/deposito/resolver` | Resolución de depósito |
| `/mensajes`, `/mensajes/[conversacionId]` | Conversaciones |
| `/notificaciones` | Notificaciones |
| `/reportes/ingresos`, `/reportes/ocupacion`, `/reportes/calificaciones`, `/reportes/resumen` | Panel del arrendador |

## Pruebas y calidad

```bash
npm test
npx tsc --noEmit
npm run lint
npm run build
```

Para desarrollar nuevas funciones, mantener las convenciones del equipo y abrir PR hacia `develop` con revisión de otro integrante. El procedimiento completo está en la [guía de trabajo del backend](https://github.com/ErickGomezUCA/1800-aura-farmers-proyecto4-backend/blob/main/docs/07-forma-de-trabajo.md).

## Documentación y problemas conocidos

La documentación consolidada, incluyendo las decisiones de arquitectura, la instalación del backend, los contratos de API, las historias y las limitaciones, está en el [repositorio backend](https://github.com/ErickGomezUCA/1800-aura-farmers-proyecto4-backend).
