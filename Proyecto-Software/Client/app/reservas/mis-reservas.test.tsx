import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MisReservas } from "./mis-reservas";

vi.mock("@/app/actions/auth", () => ({ cerrarSesion: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/reservas" }));

const base = {
  bienId: "b1",
  arrendatarioId: "u1",
  fechaInicio: "2026-11-20",
  fechaFin: "2026-11-22",
  motivoResolucion: null,
  creadaEn: "2026-11-01T00:00:00.000Z",
  procesadaEn: null,
  titulo: "Salón de eventos",
  foto: null,
  arrendador: "mariana",
};

function json(cuerpo: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(cuerpo), { status }));
}

afterEach(() => vi.unstubAllGlobals());

describe("MisReservas", () => {
  it("muestra los estados con su motivo y la acción de cada uno", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        json([
          { ...base, id: "1", estado: "CONFIRMADA" },
          { ...base, id: "2", estado: "RECHAZADA", motivoResolucion: "FECHAS_NO_DISPONIBLES" },
          { ...base, id: "3", estado: "CANCELADA" },
        ]),
      ),
    );
    render(<MisReservas />);

    expect(await screen.findByText("3 reservas")).toBeInTheDocument();
    expect(screen.getByText("Confirmada")).toBeInTheDocument();
    expect(screen.getByText("Rechazada")).toBeInTheDocument();
    expect(screen.getByText("Cancelada")).toBeInTheDocument();
    expect(screen.getByText("Motivo: fechas no disponibles")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Pagar ahora" })).toHaveAttribute("href", "/reservas/1/pago");
  });

  it("filtra por estado consultando la API", async () => {
    const fetchMock = vi.fn(() => json([]));
    vi.stubGlobal("fetch", fetchMock);
    render(<MisReservas />);
    await screen.findByText("Aún no tienes solicitudes");

    await userEvent.click(screen.getByRole("tab", { name: "Rechazadas" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/reservas/mias?estado=RECHAZADA",
        expect.anything(),
      ),
    );
    expect(await screen.findByText("No hay reservas con este estado")).toBeInTheDocument();
  });

  it("muestra el estado de carga mientras espera", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    render(<MisReservas />);
    expect(screen.getByRole("status", { name: "Cargando reservas" })).toBeInTheDocument();
  });

  it("muestra el error y permite reintentar", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => json({}, 502))
      .mockImplementation(() => json([{ ...base, id: "1", estado: "EN_COLA" }]));
    vi.stubGlobal("fetch", fetchMock);
    render(<MisReservas />);

    await userEvent.click(await screen.findByRole("button", { name: "Reintentar" }));

    expect(await screen.findByText("1 reserva")).toBeInTheDocument();
  });

  it("ante un 401 ofrece iniciar sesión de nuevo", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json({}, 401)));
    render(<MisReservas />);
    expect(await screen.findByText("Tu sesión venció")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Iniciar sesión" })).toBeInTheDocument();
  });
});

