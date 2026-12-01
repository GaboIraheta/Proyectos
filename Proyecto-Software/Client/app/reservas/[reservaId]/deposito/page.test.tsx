// app/reservas/[reservaId]/deposito/page.test.tsx

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  obtenerUsuarioActual: vi.fn(),
  llamarApi: vi.fn(),
  redirect: vi.fn(() => {
    throw new Error("NEXT_REDIRECT");
  }),
}));

vi.mock("@/lib/usuario-actual", () => ({
  obtenerUsuarioActual: mocks.obtenerUsuarioActual,
}));

vi.mock("@/lib/api", () => ({
  llamarApi: mocks.llamarApi,
}));

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
}));

vi.mock("@/app/actions/auth", () => ({
  cerrarSesion: vi.fn(),
}));

vi.mock("@/components/ui", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/components/ui")>();

  return {
    ...original,
    NavegacionSuperior: () => null,
    PieDePagina: () => null,
  };
});

import Pagina from "./page";

const reservaId = "11111111-1111-4111-8111-111111111111";

const params = {
  params: Promise.resolve({ reservaId }),
};

const deposito = {
  estado: "PENDIENTE",
  importeOriginal: 40,
  importeRetenido: 0,
  importeLiberado: 0,
  justificacion: null,
  fechaResolucion: null,
  resolucionAutomatica: false,
};

beforeEach(() => {
  vi.clearAllMocks();

  mocks.obtenerUsuarioActual.mockResolvedValue({
    estado: "ok",
    usuario: {
      id: "u1",
      rol: "ARRENDATARIO",
      nombreUsuario: "Ana",
    },
  });

  mocks.llamarApi.mockResolvedValue({
    status: 200,
    datos: deposito,
  });
});

describe("H12. Consultar el estado y detalle del depósito · página (FE-12.1)", () => {
  it("redirige sin sesión", async () => {
    mocks.obtenerUsuarioActual.mockResolvedValue({
      estado: "sin-sesion",
    });

    await expect(Pagina(params)).rejects.toThrow("NEXT_REDIRECT");

    expect(mocks.redirect).toHaveBeenCalledWith("/sesion-vencida");
    expect(mocks.llamarApi).not.toHaveBeenCalled();
  });

  // AF-192 (DEF-13): antes esta prueba exigía bloquear a todo ARRENDADOR sin consultar
  // la API. Esa expectativa fijaba el defecto: el backend (`DepositosController.consultar`)
  // admite al arrendador dueño del bien. Ahora la página consulta y el backend decide.
  // Sin etiqueta ACn: no hay confirmación del criterio oficial de H12 que cubría.
  it("el arrendador consulta la API y ve el depósito de la reserva de su bien", async () => {
    mocks.obtenerUsuarioActual.mockResolvedValue({
      estado: "ok",
      usuario: {
        id: "u2",
        rol: "ARRENDADOR",
        nombreUsuario: "B",
      },
    });

    render(await Pagina(params));

    expect(mocks.llamarApi).toHaveBeenCalledTimes(1);
    expect(mocks.llamarApi).toHaveBeenCalledWith(`reservas/${reservaId}/deposito`);
    expect(screen.getByRole("heading", { name: "Depósito de garantía" })).toBeInTheDocument();
    expect(screen.getByText("$40.00")).toBeInTheDocument();
    expect(screen.queryByText("No tienes acceso a este depósito.")).not.toBeInTheDocument();
  });

  it("redirige en 401", async () => {
    mocks.llamarApi.mockResolvedValue({
      status: 401,
      datos: null,
    });

    await expect(Pagina(params)).rejects.toThrow("NEXT_REDIRECT");

    expect(mocks.redirect).toHaveBeenCalledWith("/sesion-vencida");
  });

  it.each([403, 404, 502])(
    "maneja estado HTTP %i",
    async (status) => {
      mocks.llamarApi.mockResolvedValue({
        status,
        datos: null,
      });

      render(await Pagina(params));

      const texto =
        status === 403
          ? "No tienes acceso a este depósito."
          : status === 404
            ? "No hay depósito de garantía."
            : "No pudimos cargar el depósito.";

      expect(screen.getByText(texto)).toBeInTheDocument();
    },
  );

  it("AC1: muestra datos backend en 200", async () => {
    render(await Pagina(params));

    expect(
      screen.getByText("Mi depósito de garantía"),
    ).toBeInTheDocument();

    expect(mocks.llamarApi).toHaveBeenCalledWith(
      `reservas/${reservaId}/deposito`,
    );
  });
});

