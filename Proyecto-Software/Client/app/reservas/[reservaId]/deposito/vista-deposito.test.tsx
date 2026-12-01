import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { VistaDeposito } from "./vista-deposito";
import type { Deposito } from "@/lib/deposito-consulta";

const base: Deposito = {
  estado: "PENDIENTE",
  importeOriginal: 40,
  importeRetenido: 0,
  importeLiberado: 0,
  resolucionAutomatica: false,
};

describe("H12. Consultar el estado y detalle del depósito · vista de solo lectura (FE-12.1)", () => {
  it("AC3: presenta pendiente sin inventar fecha límite", () => {
    render(<VistaDeposito deposito={base} reservaId="r1" rol="ARRENDATARIO" />);
    expect(
      screen.getByText("El depósito aún está pendiente de resolución"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/tiene hasta/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Volver a mis reservas" }),
    ).toHaveAttribute("href", "/reservas");
  });
  it("AC2: presenta resuelto, importes y justificación", () => {
    render(
      <VistaDeposito
        reservaId="r1"
        rol="ARRENDATARIO"
        deposito={{
          ...base,
          estado: "PARCIALMENTE_RETENIDO",
          importeRetenido: 15,
          importeLiberado: 25,
          justificacion: "Daños",
          fechaResolucion: "2026-11-01T12:00:00Z",
        }}
      />,
    );
    expect(screen.getByText("Parcialmente retenido")).toBeInTheDocument();
    expect(screen.getByText("Daños")).toBeInTheDocument();
    expect(screen.getByText("$15.00")).toBeInTheDocument();
    expect(screen.getByText("$25.00")).toBeInTheDocument();
    expect(screen.getByText("Fecha de resolución")).toBeInTheDocument();
  });
  it("AC4: informa liberación automática", () => {
    render(
      <VistaDeposito
        reservaId="r1"
        rol="ARRENDATARIO"
        deposito={{
          ...base,
          estado: "LIBERADO",
          importeLiberado: 40,
          resolucionAutomatica: true,
        }}
      />,
    );
    expect(
      screen.getByText("Liberado automáticamente por vencimiento del plazo"),
    ).toBeInTheDocument();
  });
  it("presenta vacío cuando no hay depósito", () => {
    render(<VistaDeposito reservaId="r1" rol="ARRENDATARIO" deposito={null} />);
    expect(
      screen.getByText("No hay depósito de garantía."),
    ).toBeInTheDocument();
  });
});

describe("H12. Consultar el estado y detalle del depósito · vista según el rol (AF-192)", () => {
  const RESERVA = "10000000-0000-4000-8000-000000000001";

  it("el arrendador ve «Depósito de garantía», su aviso de pendiente y vuelve al detalle", () => {
    render(<VistaDeposito deposito={base} reservaId={RESERVA} rol="ARRENDADOR" />);

    expect(screen.getByRole("heading", { name: "Depósito de garantía" })).toBeInTheDocument();
    expect(screen.queryByText("Mi depósito de garantía")).not.toBeInTheDocument();
    expect(screen.getByText("Aún no resuelves este depósito.")).toBeInTheDocument();
    expect(screen.queryByText("El arrendador aún no ha resuelto el depósito.")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Volver al detalle de la reserva" })).toHaveAttribute(
      "href",
      `/reservas/${RESERVA}`,
    );
    expect(screen.queryByRole("link", { name: "Volver a mis reservas" })).not.toBeInTheDocument();
  });

  it("el arrendatario conserva sus textos y su regreso a «Mis reservas»", () => {
    render(<VistaDeposito deposito={base} reservaId={RESERVA} rol="ARRENDATARIO" />);

    expect(screen.getByRole("heading", { name: "Mi depósito de garantía" })).toBeInTheDocument();
    expect(screen.getByText("El arrendador aún no ha resuelto el depósito.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Volver a mis reservas" })).toHaveAttribute("href", "/reservas");
  });

  it.each([
    ["RETENIDO", "Retenido", 50, 50, 0],
    ["LIBERADO", "Liberado", 60, 0, 60],
    ["PARCIALMENTE_RETENIDO", "Parcialmente retenido", 25, 15, 10],
  ] as const)("muestra al arrendador un depósito %s con sus importes", (estado, texto, original, retenido, liberado) => {
    render(
      <VistaDeposito
        reservaId={RESERVA}
        rol="ARRENDADOR"
        deposito={{ ...base, estado, importeOriginal: original, importeRetenido: retenido, importeLiberado: liberado }}
      />,
    );

    expect(screen.getByText(texto)).toBeInTheDocument();
    const fila = (titulo: string) => screen.getByText(titulo).closest("div")!;
    expect(fila("Importe original")).toHaveTextContent(`$${original.toFixed(2)}`);
    expect(fila("Importe retenido")).toHaveTextContent(`$${retenido.toFixed(2)}`);
    expect(fila("Importe liberado")).toHaveTextContent(`$${liberado.toFixed(2)}`);
    expect(screen.queryByText("El depósito aún está pendiente de resolución")).not.toBeInTheDocument();
  });

  it.each(["ARRENDADOR", "ARRENDATARIO"] as const)(
    "para el %s es solo de lectura: sin botones ni enlaces para resolver, liberar o retener",
    (rol) => {
      render(<VistaDeposito deposito={base} reservaId={RESERVA} rol={rol} />);

      expect(screen.queryAllByRole("button")).toHaveLength(0);
      expect(screen.queryByRole("form")).not.toBeInTheDocument();
      expect(screen.queryByText(/resolver|liberar|retener/i)).not.toBeInTheDocument();
      expect(screen.getAllByRole("link")).toHaveLength(1);
      expect(screen.queryByRole("link", { name: /resolver/i })).not.toBeInTheDocument();
    },
  );
});

describe("H12. Consultar el estado y detalle del depósito · regreso sin datos válidos (AF-203)", () => {
  const RESERVA = "10000000-0000-4000-8000-000000000001";

  it.each([
    ["ARRENDATARIO", "Volver a mis reservas", "/reservas"],
    ["ARRENDADOR", "Volver al detalle de la reserva", `/reservas/${RESERVA}`],
  ] as const)("para el %s, sin depósito válido usa el mismo regreso que la vista con datos", (rol, texto, href) => {
    render(<VistaDeposito deposito={null} reservaId={RESERVA} rol={rol} />);

    expect(screen.getByText("No hay depósito de garantía.")).toBeInTheDocument();
    const enlaces = screen.getAllByRole("link");
    expect(enlaces).toHaveLength(1);
    expect(enlaces[0]).toHaveTextContent(texto);
    expect(enlaces[0]).toHaveAttribute("href", href);
    expect(screen.queryByText("Importe original")).not.toBeInTheDocument();
  });
});
