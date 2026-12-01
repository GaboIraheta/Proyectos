import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { accionDeReserva, accionesDeReserva, codigoReserva, ESTADO_VISUAL, formatearFechas, textoDias, textoMotivo } from "./formato";
import { hrefConversacion } from "./detalle";
import { ESTADOS_RESERVA, type EstadoReserva, type PagoReserva } from "./tipos";

describe("formatearFechas", () => {
  it("cuenta el día de inicio y el de fin", () => {
    expect(formatearFechas("2026-11-24", "2026-11-25")).toBe("24/11/2026 → 25/11/2026 · 2 días");
    expect(formatearFechas("2026-11-28", "2026-11-30")).toContain("3 días");
  });

  it("usa singular para un solo día", () => {
    expect(formatearFechas("2026-11-24", "2026-11-24")).toBe("24/11/2026 → 24/11/2026 · 1 día");
  });

  it("cruza el cambio de mes", () => {
    expect(formatearFechas("2026-11-30", "2026-12-02")).toContain("3 días");
  });
});

describe("textoMotivo", () => {
  it("traduce los motivos conocidos", () => {
    expect(textoMotivo("FECHAS_NO_DISPONIBLES")).toBe("Motivo: fechas no disponibles");
  });
  it("devuelve null sin motivo y legibiliza los desconocidos", () => {
    expect(textoMotivo(null)).toBeNull();
    expect(textoMotivo("OTRO_MOTIVO")).toBe("Motivo: otro motivo");
  });
});

describe("estados", () => {
  it("cada estado tiene insignia y los seis son distintos en texto", () => {
    const textos = ESTADOS_RESERVA.map((estado) => ESTADO_VISUAL[estado].texto);
    expect(new Set(textos).size).toBe(6);
  });

  it("elige la acción según el estado", () => {
    expect(accionDeReserva("CONFIRMADA", "x").texto).toBe("Pagar ahora");
    expect(accionDeReserva("EN_CURSO", "x").texto).toBe("Coordinar entrega");
    expect(accionDeReserva("FINALIZADA", "x").texto).toBe("Calificar");
    expect(accionDeReserva("RECHAZADA", "x").texto).toBe("Ver detalle");
  });
});

