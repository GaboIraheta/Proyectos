import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProveedorDePeriodo } from "@/components/reportes/periodo-compartido";
import { SeccionResumen, type ResumenResponse } from "@/components/reportes/seccion-resumen";
import type { PeriodoAplicado } from "@/lib/periodo-reporte";

vi.mock("@/lib/reportes/sesion-vencida", () => ({ irASesionVencida: vi.fn() }));

const fetchFalso = vi.fn();

const RESPUESTA: ResumenResponse = {
  periodo: { desde: "2026-10-17", hasta: "2026-11-15" },
  escalaMaxima: 5,
  totalBienes: 4,
  bienes: [
    { bienId: "1", titulo: "Mesa de sonido", ingresos: 0, tasaOcupacion: 100, calificacionPromedio: 3, totalResenas: 1 },
    { bienId: "2", titulo: "Proyector 4K", ingresos: 0, tasaOcupacion: 0, calificacionPromedio: null, totalResenas: 0 },
    { bienId: "3", titulo: "Salón de eventos", ingresos: 1250, tasaOcupacion: 75.6, calificacionPromedio: 4.5, totalResenas: 12 },
    { bienId: "4", titulo: "Taladro industrial", ingresos: 96, tasaOcupacion: null, calificacionPromedio: null, totalResenas: 0 },
  ],
};

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), { status });

function montar(periodo: PeriodoAplicado = { periodo: "ULTIMO_MES" }) {
  const vista = (p: PeriodoAplicado) => (
    <ProveedorDePeriodo periodo={p}>
      <SeccionResumen />
    </ProveedorDePeriodo>
  );
  const resultado = render(vista(periodo));
  return { ...resultado, cambiarPeriodo: (p: PeriodoAplicado) => resultado.rerender(vista(p)) };
}

const filas = () => within(screen.getByRole("table")).getAllByRole("row").slice(1);
const celdas = (fila: HTMLElement) => within(fila).getAllByRole("cell").map((c) => c.textContent);
const encabezados = () => screen.getAllByRole("columnheader").map((encabezado) => encabezado.textContent);
const filaDe = (titulo: string) => screen.getByRole("cell", { name: titulo }).closest("tr")!;

beforeEach(() => vi.stubGlobal("fetch", fetchFalso));
afterEach(() => {
  vi.unstubAllGlobals();
  fetchFalso.mockReset();
});

