import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { esEstadoReserva, listarReservasMias } from "./servidor";

// Forma real de `GET /reservas/mias` (`ReservaResponseDto.from` del backend):
// el bien y el arrendador vienen en cada reserva.
const reserva = {
  id: "r1",
  bienId: "b1",
  arrendatarioId: "u1",
  fechaInicio: "2026-11-24",
  fechaFin: "2026-11-25",
  estado: "CONFIRMADA",
  motivoResolucion: null,
  creadaEn: "2026-11-01T00:00:00.000Z",
  procesadaEn: null,
  bien: { id: "b1", titulo: "Salón", fotoPrincipalUrl: "/uploads/a.jpg", precio: 50, unidadCobro: "DIA" },
  arrendatario: { id: "u1", nombreUsuario: "demo" },
  arrendador: { id: "a1", nombreUsuario: "mariana" },
};

function json(cuerpo: unknown, status = 200) {
  return new Response(JSON.stringify(cuerpo), { status });
}

beforeEach(() => vi.stubEnv("API_URL", "http://api.test/api/v1"));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("listarReservasMias", () => {
  // Adaptada en AF-202: antes exigía 2 llamadas (listado + detalle del bien).
  it("envía el token y el filtro, y toma los datos del bien del propio listado", async () => {
    const fetchMock = vi.fn(async (url: URL) =>
      url.pathname.endsWith("/reservas/mias") ? json([reserva, { ...reserva, id: "r2" }]) : json({}, 500),
    );
    vi.stubGlobal("fetch", fetchMock);

    const resultado = await listarReservasMias("tok", "CONFIRMADA");

    const [primera, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(primera.toString()).toBe("http://api.test/api/v1/reservas/mias?estado=CONFIRMADA");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    // Solo el listado: el bien ya viene en cada reserva.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(resultado).toMatchObject({
      ok: true,
      reservas: [
        { id: "r1", titulo: "Salón", foto: "/uploads/a.jpg", arrendador: "mariana" },
        { id: "r2", titulo: "Salón" },
      ],
    });
  });

  // Adaptada en AF-202: antes simulaba un 404 del detalle del bien.
  it("muestra la reserva aunque el listado no traiga los datos del bien", async () => {
    const sinBien: Record<string, unknown> = { ...reserva };
    delete sinBien.bien;
    delete sinBien.arrendador;
    const fetchMock = vi.fn(async (url: URL) =>
      url.pathname.endsWith("/reservas/mias") ? json([sinBien]) : json({}, 404),
    );
    vi.stubGlobal("fetch", fetchMock);
    const resultado = await listarReservasMias("tok");
    expect(resultado).toMatchObject({ ok: true, reservas: [{ id: "r1", titulo: null, foto: null, arrendador: null }] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("H9 (AF-184): conserva el pago que adjunta el backend y descarta uno ausente o con forma inválida", async () => {
    const exitoso = { id: "pago-exitoso", estado: "SIMULADO_EXITOSO", total: 150 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL) =>
        url.pathname.endsWith("/reservas/mias")
          ? json([
              { ...reserva, id: "r1", estado: "FINALIZADA", pago: exitoso },
              { ...reserva, id: "r2", estado: "CANCELADA", pago: { id: "pago-rechazado", estado: "SIMULADO_RECHAZADO", total: "200.00" } },
              { ...reserva, id: "r3", pago: null },
              { ...reserva, id: "r4" },
              { ...reserva, id: "r5", pago: { id: "pago-raro", estado: "PAGADO", total: 10 } },
            ])
          : json({ titulo: "Salón" }),
      ),
    );

    const resultado = await listarReservasMias("tok");

    expect(resultado).toMatchObject({
      ok: true,
      reservas: [
        { id: "r1", pago: exitoso },
        { id: "r2", pago: { id: "pago-rechazado", estado: "SIMULADO_RECHAZADO", total: 200 } },
        { id: "r3", pago: null },
        { id: "r4", pago: null },
        { id: "r5", pago: null },
      ],
    });
  });

  it("propaga el 401 y los fallos de red", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({}, 401)));
    expect(await listarReservasMias("tok")).toEqual({ ok: false, status: 401 });

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("red"))));
    expect(await listarReservasMias("tok")).toEqual({ ok: false, status: 502 });
  });
});