describe("H9. Consultar el comprobante de un pago realizado · acciones de la tarjeta (AF-184, CP-49 y CP-51)", () => {
  // Ids distintos a propósito: el comprobante va por el id del pago, nunca por el de la reserva.
  const RESERVA = "10000000-0000-4000-8000-000000000001";
  const exitoso: PagoReserva = { id: "pago-exitoso-1", estado: "SIMULADO_EXITOSO", total: 150 };
  const rechazado: PagoReserva = { id: "pago-rechazado-3", estado: "SIMULADO_RECHAZADO", total: 200 };
  const pendiente: PagoReserva = { id: "pago-pendiente-9", estado: "PENDIENTE", total: 80 };
  const tarjeta = (estado: EstadoReserva, pago: PagoReserva | null, titulo: string | null = "Salón de eventos") =>
    accionesDeReserva({ id: RESERVA, estado, titulo, pago });
  const textos = (acciones: ReturnType<typeof accionesDeReserva>) => acciones.map((accion) => accion.texto);

  it("FINALIZADA con pago exitoso: conserva Calificar y Ver depósito, y agrega Ver detalle y Ver comprobante", () => {
    const acciones = tarjeta("FINALIZADA", exitoso);
    expect(acciones).toEqual([
      { clave: "principal", texto: "Calificar", href: `/reservas/${RESERVA}/calificar`, destacada: true, etiqueta: undefined },
      { clave: "deposito", texto: "Ver depósito", href: `/reservas/${RESERVA}/deposito`, destacada: false },
      { clave: "detalle", texto: "Ver detalle", href: `/reservas/${RESERVA}`, destacada: false, etiqueta: "Ver detalle de Salón de eventos" },
      {
        clave: "comprobante",
        texto: "Ver comprobante",
        href: "/pagos/pago-exitoso-1/comprobante",
        destacada: false,
        etiqueta: "Ver comprobante de Salón de eventos",
      },
    ]);
  });

  it("el enlace al comprobante usa el id del pago y no el de la reserva", () => {
    const comprobante = tarjeta("FINALIZADA", exitoso).find((accion) => accion.clave === "comprobante");
    expect(comprobante?.href).toBe(`/pagos/${exitoso.id}/comprobante`);
    expect(comprobante?.href).not.toContain(RESERVA);
  });

  it("CONFIRMADA con pago exitoso: no ofrece Pagar ahora, pero sí el detalle y el comprobante", () => {
    expect(textos(tarjeta("CONFIRMADA", exitoso))).toEqual(["Ver detalle", "Ver comprobante"]);
  });

  it("CONFIRMADA sin pago, con pago pendiente o rechazado: Pagar ahora y Ver detalle, sin comprobante", () => {
    for (const pago of [null, pendiente, rechazado]) {
      expect(textos(tarjeta("CONFIRMADA", pago))).toEqual(["Pagar ahora", "Ver detalle"]);
    }
  });

  it("EN_CURSO con pago exitoso: conserva Coordinar entrega y Ver depósito, y agrega el detalle y el comprobante", () => {
    expect(textos(tarjeta("EN_CURSO", exitoso))).toEqual(["Coordinar entrega", "Ver depósito", "Ver detalle", "Ver comprobante"]);
  });

  it("CANCELADA con pago rechazado: un solo Ver detalle y ningún comprobante", () => {
    const acciones = tarjeta("CANCELADA", rechazado);
    expect(acciones).toEqual([
      { clave: "detalle", texto: "Ver detalle", href: `/reservas/${RESERVA}`, destacada: false, etiqueta: "Ver detalle de Salón de eventos" },
    ]);
  });

  it.each<[EstadoReserva, string[]]>([
    ["EN_COLA", ["Ver detalle"]],
    ["CONFIRMADA", ["Pagar ahora", "Ver detalle"]],
    ["EN_CURSO", ["Coordinar entrega", "Ver depósito", "Ver detalle"]],
    ["FINALIZADA", ["Calificar", "Ver depósito", "Ver detalle"]],
    ["RECHAZADA", ["Ver detalle"]],
    ["CANCELADA", ["Ver detalle"]],
  ])("sin pago, %s conserva sus acciones y muestra Ver detalle una sola vez", (estado, esperadas) => {
    const acciones = tarjeta(estado, null);
    expect(textos(acciones)).toEqual(esperadas);
    expect(acciones.filter((accion) => accion.href === `/reservas/${RESERVA}`)).toHaveLength(1);
    expect(new Set(acciones.map((accion) => accion.clave)).size).toBe(acciones.length);
  });

  it.each(ESTADOS_RESERVA)("%s: Ver comprobante aparece solo con un pago exitoso", (estado) => {
    expect(textos(tarjeta(estado, exitoso))).toContain("Ver comprobante");
    for (const pago of [null, pendiente, rechazado]) {
      expect(textos(tarjeta(estado, pago))).not.toContain("Ver comprobante");
    }
  });

  it("sin título del bien no inventa el nombre accesible", () => {
    const acciones = tarjeta("FINALIZADA", exitoso, null);
    expect(acciones.find((accion) => accion.clave === "detalle")?.etiqueta).toBeUndefined();
    expect(acciones.find((accion) => accion.clave === "comprobante")?.etiqueta).toBeUndefined();
  });
});

describe("textoDias y codigoReserva", () => {
  it("usa el singular con un solo día", () => {
    expect(textoDias(1)).toBe("1 día");
    expect(textoDias(2)).toBe("2 días");
  });

  it("el código usa el final del id y distingue reservas con el mismo inicio", () => {
    const a = codigoReserva("a0000000-0000-4000-8000-000000000007");
    const b = codigoReserva("a0000000-0000-4000-8000-000000000009");
    expect(a).toBe("RSV-00000007");
    expect(b).toBe("RSV-00000009");
    expect(codigoReserva("5a3f2c10-8d4e-4b1a-9c7e-1f2a3b4c5d6e")).toBe("RSV-3B4C5D6E");
  });
});

