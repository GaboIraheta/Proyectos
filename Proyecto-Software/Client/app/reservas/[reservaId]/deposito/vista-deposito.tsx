import Link from "next/link";
import { Alerta, EstadoDePagina, clasesBoton } from "@/components/ui";
import {
  type Deposito,
  dinero,
  esPendiente,
  estadoDeposito,
  fecha,
} from "@/lib/deposito-consulta";

type Props = {
  deposito: Deposito | null;
  reservaId: string;
  /** Rol de quien consulta: adapta los textos, no los permisos (los decide el backend). */
  rol: "ARRENDADOR" | "ARRENDATARIO";
  referencia?: string;
};

/** Textos según quién consulta; la vista es de solo lectura para los dos. */
function textosPara(rol: Props["rol"], reservaId: string) {
  return rol === "ARRENDADOR"
    ? {
        titulo: "Depósito de garantía",
        pendiente: "Aún no resuelves este depósito.",
        regreso: { href: `/reservas/${reservaId}`, texto: "Volver al detalle de la reserva" },
      }
    : {
        titulo: "Mi depósito de garantía",
        pendiente: "El arrendador aún no ha resuelto el depósito.",
        regreso: { href: "/reservas", texto: "Volver a mis reservas" },
      };
}

export function VistaDeposito({ deposito, reservaId, rol, referencia }: Props) {
  const textos = textosPara(rol, reservaId);
  if (!deposito) {
    // El backend respondió 200 (reserva existente y del usuario), pero el cuerpo
    // no es un depósito válido: no se muestra ningún dato y se ofrece el mismo
    // regreso que la vista con datos.
    return (
      <EstadoDePagina
        tipo="vacio"
        titulo="No hay depósito de garantía."
        mensaje="Esta reserva no tiene un depósito registrado."
        accion={
          <Link href={textos.regreso.href} className={clasesBoton({ jerarquia: "secundario" })}>
            {textos.regreso.texto}
          </Link>
        }
      />
    );
  }

  const pendiente = esPendiente(deposito.estado);
  return (
    <section
      className="w-full max-w-[610px]"
      aria-label="Detalle del depósito de garantía"
    >
      <p className="mb-espacio-2 texto-etiqueta text-texto-terciario uppercase tracking-widest">
        {referencia ?? `RESERVA ${reservaId}`}
      </p>
      <h1 className="mb-espacio-6 font-serif text-3xl text-texto-primario">
        {textos.titulo}
      </h1>
      <div className="border border-borde-fuerte bg-fondo-superficie p-espacio-5 md:p-espacio-6">
        <div className="flex items-center justify-between gap-espacio-3 border-b border-borde-sutil pb-espacio-3">
          <span className="texto-cuerpo-medio text-texto-primario">Estado</span>
          <span
            className={`px-espacio-2 py-1 texto-etiqueta ${pendiente ? "bg-fondo-advertencia text-estado-advertencia" : "bg-fondo-exito text-estado-exito"}`}
          >
            {estadoDeposito(deposito.estado)}
          </span>
        </div>
        <dl className="texto-cuerpo-pequeno text-texto-primario">
          <Fila
            titulo="Importe original"
            valor={dinero(deposito.importeOriginal)}
          />
          <Fila
            titulo="Importe retenido"
            valor={dinero(deposito.importeRetenido)}
          />
          <Fila
            titulo="Importe liberado"
            valor={dinero(deposito.importeLiberado)}
          />
          {deposito.fechaResolucion && (
            <Fila
              titulo="Fecha de resolución"
              valor={fecha(deposito.fechaResolucion)}
            />
          )}
          {deposito.justificacion && (
            <div className="border-t border-borde-sutil py-espacio-3">
              <dt className="mb-espacio-1 texto-cuerpo-medio">
                Justificación de la retención
              </dt>
              <dd className="whitespace-pre-wrap">{deposito.justificacion}</dd>
            </div>
          )}
        </dl>
        {pendiente && (
          <div className="mt-espacio-3">
            <Alerta
              tono="advertencia"
              titulo="El depósito aún está pendiente de resolución"
            >
              {textos.pendiente}
            </Alerta>
          </div>
        )}
        {deposito.resolucionAutomatica && (
          <div className="mt-espacio-3">
            <Alerta tono="info">
              Liberado automáticamente por vencimiento del plazo
            </Alerta>
          </div>
        )}
      </div>
      <Link
        href={textos.regreso.href}
        className="mt-espacio-6 inline-block texto-cuerpo-medio text-texto-primario hover:underline"
      >
        {textos.regreso.texto}
      </Link>
    </section>
  );
}

function Fila({ titulo, valor }: { titulo: string; valor: string }) {
  return (
    <div className="flex items-center justify-between gap-espacio-3 border-b border-borde-sutil py-espacio-3">
      <dt className="text-texto-secundario">{titulo}</dt>
      <dd className="font-medium">{valor}</dd>
    </div>
  );
}
