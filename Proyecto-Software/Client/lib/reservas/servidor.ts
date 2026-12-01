import { llamarApi } from "@/lib/api";
import { leerPago } from "./detalle";
import { ESTADOS_RESERVA, type EstadoReserva, type ReservaApi, type ReservaVista } from "./tipos";

export type ResultadoListado =
  | { ok: true; reservas: ReservaVista[] }
  | { ok: false; status: number };

export function esEstadoReserva(valor: string): valor is EstadoReserva {
  return (ESTADOS_RESERVA as readonly string[]).includes(valor);
}

const esObjeto = (valor: unknown): valor is Record<string, unknown> =>
  typeof valor === "object" && valor !== null;

/** Texto no vacío, o `null` si falta, no es texto o está en blanco. */
const textoOpcional = (valor: unknown) => (typeof valor === "string" && valor.trim() !== "" ? valor : null);

/**
 * Título, foto principal y arrendador que el backend adjunta a cada reserva
 * (`bien.titulo`, `bien.fotoPrincipalUrl` y `arrendador.nombreUsuario`).
 * Cada campo se valida por separado: si uno falta o cambia de forma queda en
 * `null` y la tarjeta muestra su texto de reserva, sin perder los demás.
 */
function leerBienDeReserva(bien: unknown, arrendador: unknown) {
  const datosBien = esObjeto(bien) ? bien : {};
  return {
    titulo: textoOpcional(datosBien.titulo),
    foto: textoOpcional(datosBien.fotoPrincipalUrl),
    arrendador: esObjeto(arrendador) ? textoOpcional(arrendador.nombreUsuario) : null,
  };
}

/**
 * Pide a la API las reservas del arrendatario (`GET reservas/mias`) con una
 * sola llamada por `llamarApi` (tiempo límite de 5 s): si el backend no
 * responde, el listado falla con 502. `API_URL` ya incluye `/api/v1`.
 *
 * El título, la foto principal y el arrendador vienen en cada reserva del
 * propio listado (H6, AF-202): no se consulta el detalle público de cada bien
 * (`GET /bienes/:id`). Por eso una reserva de un bien que hoy está INACTIVA, o
 * cuyo arrendador fue desactivado, se muestra con los datos que el backend
 * entrega en la reserva, igual que su detalle (`GET /reservas/:id`).
 *
 * El pago también viene en el listado (el exitoso si lo hay; si no, el intento
 * más reciente) y se valida con `leerPago`, igual que en el detalle: si no
 * llega o cambia de forma, la reserva se muestra sin pago.
 */
export async function listarReservasMias(
  token: string,
  estado?: EstadoReserva,
): Promise<ResultadoListado> {
  const ruta = estado ? `reservas/mias?estado=${encodeURIComponent(estado)}` : "reservas/mias";
  const { status, datos } = await llamarApi(ruta, {}, token);
  if (status === 0) return { ok: false, status: 502 };
  if (status !== 200) return { ok: false, status };

  const reservas = datos as ReservaApi[] | null;
  if (!Array.isArray(reservas)) return { ok: false, status: 502 };

  return {
    ok: true,
    reservas: reservas.map(({ bien, arrendador, pago, ...reserva }) => ({
      ...reserva,
      ...leerBienDeReserva(bien, arrendador),
      pago: leerPago(pago),
    })),
  };
}