describe("H14. Coordinar la entrega mediante la conversación de la reserva · enlace desde Mis reservas (AF-201)", () => {
  // Ids distintos a propósito: la coordinación va por el id de la reserva, nunca por el del pago ni el del bien.
  const RESERVA = "10000000-0000-4000-8000-000000000006";
  const BIEN = "30000000-0000-4000-8000-000000000006";
  const exitoso: PagoReserva = { id: "20000000-0000-4000-8000-0000000000a6", estado: "SIMULADO_EXITOSO", total: 120 };
  const tarjeta = (estado: EstadoReserva, pago: PagoReserva | null) =>
    accionesDeReserva({ id: RESERVA, estado, titulo: "Salón de eventos", pago });

  it("«Coordinar entrega» lleva a la conversación de la reserva y no a /entrega", () => {
    const accion = accionDeReserva("EN_CURSO", RESERVA);
    expect(accion).toEqual({ texto: "Coordinar entrega", href: `/reservas/${RESERVA}/conversacion`, destacada: false });
    expect(accion.href).not.toContain("/entrega");
  });

  it("usa el id de la reserva, no el del pago ni el del bien", () => {
    const coordinar = tarjeta("EN_CURSO", exitoso).find((accion) => accion.texto === "Coordinar entrega");
    expect(coordinar?.href).toBe(`/reservas/${RESERVA}/conversacion`);
    expect(coordinar?.href).not.toContain(exitoso.id);
    expect(coordinar?.href).not.toContain(BIEN);
  });

  it("la tarjeta y el detalle de la reserva enlazan la misma ruta de coordinación", () => {
    expect(accionDeReserva("EN_CURSO", RESERVA).href).toBe(hrefConversacion(RESERVA));
  });

  it.each<[string, PagoReserva | null, [string, string][]]>([
    [
      "sin pago",
      null,
      [
        ["Coordinar entrega", `/reservas/${RESERVA}/conversacion`],
        ["Ver depósito", `/reservas/${RESERVA}/deposito`],
        ["Ver detalle", `/reservas/${RESERVA}`],
      ],
    ],
    [
      "con pago exitoso",
      exitoso,
      [
        ["Coordinar entrega", `/reservas/${RESERVA}/conversacion`],
        ["Ver depósito", `/reservas/${RESERVA}/deposito`],
        ["Ver detalle", `/reservas/${RESERVA}`],
        ["Ver comprobante", `/pagos/${exitoso.id}/comprobante`],
      ],
    ],
  ])("EN_CURSO %s conserva sus acciones, su orden y su estilo", (_caso, pago, esperadas) => {
    const acciones = tarjeta("EN_CURSO", pago);
    expect(acciones.map((accion) => [accion.texto, accion.href])).toEqual(esperadas);
    expect(acciones[0]).toMatchObject({ clave: "principal", destacada: false, etiqueta: undefined });
  });

  it.each<[EstadoReserva, string]>([
    ["CONFIRMADA", `/reservas/${RESERVA}/pago`],
    ["FINALIZADA", `/reservas/${RESERVA}/calificar`],
    ["EN_COLA", `/reservas/${RESERVA}`],
    ["RECHAZADA", `/reservas/${RESERVA}`],
    ["CANCELADA", `/reservas/${RESERVA}`],
  ])("%s conserva su acción principal", (estado, href) => {
    expect(accionDeReserva(estado, RESERVA).href).toBe(href);
  });

  // Resuelve un href contra las carpetas del App Router: un segmento literal o, si no existe, uno dinámico ([param]).
  function existeLaRuta(href: string) {
    let carpeta = join(process.cwd(), "app");
    for (const segmento of href.split("/").filter(Boolean)) {
      const literal = join(carpeta, segmento);
      if (existsSync(literal)) {
        carpeta = literal;
        continue;
      }
      const dinamica = readdirSync(carpeta, { withFileTypes: true }).find(
        (entrada) => entrada.isDirectory() && /^\[[^.\]]+\]$/.test(entrada.name),
      );
      if (!dinamica) return false;
      carpeta = join(carpeta, dinamica.name);
    }
    return existsSync(join(carpeta, "page.tsx"));
  }

  it("la ruta de prueba detecta una página inexistente", () => {
    expect(existeLaRuta(`/reservas/${RESERVA}/entrega`)).toBe(false);
    expect(existeLaRuta(`/reservas/${RESERVA}/conversacion`)).toBe(true);
  });

  it.each(ESTADOS_RESERVA)("%s: todas las acciones de la tarjeta llevan a una página existente", (estado) => {
    for (const pago of [null, exitoso]) {
      for (const accion of tarjeta(estado, pago)) {
        expect(existeLaRuta(accion.href), `${accion.texto} → ${accion.href}`).toBe(true);
      }
    }
  });
});