describe("H9. Consultar el comprobante de un pago realizado · acceso desde Mis reservas (AF-184, CP-49 y CP-51)", () => {
  // Como R1, R5 y R3 del seed: el id del pago es distinto del de la reserva.
  const r1 = {
    ...base,
    id: "10000000-0000-4000-8000-000000000001",
    estado: "FINALIZADA",
    pago: { id: "20000000-0000-4000-8000-0000000000a1", estado: "SIMULADO_EXITOSO", total: 150 },
  };
  const r5 = {
    ...base,
    id: "10000000-0000-4000-8000-000000000005",
    titulo: "Casa de playa",
    estado: "CONFIRMADA",
    pago: { id: "20000000-0000-4000-8000-0000000000a5", estado: "SIMULADO_EXITOSO", total: 500 },
  };
  const r3 = {
    ...base,
    id: "10000000-0000-4000-8000-000000000003",
    titulo: "Cámara réflex",
    estado: "CANCELADA",
    pago: { id: "20000000-0000-4000-8000-0000000000a3", estado: "SIMULADO_RECHAZADO", total: 200 },
  };

  const tarjetaDe = (titulo: string) => screen.getByRole("heading", { name: titulo }).closest("article")!;

  it("una reserva finalizada pagada abre su detalle y su comprobante, y conserva Calificar y Ver depósito", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json([r1])));
    render(<MisReservas />);
    await screen.findByText("1 reserva");

    expect(screen.getByRole("link", { name: "Ver comprobante de Salón de eventos" })).toHaveAttribute(
      "href",
      `/pagos/${r1.pago.id}/comprobante`,
    );
    expect(screen.getByRole("link", { name: "Ver detalle de Salón de eventos" })).toHaveAttribute("href", `/reservas/${r1.id}`);
    expect(screen.getByRole("link", { name: "Calificar" })).toHaveAttribute("href", `/reservas/${r1.id}/calificar`);
    expect(screen.getByRole("link", { name: "Ver depósito" })).toHaveAttribute("href", `/reservas/${r1.id}/deposito`);
  });

  it("una reserva confirmada ya pagada no ofrece Pagar ahora y sí el comprobante", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json([r5])));
    render(<MisReservas />);
    await screen.findByText("1 reserva");

    expect(screen.queryByRole("link", { name: "Pagar ahora" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver detalle de Casa de playa" })).toHaveAttribute("href", `/reservas/${r5.id}`);
    expect(screen.getByRole("link", { name: "Ver comprobante de Casa de playa" })).toHaveAttribute(
      "href",
      `/pagos/${r5.pago.id}/comprobante`,
    );
  });

  it("una reserva sin pago exitoso no muestra un enlace al comprobante", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => json([r3, { ...base, id: "sin-pago", titulo: "Proyector", estado: "CONFIRMADA", pago: null }])),
    );
    render(<MisReservas />);
    await screen.findByText("2 reservas");

    expect(screen.queryByRole("link", { name: /Ver comprobante/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver detalle de Cámara réflex" })).toHaveAttribute("href", `/reservas/${r3.id}`);
    expect(screen.getByRole("link", { name: "Pagar ahora" })).toHaveAttribute("href", "/reservas/sin-pago/pago");
  });

  it("cada tarjeta tiene un solo Ver detalle y sus enlaces no se mezclan entre reservas", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json([r1, r5, r3])));
    render(<MisReservas />);
    await screen.findByText("3 reservas");

    for (const reserva of [r1, r5, r3]) {
      const tarjeta = within(tarjetaDe(reserva.titulo));
      const detalles = tarjeta.getAllByRole("link", { name: /^Ver detalle/ });
      expect(detalles).toHaveLength(1);
      expect(detalles[0]).toHaveAttribute("href", `/reservas/${reserva.id}`);
    }
    expect(within(tarjetaDe("Casa de playa")).getByRole("link", { name: /Ver comprobante/ })).toHaveAttribute(
      "href",
      `/pagos/${r5.pago.id}/comprobante`,
    );
    expect(within(tarjetaDe("Cámara réflex")).queryByRole("link", { name: /Ver comprobante/ })).not.toBeInTheDocument();
  });
});

describe("H14. Coordinar la entrega mediante la conversación de la reserva · enlace desde Mis reservas (AF-201)", () => {
  // El id de la reserva, el del bien y el del pago son distintos a propósito.
  const enCurso = {
    ...base,
    id: "10000000-0000-4000-8000-000000000006",
    bienId: "30000000-0000-4000-8000-000000000006",
    titulo: "Salón de eventos",
    estado: "EN_CURSO",
    pago: { id: "20000000-0000-4000-8000-0000000000a6", estado: "SIMULADO_EXITOSO", total: 120 },
  };
  const otraEnCurso = {
    ...base,
    id: "10000000-0000-4000-8000-000000000007",
    bienId: "30000000-0000-4000-8000-000000000007",
    titulo: "Proyector",
    estado: "EN_CURSO",
    pago: null,
  };
  const tarjetaDe = (titulo: string) => screen.getByRole("heading", { name: titulo }).closest("article")!;

  it("«Coordinar entrega» abre la conversación de la reserva", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json([enCurso])));
    render(<MisReservas />);
    await screen.findByText("1 reserva");

    const coordinar = screen.getByRole("link", { name: "Coordinar entrega" });
    expect(coordinar).toHaveAttribute("href", `/reservas/${enCurso.id}/conversacion`);
    expect(coordinar.getAttribute("href")).not.toContain("/entrega");
  });

  it("cada tarjeta en curso enlaza su propia reserva y conserva sus demás acciones en orden", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json([enCurso, otraEnCurso])));
    render(<MisReservas />);
    await screen.findByText("2 reservas");

    const enlaces = (titulo: string) =>
      within(tarjetaDe(titulo))
        .getAllByRole("link")
        .map((enlace) => [enlace.textContent, enlace.getAttribute("href")]);

    expect(enlaces("Salón de eventos")).toEqual([
      ["Coordinar entrega", `/reservas/${enCurso.id}/conversacion`],
      ["Ver depósito", `/reservas/${enCurso.id}/deposito`],
      ["Ver detalle", `/reservas/${enCurso.id}`],
      ["Ver comprobante", `/pagos/${enCurso.pago.id}/comprobante`],
    ]);
    expect(enlaces("Proyector")).toEqual([
      ["Coordinar entrega", `/reservas/${otraEnCurso.id}/conversacion`],
      ["Ver depósito", `/reservas/${otraEnCurso.id}/deposito`],
      ["Ver detalle", `/reservas/${otraEnCurso.id}`],
    ]);
  });
});
