const FORMATO_DIA = /^\d{4}-\d{2}-\d{2}$/;

/** Los bienes están en El Salvador: "hoy" es el día de esa zona, no el de UTC. */
export const ZONA_HORARIA = 'America/El_Salvador';

/**
 * Convierte "YYYY-MM-DD" en un Date a medianoche UTC.
 *
 * Las columnas de fecha de Reserva y BloqueoFecha son `@db.Date` (días
 * completos, sin hora), y Prisma las entrega a medianoche UTC. Trabajar todo en
 * UTC evita que una zona horaria corra un día.
 *
 * Devuelve null si el texto no tiene el formato o no es un día real
 * (por ejemplo "2026-02-30", que `Date` normalizaría a marzo).
 */
export function parseDia(valor: string): Date | null {
  if (!FORMATO_DIA.test(valor)) return null;
  const fecha = new Date(`${valor}T00:00:00.000Z`);
  if (Number.isNaN(fecha.getTime())) return null;
  return formatDia(fecha) === valor ? fecha : null;
}

/** "YYYY-MM-DD" de un Date en UTC. */
export function formatDia(fecha: Date): string {
  return fecha.toISOString().slice(0, 10);
}

/** El día de calendario de `ahora` en la zona dada, a medianoche UTC. */
export function hoyEn(zonaHoraria: string, ahora: Date = new Date()): Date {
  const dia = new Intl.DateTimeFormat('en-CA', {
    timeZone: zonaHoraria,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ahora);
  return parseDia(dia) as Date;
}

/**
 * Instante en que empieza el día "YYYY-MM-DD" en la zona dada.
 *
 * Sirve para datos que son un instante (`timestamptz`) pero llegan solo con
 * el día: "2026-11-22" leído como medianoche UTC son las 18:00 del 21 en El
 * Salvador. Devuelve null si el texto no es un día real, como `parseDia`.
 */
export function inicioDelDiaEn(
  valor: string,
  zonaHoraria: string,
): Date | null {
  const medianocheUtc = parseDia(valor);
  if (!medianocheUtc) return null;
  // Se resta el desfase de la zona y se vuelve a medir en el resultado, por si
  // la zona cambia de horario justo ese día.
  let instante =
    medianocheUtc.getTime() - desfaseEn(zonaHoraria, medianocheUtc);
  instante =
    medianocheUtc.getTime() - desfaseEn(zonaHoraria, new Date(instante));
  return new Date(instante);
}

/** Milisegundos que la hora local de la zona va adelante de UTC en `fecha`. */
function desfaseEn(zonaHoraria: string, fecha: Date): number {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: zonaHoraria,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(fecha)
      .map(({ type, value }) => [type, Number(value)]),
  );
  const local = Date.UTC(
    partes.year,
    partes.month - 1,
    partes.day,
    partes.hour,
    partes.minute,
    partes.second,
  );
  return local - Math.floor(fecha.getTime() / 1000) * 1000;
}

/**
 * Último día de una ventana de `meses` meses que empieza en `desde`.
 *
 * La ventana es inclusiva: desde 2026-11-01, 12 meses terminan el 2027-10-31.
 */
export function ultimoDiaDeVentana(desde: Date, meses: number): Date {
  const limite = new Date(
    Date.UTC(
      desde.getUTCFullYear(),
      desde.getUTCMonth() + meses,
      desde.getUTCDate(),
    ),
  );
  limite.setUTCDate(limite.getUTCDate() - 1);
  return limite;
}