const comoRol = (rol: string, id = "u9") =>
  mocks.obtenerUsuarioActual.mockResolvedValue({ estado: "ok", usuario: { id, rol, nombreUsuario: "X" } });

const paramsCon = (id: string) => ({ params: Promise.resolve({ reservaId: id }) });

describe("H12. Consultar el estado y detalle del depósito · acceso por participante (AF-192)", () => {
  it("el arrendatario conserva su acceso, textos y regreso a «Mis reservas»", async () => {
    comoRol("ARRENDATARIO", "u1");
    render(await Pagina(params));

    expect(mocks.llamarApi).toHaveBeenCalledWith(`reservas/${reservaId}/deposito`);
    expect(screen.getByRole("heading", { name: "Mi depósito de garantía" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Volver a mis reservas" })).toHaveAttribute("href", "/reservas");
  });

  it("el arrendador vuelve al detalle de esa misma reserva", async () => {
    comoRol("ARRENDADOR", "u2");
    render(await Pagina(params));

    expect(screen.getByRole("link", { name: "Volver al detalle de la reserva" })).toHaveAttribute(
      "href",
      `/reservas/${reservaId}`,
    );
  });

  it.each(["ARRENDADOR", "ARRENDATARIO"])(
    "un %s ajeno con el UUID correcto recibe el 403 real del backend y no ve ningún dato del depósito",
    async (rol) => {
      comoRol(rol);
      mocks.llamarApi.mockResolvedValue({
        status: 403,
        datos: { message: "No tienes permiso para consultar este depósito." },
      });

      render(await Pagina(params));

      expect(mocks.llamarApi).toHaveBeenCalledTimes(1);
      expect(screen.getByText("No tienes acceso a este depósito.")).toBeInTheDocument();
      expect(
        screen.getByText("Solo el arrendatario y el arrendador de esta reserva pueden consultarlo."),
      ).toBeInTheDocument();
      expect(screen.queryByText("$40.00")).not.toBeInTheDocument();
      expect(screen.queryByText("Importe original")).not.toBeInTheDocument();
      expect(screen.queryByText("El depósito pertenece a otra reserva.")).not.toBeInTheDocument();
    },
  );

  it("un rol que el backend no admite no consulta la API", async () => {
    comoRol("ADMIN");
    render(await Pagina(params));

    expect(mocks.llamarApi).not.toHaveBeenCalled();
    expect(screen.getByText("No tienes acceso a este depósito.")).toBeInTheDocument();
    expect(screen.queryByText("$40.00")).not.toBeInTheDocument();
  });

  it.each([
    ["ARRENDADOR", "no-es-un-uuid"],
    ["ARRENDATARIO", "11111111-1111-4111-8111-11111111111"],
    ["ARRENDADOR", "../otra-reserva"],
  ])("%s con un identificador manipulado (%s) no consulta la API", async (rol, id) => {
    comoRol(rol);
    render(await Pagina(paramsCon(id)));

    expect(mocks.llamarApi).not.toHaveBeenCalled();
    expect(screen.getByText("Reserva no encontrada.")).toBeInTheDocument();
  });

  it.each([["La reserva no existe."], ["La reserva no tiene depósito."]])(
    "un 404 del backend (%s) muestra que no hay depósito, sin datos",
    async (message) => {
      comoRol("ARRENDADOR");
      mocks.llamarApi.mockResolvedValue({ status: 404, datos: { message } });

      render(await Pagina(params));

      expect(screen.getByText("No hay depósito de garantía.")).toBeInTheDocument();
      expect(screen.queryByText("Importe original")).not.toBeInTheDocument();
    },
  );

  it.each([500, 502, 503, 0])("un error del servidor o de red (%i) muestra el error genérico", async (status) => {
    comoRol("ARRENDADOR");
    mocks.llamarApi.mockResolvedValue({ status, datos: null });

    render(await Pagina(params));

    expect(screen.getByText("No pudimos cargar el depósito.")).toBeInTheDocument();
    expect(screen.queryByText("Importe original")).not.toBeInTheDocument();
  });

  it("un 401 para el arrendador también redirige a /sesion-vencida", async () => {
    comoRol("ARRENDADOR");
    mocks.llamarApi.mockResolvedValue({ status: 401, datos: null });

    await expect(Pagina(params)).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.redirect).toHaveBeenCalledWith("/sesion-vencida");
  });
});

describe("H12. Consultar el estado y detalle del depósito · regreso en los estados alternativos (AF-203)", () => {
  type RolAdmitido = "ARRENDATARIO" | "ARRENDADOR";
  const ROLES: RolAdmitido[] = ["ARRENDATARIO", "ARRENDADOR"];
  /** Regreso a la lista del rol (`regresoPorRol`): nunca al detalle de una reserva no confirmada. */
  const LISTA: Record<RolAdmitido, [string, string]> = {
    ARRENDATARIO: ["Volver a mis reservas", "/reservas"],
    ARRENDADOR: ["Volver a reservas recibidas", "/reservas-recibidas"],
  };
  /** El mismo regreso que la vista con datos: solo tras un 200 del backend. */
  const COMO_VISTA: Record<RolAdmitido, [string, string]> = {
    ARRENDATARIO: ["Volver a mis reservas", "/reservas"],
    ARRENDADOR: ["Volver al detalle de la reserva", `/reservas/${reservaId}`],
  };
  // Navegación y pie están simulados: los enlaces que quedan son los del contenido.
  const enlaces = () => screen.queryAllByRole("link").map((enlace) => [enlace.textContent, enlace.getAttribute("href")]);
  const sinEnlaceAlDetalle = () =>
    expect(screen.queryAllByRole("link").some((enlace) => enlace.getAttribute("href")?.startsWith(`/reservas/${reservaId}`))).toBe(false);
  const sinDatosDelDeposito = () => {
    expect(screen.queryByText("Importe original")).not.toBeInTheDocument();
    expect(screen.queryByText("$40.00")).not.toBeInTheDocument();
  };
  /** Solo se consulta el endpoint del depósito (la sesión se lee aparte, con `obtenerUsuarioActual`). */
  const unaConsultaAlDeposito = () => {
    expect(mocks.llamarApi).toHaveBeenCalledTimes(1);
    expect(mocks.llamarApi).toHaveBeenCalledWith(`reservas/${reservaId}/deposito`);
  };

  describe.each(ROLES)("%s", (rol) => {
    beforeEach(() => comoRol(rol));

    it.each<[string, unknown]>([
      ["«La reserva no tiene depósito.»", { message: "La reserva no tiene depósito." }],
      ["«La reserva no existe.»", { message: "La reserva no existe." }],
      ["otro mensaje", { message: "Not Found" }],
      ["sin cuerpo", null],
    ])("404 %s: conserva el mensaje y vuelve a la lista del rol, sin depender del texto", async (_caso, datos) => {
      mocks.llamarApi.mockResolvedValue({ status: 404, datos });
      render(await Pagina(params));

      expect(screen.getByText("No hay depósito de garantía.")).toBeInTheDocument();
      expect(screen.getByText("Esta reserva no tiene un depósito registrado.")).toBeInTheDocument();
      expect(enlaces()).toEqual([LISTA[rol]]);
      sinEnlaceAlDetalle();
      sinDatosDelDeposito();
      unaConsultaAlDeposito();
    });

    it("403: conserva el mensaje, no muestra datos y vuelve a la lista del rol", async () => {
      mocks.llamarApi.mockResolvedValue({ status: 403, datos: { message: "No tienes permiso para consultar este depósito." } });
      render(await Pagina(params));

      expect(screen.getByText("No tienes acceso a este depósito.")).toBeInTheDocument();
      expect(enlaces()).toEqual([LISTA[rol]]);
      sinEnlaceAlDetalle();
      sinDatosDelDeposito();
      unaConsultaAlDeposito();
    });

    it.each(["no-es-un-uuid", "../otra-reserva", "11111111-1111-4111-8111-11111111111"])(
      "identificador inválido (%s): no consulta y vuelve a la lista del rol",
      async (id) => {
        render(await Pagina(paramsCon(id)));

        expect(screen.getByText("Reserva no encontrada.")).toBeInTheDocument();
        expect(enlaces()).toEqual([LISTA[rol]]);
        expect(screen.queryAllByRole("link").some((enlace) => enlace.getAttribute("href")?.includes(id))).toBe(false);
        expect(mocks.llamarApi).not.toHaveBeenCalled();
      },
    );

    it.each([500, 502, 503, 0])("error del servidor o de red (%i): conserva el mensaje y vuelve a la lista del rol", async (status) => {
      mocks.llamarApi.mockResolvedValue({ status, datos: null });
      render(await Pagina(params));

      expect(screen.getByText("No pudimos cargar el depósito.")).toBeInTheDocument();
      expect(screen.getByText("Revisa tu conexión e intenta de nuevo.")).toBeInTheDocument();
      expect(enlaces()).toEqual([LISTA[rol]]);
      sinEnlaceAlDetalle();
      sinDatosDelDeposito();
      unaConsultaAlDeposito();
    });

    it.each<[string, unknown]>([
      ["vacío ({})", {}],
      ["nulo", null],
      ["con estructura inválida", { estado: 7, importeOriginal: "mucho" }],
      ["con importes negativos", { ...deposito, importeOriginal: -1 }],
    ])("200 %s: no muestra datos y usa el regreso de la vista con datos", async (_caso, datos) => {
      mocks.llamarApi.mockResolvedValue({ status: 200, datos });
      render(await Pagina(params));

      expect(screen.getByText("No hay depósito de garantía.")).toBeInTheDocument();
      expect(enlaces()).toEqual([COMO_VISTA[rol]]);
      sinDatosDelDeposito();
      unaConsultaAlDeposito();
    });

    it("con datos: conserva su único regreso", async () => {
      render(await Pagina(params));

      expect(screen.getByText("Importe original")).toBeInTheDocument();
      expect(enlaces()).toEqual([COMO_VISTA[rol]]);
      unaConsultaAlDeposito();
    });

    it("un 401 del endpoint conserva la redirección a /sesion-vencida", async () => {
      mocks.llamarApi.mockResolvedValue({ status: 401, datos: null });
      await expect(Pagina(params)).rejects.toThrow("NEXT_REDIRECT");
      expect(mocks.redirect).toHaveBeenCalledWith("/sesion-vencida");
      unaConsultaAlDeposito();
    });
  });

  it("un rol no admitido ofrece «Ir al inicio» sin consultar el depósito", async () => {
    comoRol("ADMIN");
    render(await Pagina(params));

    expect(screen.getByText("No tienes acceso a este depósito.")).toBeInTheDocument();
    expect(enlaces()).toEqual([["Ir al inicio", "/"]]);
    sinEnlaceAlDetalle();
    expect(mocks.llamarApi).not.toHaveBeenCalled();
  });

  it("sin sesión conserva la redirección y no consulta el depósito", async () => {
    mocks.obtenerUsuarioActual.mockResolvedValue({ estado: "sin-sesion" });
    await expect(Pagina(params)).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.redirect).toHaveBeenCalledWith("/sesion-vencida");
    expect(mocks.llamarApi).not.toHaveBeenCalled();
  });
});
