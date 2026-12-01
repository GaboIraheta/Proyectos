import { describe, expect, it } from "vitest";
import { leerResumen } from "../devoluciones";

const detalle = {
  estado: "FINALIZADA",
  fechaInicio: "2026-11-24",
  fechaFin: "2026-11-25",
  bien: { titulo: "Cámara" },
};

describe("leerResumen: cierreAutomatico", () => {
  it.each([true, false])("conserva el valor %s que informa el API", (valor) => {
    expect(leerResumen({ ...detalle, cierreAutomatico: valor }, "r1")?.cierreAutomatico).toBe(valor);
  });

  it("queda undefined si el API no envía el campo", () => {
    expect(leerResumen(detalle, "r1")?.cierreAutomatico).toBeUndefined();
  });
});