describe("tiempo límite", () => {
  const sinRespuesta = () => Promise.reject(new DOMException("tiempo agotado", "TimeoutError"));

  it("responde 502 si el listado no contesta a tiempo", async () => {
    vi.stubGlobal("fetch", vi.fn(sinRespuesta));
    expect(await listarReservasMias("tok")).toEqual({ ok: false, status: 502 });
  });

  // Adaptada en AF-202: antes el detalle del bien podía agotar el tiempo y la
  // reserva se mostraba sin sus datos. Ahora ninguna otra llamada interviene.
  it("muestra la reserva con sus datos aunque cualquier otra llamada no contestara a tiempo", async () => {
    const fetchMock = vi.fn(async (url: URL) =>
      url.pathname.endsWith("/reservas/mias") ? json([reserva]) : sinRespuesta(),
    );
    vi.stubGlobal("fetch", fetchMock);
    const resultado = await listarReservasMias("tok");
    expect(resultado).toMatchObject({ ok: true, reservas: [{ titulo: "Salón", foto: "/uploads/a.jpg", arrendador: "mariana" }] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("esEstadoReserva", () => {
  it("acepta solo los estados del backend", () => {
    expect(esEstadoReserva("EN_COLA")).toBe(true);
    expect(esEstadoReserva("PAGADA")).toBe(false);
  });
});

describe("H6. Mis reservas sin consultas redundantes de bienes (AF-202)", () => {
  /** Reserva con el bien y el arrendador tal como los adjunta `GET /reservas/mias`. */
  const conBien = (n: number, bien: number, extra: Record<string, unknown> = {}) => ({
    ...reserva,
    id: `r${n}`,
    bienId: `b${bien}`,
    bien: { id: `b${bien}`, titulo: `Bien ${bien}`, fotoPrincipalUrl: `/uploads/bien-${bien}.jpg`, precio: 10, unidadCobro: "DIA" },
    arrendador: { id: `a${bien}`, nombreUsuario: `arrendador${bien}` },
    ...extra,
  });

  // `GET /bienes/:id` responde con otros datos (o falla): si el listado lo
  // consultara, los resultados o el conteo de llamadas lo delatarían.
  function backend(reservas: unknown[], detalleDelBien: () => Response = () => json({ titulo: "Título de /bienes", fotos: [{ url: "/uploads/otro.jpg" }], arrendador: { nombreUsuario: "otro" } })) {
    const fetchMock = vi.fn(async (url: URL) => (url.pathname.endsWith("/reservas/mias") ? json(reservas) : detalleDelBien()));
    vi.stubGlobal("fetch", fetchMock);
    return {
      fetchMock,
      rutas: () => fetchMock.mock.calls.map(([url]) => (url as unknown as URL).pathname),
    };
  }

  it("hace una sola llamada al backend y ninguna a /bienes/:id", async () => {
    const { fetchMock, rutas } = backend([conBien(1, 1), conBien(2, 2), conBien(3, 1)]);
    await listarReservasMias("tok");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rutas()).toEqual(["/api/v1/reservas/mias"]);
    expect(rutas().some((ruta) => ruta.includes("/bienes/"))).toBe(false);
  });

  it("toma título, foto y arrendador del listado, no del detalle público del bien", async () => {
    backend([conBien(1, 7)]);
    expect(await listarReservasMias("tok")).toEqual({
      ok: true,
      reservas: [
        expect.objectContaining({ id: "r1", bienId: "b7", titulo: "Bien 7", foto: "/uploads/bien-7.jpg", arrendador: "arrendador7", pago: null }),
      ],
    });
  });

  it("con varias reservas del mismo bien, cada una lleva sus datos sin consultas extra", async () => {
    const { fetchMock } = backend([conBien(1, 3), conBien(2, 3), conBien(3, 3)]);
    const resultado = await listarReservasMias("tok");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(resultado.ok && resultado.reservas.map((r) => [r.id, r.titulo, r.foto, r.arrendador])).toEqual([
      ["r1", "Bien 3", "/uploads/bien-3.jpg", "arrendador3"],
      ["r2", "Bien 3", "/uploads/bien-3.jpg", "arrendador3"],
      ["r3", "Bien 3", "/uploads/bien-3.jpg", "arrendador3"],
    ]);
  });

  it("con reservas de bienes distintos, conserva el orden del listado y no mezcla los datos", async () => {
    backend([conBien(1, 4), conBien(2, 1), conBien(3, 9)]);
    const resultado = await listarReservasMias("tok");
    expect(resultado.ok && resultado.reservas.map((r) => [r.id, r.titulo, r.arrendador])).toEqual([
      ["r1", "Bien 4", "arrendador4"],
      ["r2", "Bien 1", "arrendador1"],
      ["r3", "Bien 9", "arrendador9"],
    ]);
  });

  it("sin reservas devuelve una lista vacía con una sola llamada", async () => {
    const { fetchMock } = backend([]);
    expect(await listarReservasMias("tok")).toEqual({ ok: true, reservas: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("con una reserva hace una sola llamada", async () => {
    const { fetchMock } = backend([conBien(1, 1)]);
    const resultado = await listarReservasMias("tok", "RECHAZADA");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(resultado).toMatchObject({ ok: true, reservas: [{ titulo: "Bien 1" }] });
  });

  it("simulado: 50 reservas de 20 bienes distintos se resuelven con una sola llamada", async () => {
    const reservas = Array.from({ length: 50 }, (_, i) => conBien(i + 1, (i % 20) + 1));
    const { fetchMock } = backend(reservas);
    const resultado = await listarReservasMias("tok");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(resultado.ok && resultado.reservas).toHaveLength(50);
    expect(resultado.ok && new Set(resultado.reservas.map((r) => r.bienId)).size).toBe(20);
    expect(resultado.ok && resultado.reservas.every((r, i) => r.titulo === `Bien ${(i % 20) + 1}` && r.arrendador === `arrendador${(i % 20) + 1}`)).toBe(true);
  });

  it("un bien sin foto principal (fotoPrincipalUrl: null) se muestra sin foto", async () => {
    backend([conBien(1, 1, { bien: { id: "b1", titulo: "Bien 1", fotoPrincipalUrl: null, precio: 10, unidadCobro: "DIA" } })]);
    expect(await listarReservasMias("tok")).toMatchObject({ ok: true, reservas: [{ titulo: "Bien 1", foto: null, arrendador: "arrendador1" }] });
  });

  it.each<[string, Record<string, unknown>]>([
    ["sin bien ni arrendador", { bien: undefined, arrendador: undefined }],
    ["con bien y arrendador nulos", { bien: null, arrendador: null }],
    ["con bien y arrendador que no son objetos", { bien: "Salón", arrendador: 7 }],
    ["con tipos inválidos", { bien: { titulo: 5, fotoPrincipalUrl: 3 }, arrendador: { nombreUsuario: false } }],
    ["con campos vacíos", { bien: { titulo: "", fotoPrincipalUrl: "" }, arrendador: { nombreUsuario: "" } }],
    ["con campos solo de espacios", { bien: { titulo: "   ", fotoPrincipalUrl: "  " }, arrendador: { nombreUsuario: " " } }],
  ])("%s: la reserva se muestra igual, sin esos datos", async (_caso, datos) => {
    const { fetchMock } = backend([conBien(1, 1, datos)]);
    const resultado = await listarReservasMias("tok");
    expect(resultado).toMatchObject({ ok: true, reservas: [{ id: "r1", estado: "CONFIRMADA", titulo: null, foto: null, arrendador: null }] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("con datos parcialmente válidos conserva los campos válidos", async () => {
    backend([
      conBien(1, 1, { bien: { titulo: "Bien 1", fotoPrincipalUrl: 42 }, arrendador: null }),
      conBien(2, 2, { bien: { titulo: 0, fotoPrincipalUrl: "/uploads/bien-2.jpg" }, arrendador: { nombreUsuario: "arrendador2" } }),
    ]);
    expect(await listarReservasMias("tok")).toMatchObject({
      ok: true,
      reservas: [
        { id: "r1", titulo: "Bien 1", foto: null, arrendador: null },
        { id: "r2", titulo: null, foto: "/uploads/bien-2.jpg", arrendador: "arrendador2" },
      ],
    });
  });

  it("muestra los datos de la reserva aunque el bien esté INACTIVA o su arrendador desactivado (el detalle público respondería 404)", async () => {
    // El listado no trae el estado del bien: es la misma forma que para un bien activo.
    const { fetchMock } = backend([conBien(1, 5)], () => json({ message: "La publicación ya no está disponible." }, 404));
    expect(await listarReservasMias("tok")).toMatchObject({
      ok: true,
      reservas: [{ titulo: "Bien 5", foto: "/uploads/bien-5.jpg", arrendador: "arrendador5" }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("conserva el pago de AF-184 junto a los datos del bien del listado", async () => {
    const exitoso = { id: "pago-1", estado: "SIMULADO_EXITOSO", total: 80 };
    backend([conBien(1, 2, { estado: "FINALIZADA", pago: exitoso })]);
    expect(await listarReservasMias("tok")).toMatchObject({
      ok: true,
      reservas: [{ estado: "FINALIZADA", titulo: "Bien 2", arrendador: "arrendador2", pago: exitoso }],
    });
  });

  it("la vista no expone los objetos crudos bien y arrendador del listado", async () => {
    backend([conBien(1, 1)]);
    const resultado = await listarReservasMias("tok");
    expect(resultado.ok && resultado.reservas[0]).not.toHaveProperty("bien");
    expect(resultado.ok && typeof resultado.reservas[0].arrendador).toBe("string");
  });
});
