/** Estados de una solicitud de reserva, tal como los devuelve el backend. */
export const ESTADOS_RESERVA = [
  "EN_COLA",
  "CONFIRMADA",
  "EN_CURSO",
  "FINALIZADA",
  "RECHAZADA",
  "CANCELADA",
] as const;

export type EstadoReserva = (typeof ESTADOS_RESERVA)[number];

/** Estados del pago simulado (`EstadoPago` del backend). */
export const ESTADOS_PAGO = ["PENDIENTE", "SIMULADO_EXITOSO", "SIMULADO_RECHAZADO"] as const;

export type EstadoPago = (typeof ESTADOS_PAGO)[number];

/**
 * Pago que el backend adjunta a la reserva en `GET /reservas/mias` y
 * `GET /reservas/:id`: el exitoso si lo hay; si no, el intento más reciente.
 */
export type PagoReserva = { id: string; estado: EstadoPago; total: number };

/**
 * Solo un pago `SIMULADO_EXITOSO` tiene comprobante: `GET /pagos/:id/comprobante`
 * responde 409 a los demás.
 */
export const esPagoExitoso = (pago: PagoReserva | null | undefined): pago is PagoReserva =>
  pago?.estado === "SIMULADO_EXITOSO";

/**
 * Respuesta de `GET /reservas/mias` (BE-6.3). `bien`, `arrendador` y `pago`
 * llegan sin validar: se leen campo a campo antes de usarlos
 * (`lib/reservas/servidor.ts` y `leerPago`).
 */
export type ReservaApi = {
  id: string;
  bienId: string;
  arrendatarioId: string;
  fechaInicio: string;
  fechaFin: string;
  estado: EstadoReserva;
  motivoResolucion: string | null;
  creadaEn: string;
  procesadaEn: string | null;
  /** `{ id, titulo, fotoPrincipalUrl, precio, unidadCobro }` del bien reservado. */
  bien?: unknown;
  /** `{ id, nombreUsuario }` del dueño del bien. */
  arrendador?: unknown;
  pago?: unknown;
};

/**
 * Reserva lista para pintar: la de la API con los datos del bien ya leídos
 * (título, foto y arrendador; `null` si faltan) y su pago validado (`null` si
 * no tiene o no es válido).
 */
export type ReservaVista = Omit<ReservaApi, "bien" | "arrendador" | "pago"> & {
  titulo: string | null;
  foto: string | null;
  arrendador: string | null;
  pago: PagoReserva | null;
};
