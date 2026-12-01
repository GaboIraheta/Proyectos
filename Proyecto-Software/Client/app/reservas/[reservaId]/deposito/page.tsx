import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { cerrarSesion } from "@/app/actions/auth";
import { llamarApi } from "@/lib/api";
import { regresoPorRol } from "@/lib/coordinacion";
import { obtenerUsuarioActual } from "@/lib/usuario-actual";
import { ID_RESERVA, leerDeposito } from "@/lib/deposito-consulta";
import {
  Contenedor,
  EstadoDePagina,
  NavegacionSuperior,
  PieDePagina,
  clasesBoton,
} from "@/components/ui";

import { VistaDeposito } from "./vista-deposito";

export const metadata: Metadata = {
  title: "Mi depósito de garantía · Arre",
};

/**
 * Roles que `GET /reservas/:id/deposito` admite (`DepositosController.consultar`).
 * Tener uno de ellos no da acceso: el backend comprueba que el usuario sea el
 * arrendatario de la reserva o el arrendador dueño del bien, y responde 403 si
 * no lo es. Cualquier otro rol no llega a consultar.
 */
const ROLES_QUE_CONSULTAN = ["ARRENDADOR", "ARRENDATARIO"] as const;
type RolQueConsulta = (typeof ROLES_QUE_CONSULTAN)[number];

const puedeConsultar = (rol: string): rol is RolQueConsulta =>
  (ROLES_QUE_CONSULTAN as readonly string[]).includes(rol);

/** Acción de regreso de los estados de la página (patrón de la coordinación). */
function enlace(href: string, texto: string) {
  return (
    <Link href={href} className={clasesBoton({ jerarquia: "secundario" })}>
      {texto}
    </Link>
  );
}

function SinAcceso({ accion }: { accion: ReactNode }) {
  return (
    <EstadoDePagina
      tipo="sin-permiso"
      titulo="No tienes acceso a este depósito."
      mensaje="Solo el arrendatario y el arrendador de esta reserva pueden consultarlo."
      accion={accion}
    />
  );
}

export default async function PaginaDeposito({
  params,
}: {
  params: Promise<{ reservaId: string }>;
}) {
  const { reservaId } = await params;
  const sesion = await obtenerUsuarioActual();

  if (sesion.estado === "sin-sesion") {
    redirect("/sesion-vencida");
  }

  if (sesion.estado === "error") {
    throw new Error("No se pudo consultar la sesión.");
  }

  const usuario = sesion.usuario;
  let contenido: ReactNode;

  // Los estados sin datos vuelven a la lista del rol, nunca al detalle: con un
  // 403, un 404 o un error no se puede confirmar que la reserva exista y sea del
  // usuario (el backend responde 404 igual si la reserva no existe que si no
  // tiene depósito). Solo la vista con datos (200) enlaza al detalle.
  const regreso = regresoPorRol(usuario.rol);
  const aLaLista = enlace(regreso.href, regreso.texto);

  if (!puedeConsultar(usuario.rol)) {
    contenido = <SinAcceso accion={enlace("/", "Ir al inicio")} />;
  } else if (!ID_RESERVA.test(reservaId)) {
    contenido = (
      <EstadoDePagina
        tipo="no-encontrado"
        titulo="Reserva no encontrada."
        accion={aLaLista}
      />
    );
  } else {
    const respuesta = await llamarApi(`reservas/${reservaId}/deposito`);

    if (respuesta.status === 401) {
      redirect("/sesion-vencida");
    }

    // 403: el backend negó el acceso (no participa en la reserva). No se muestra
    // ningún dato del depósito.
    if (respuesta.status === 403) {
      contenido = <SinAcceso accion={aLaLista} />;
    } else if (respuesta.status === 404) {
      contenido = (
        <EstadoDePagina
          tipo="vacio"
          titulo="No hay depósito de garantía."
          mensaje="Esta reserva no tiene un depósito registrado."
          accion={aLaLista}
        />
      );
    } else if (respuesta.status !== 200) {
      contenido = (
        <EstadoDePagina
          tipo="error"
          titulo="No pudimos cargar el depósito."
          mensaje="Revisa tu conexión e intenta de nuevo."
          accion={aLaLista}
        />
      );
    } else {
      contenido = (
        <VistaDeposito
          reservaId={reservaId}
          rol={usuario.rol}
          deposito={leerDeposito(respuesta.datos)}
        />
      );
    }
  }

  return (
    <>
      <NavegacionSuperior
        rol={
          usuario.rol === "ARRENDATARIO"
            ? "arrendatario"
            : "arrendador"
        }
        nombreUsuario={usuario.nombreUsuario}
        onCerrarSesion={cerrarSesion}
      />

      <main className="flex-1">
        <Contenedor className="py-espacio-7 md:py-espacio-9">
          {contenido}
        </Contenedor>
      </main>

      <PieDePagina />
    </>
  );
}