describe("H26. Resumen comparativo de desempeño · SeccionResumen", () => {
  // AF-191 (DEF-12): antes esta prueba exigía cuatro columnas, con las reseñas dentro
  // de la calificación («4.5 / 5 (12 reseñas)») y ocultas sin calificaciones, mientras
  // el CSV traía una quinta columna «Reseñas». Ese era el defecto: ahora son cinco.
  it("AC1: consulta el resumen con el periodo compartido y muestra una fila por bien con las cinco columnas", async () => {
    fetchFalso.mockResolvedValue(json(RESPUESTA));
    montar({ periodo: "RANGO", desde: "2026-10-17", hasta: "2026-11-15" });

    await screen.findByText("Mesa de sonido");
    expect(String(fetchFalso.mock.calls[0][0])).toBe(
      "/api/reportes/resumen?periodo=RANGO&desde=2026-10-17&hasta=2026-11-15",
    );
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    expect(encabezados()).toEqual(["Bien", "Ingresos", "Tasa de ocupación", "Calificación promedio", "Reseñas"]);
    expect(filas()).toHaveLength(4);
    expect(celdas(filas()[0])).toEqual(["Mesa de sonido", "$0.00", "100.0 %", "3.0 / 5", "1 reseña"]);
    expect(celdas(filas()[2])).toEqual(["Salón de eventos", "$1,250.00", "75.6 %", "4.5 / 5", "12 reseñas"]);
  });

  it("AC1: muestra el periodo una sola vez y no tiene otro selector de periodo", async () => {
    fetchFalso.mockResolvedValue(json(RESPUESTA));
    montar();
    expect(await screen.findByText("Periodo: 2026-10-17 a 2026-11-15")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("AC1: muestra los valores nulos como «Sin días disponibles» y «Sin calificaciones»", async () => {
    fetchFalso.mockResolvedValue(json(RESPUESTA));
    montar();
    await screen.findByText("Taladro industrial");

    expect(celdas(filas()[1])).toEqual(["Proyector 4K", "$0.00", "0.0 %", "Sin calificaciones", "0 reseñas"]);
    expect(celdas(filas()[3])).toEqual(["Taladro industrial", "$96.00", "Sin días disponibles", "Sin calificaciones", "0 reseñas"]);
  });

  it("AC5: con un error conserva la última tabla exitosa y muestra el mensaje encima", async () => {
    fetchFalso.mockResolvedValueOnce(json(RESPUESTA));
    const { cambiarPeriodo } = montar();
    await screen.findByText("Mesa de sonido");

    fetchFalso.mockResolvedValueOnce(
      json({ message: "El rango no puede ser mayor a 365 días." }, 400),
    );
    cambiarPeriodo({ periodo: "RANGO", desde: "2025-01-01", hasta: "2026-11-15" });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "El rango no puede ser mayor a 365 días.",
    );
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(filas()).toHaveLength(4);
    expect(screen.getByText("Salón de eventos")).toBeInTheDocument();
  });

  it("con red o 500 conserva la tabla, avisa y permite reintentar", async () => {
    fetchFalso.mockResolvedValueOnce(json(RESPUESTA));
    const { cambiarPeriodo } = montar();
    await screen.findByText("Mesa de sonido");

    fetchFalso.mockRejectedValueOnce(new TypeError("fetch failed"));
    cambiarPeriodo({ periodo: "ULTIMO_ANIO" });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No pudimos cargar el reporte. Intenta de nuevo.",
    );
    expect(screen.getByText("Mesa de sonido")).toBeInTheDocument();

    fetchFalso.mockResolvedValueOnce(json({ ...RESPUESTA, bienes: [RESPUESTA.bienes[2]] }));
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await vi.waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(filas()).toHaveLength(1);
  });

  it("sin bienes muestra «Aún no tienes bienes publicados.»", async () => {
    fetchFalso.mockResolvedValue(json({ ...RESPUESTA, totalBienes: 0, bienes: [] }));
    montar();
    expect(await screen.findByText("Aún no tienes bienes publicados.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("AC7: con 403 muestra «No tienes acceso a este panel.»", async () => {
    fetchFalso.mockResolvedValue(json({ message: "Forbidden" }, 403));
    montar();
    expect(await screen.findByRole("alert")).toHaveTextContent("No tienes acceso a este panel.");
  });

  it("mientras carga un periodo nuevo atenúa la tabla anterior", async () => {
    fetchFalso.mockResolvedValueOnce(json(RESPUESTA));
    const { cambiarPeriodo } = montar();
    await screen.findByText("Mesa de sonido");

    fetchFalso.mockReturnValueOnce(new Promise(() => {}));
    cambiarPeriodo({ periodo: "ULTIMOS_3_MESES" });

    expect(await screen.findByText("Actualizando el reporte…")).toBeInTheDocument();
    expect(screen.getByRole("table").closest("[aria-busy]")).toHaveAttribute("aria-busy", "true");
  });
});

/**
 * Contrato del CSV que arma el backend (`src/reportes/utils/resumen-csv.ts`, BE-26.2):
 * cinco columnas en este orden, números con punto decimal (ingresos con dos
 * decimales; tasa y promedio con uno) y las reseñas como entero. El frontend no
 * genera el CSV: estas pruebas fijan que la tabla presenta lo mismo.
 */
const ENCABEZADO_CSV = ["Bien", "Ingresos (USD)", "Tasa de ocupación (%)", "Calificación promedio", "Reseñas"];
type FilaResumen = ResumenResponse["bienes"][number];
const filaCsv = (bien: FilaResumen) => [
  bien.titulo,
  bien.ingresos.toFixed(2),
  bien.tasaOcupacion === null ? "Sin días disponibles" : bien.tasaOcupacion.toFixed(1),
  bien.calificacionPromedio === null ? "Sin calificaciones" : bien.calificacionPromedio.toFixed(1),
  String(bien.totalResenas),
];
/** Quita solo el formato de presentación de la tabla (moneda, «%», «/ 5», «reseñas»). */
const comoCsv = (celda: string, columna: number) =>
  [
    celda,
    celda.replace(/[$,]/g, ""),
    celda.replace(/ %$/, ""),
    celda.replace(/ \/ \d+$/, ""),
    celda.replace(/ reseñas?$/, ""),
  ][columna];
/** La tabla nombra las columnas sin la unidad que el CSV agrega porque sus valores no la llevan. */
const sinUnidad = (columna: string) => columna.replace(/ \((USD|%)\)$/, "");

describe("H26. Resumen comparativo de desempeño · reseñas y columnas del CSV (AF-191)", () => {
  it("H26-AC3: la tabla tiene las cinco columnas del CSV, en el mismo orden", async () => {
    fetchFalso.mockResolvedValue(json(RESPUESTA));
    montar();
    await screen.findByText("Mesa de sonido");

    expect(encabezados()).toEqual(ENCABEZADO_CSV.map(sinUnidad));
    for (const fila of filas()) expect(celdas(fila)).toHaveLength(ENCABEZADO_CSV.length);
  });

  it("H26-AC1: cada bien muestra su propio número de reseñas: varias, una o ninguna", async () => {
    fetchFalso.mockResolvedValue(json(RESPUESTA));
    montar();
    await screen.findByText("Mesa de sonido");

    expect(celdas(filaDe("Salón de eventos"))[4]).toBe("12 reseñas");
    expect(celdas(filaDe("Mesa de sonido"))[4]).toBe("1 reseña");
    expect(celdas(filaDe("Proyector 4K"))[4]).toBe("0 reseñas");
    expect(celdas(filaDe("Taladro industrial"))[4]).toBe("0 reseñas");
  });

  it("H26-AC1: sin reseñas, «Sin calificaciones» y «0 reseñas» van en celdas separadas, sin un promedio de 0", async () => {
    fetchFalso.mockResolvedValue(json(RESPUESTA));
    montar();
    await screen.findByText("Proyector 4K");

    const [, , , promedio, resenas] = celdas(filaDe("Proyector 4K"));
    expect(promedio).toBe("Sin calificaciones");
    expect(resenas).toBe("0 reseñas");
    expect(screen.queryByText(/^0\.0 \/ 5/)).not.toBeInTheDocument();
  });

  it("H26-AC1: la celda de la calificación ya no repite el número de reseñas", async () => {
    fetchFalso.mockResolvedValue(json(RESPUESTA));
    montar();
    await screen.findByText("Mesa de sonido");

    for (const fila of filas()) expect(celdas(fila)[3]).not.toMatch(/reseña/);
  });

  it("H26-AC3: cada fila presenta los mismos valores que su fila del CSV, solo con otro formato", async () => {
    fetchFalso.mockResolvedValue(json(RESPUESTA));
    montar();
    await screen.findByText("Mesa de sonido");

    filas().forEach((fila, i) => {
      expect(celdas(fila).map((celda, columna) => comoCsv(celda ?? "", columna))).toEqual(filaCsv(RESPUESTA.bienes[i]));
    });
  });

  it("al cambiar el periodo vuelve a consultar y muestra las reseñas del periodo nuevo", async () => {
    fetchFalso.mockResolvedValueOnce(json(RESPUESTA));
    const { cambiarPeriodo } = montar();
    await screen.findByText("Mesa de sonido");
    expect(celdas(filaDe("Proyector 4K")).slice(3)).toEqual(["Sin calificaciones", "0 reseñas"]);

    const anio = RESPUESTA.bienes.map((bien) =>
      bien.bienId === "2" ? { ...bien, calificacionPromedio: 5, totalResenas: 1 } : bien,
    );
    fetchFalso.mockResolvedValueOnce(json({ ...RESPUESTA, bienes: anio }));
    cambiarPeriodo({ periodo: "ULTIMO_ANIO" });

    await vi.waitFor(() => expect(celdas(filaDe("Proyector 4K")).slice(3)).toEqual(["5.0 / 5", "1 reseña"]));
    expect(String(fetchFalso.mock.calls[1][0])).toBe("/api/reportes/resumen?periodo=ULTIMO_ANIO");
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });
});
