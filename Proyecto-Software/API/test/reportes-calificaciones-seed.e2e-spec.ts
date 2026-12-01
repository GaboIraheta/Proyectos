import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '@Prisma/services';
import { ReportesService } from '@Reportes/services';
import { PeriodoReporte } from '@Reportes/utils';
import { crearApp } from './helpers/crear-app.js';

const ejecutar = promisify(execFile);

/**
 * Reporte de calificaciones (H25, BE-25.1) contra la base con el seed de
 * DB-25.1, como pide la definición de terminado.
 *
 * Antes de probar carga el seed (`npm run db:seed`) en la base de DATABASE_URL.
 * Es idempotente, y vuelve a fijar las fechas de las reservas relativas al día
 * de hoy, así que los números del criterio de aceptación salen exactos aunque
 * la base se haya sembrado otro día. Los datos del seed se quedan en la base,
 * como después de un `npm run db:seed` manual.
 *
 * Pide ULTIMO_MES y ULTIMO_ANIO igual que el frontend: el seed calcula sus
 * días con "hoy" en El Salvador, igual que los reportes.
 *
 * Solo se miran los bienes 1 a 5 del seed: en develop el arrendador A tiene
 * además los bienes de otras historias.
 */
describe('Reporte de calificaciones con el seed (integración)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let reportes: ReportesService;
  let arrendadorA = '';
  let arrendadorB = '';

  const bien = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const reserva = (n: number) =>
    `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const BIENES_SEED = [1, 2, 3, 4, 5].map(bien);

  /** [bien del seed, promedio, reseñas], en el orden del reporte. */
  const delSeed = async (arrendadorId: string, periodo: PeriodoReporte) => {
    const { bienes } = await reportes.calificaciones(arrendadorId, { periodo });
    return bienes
      .filter((b) => BIENES_SEED.includes(b.bienId))
      .map((b) => [
        BIENES_SEED.indexOf(b.bienId) + 1,
        b.promedio,
        b.totalResenas,
      ]);
  };

  beforeAll(async () => {
    await ejecutar('npm', ['run', 'db:seed'], { env: process.env });

    app = await crearApp();
    prisma = app.get(PrismaService);
    reportes = app.get(ReportesService);

    const usuario = (email: string) =>
      prisma.usuario.findUniqueOrThrow({
        where: { email },
        select: { id: true },
      });
    arrendadorA = (await usuario('arrendador@example.com')).id;
    arrendadorB = (await usuario('arrendador2@example.com')).id;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
  });

  it('último mes: Bien 4 = 3.0 con 1, Bien 1 = 4.5 con 2, Bien 3 y Bien 2 sin calificaciones', async () => {
    // A igual promedio (null) va por título: «Proyector 4K» (3) antes que
    // «Taladro industrial» (2).
    expect(await delSeed(arrendadorA, PeriodoReporte.ULTIMO_MES)).toEqual([
      [4, 3, 1],
      [1, 4.5, 2],
      [3, null, 0],
      [2, null, 0],
    ]);
  });

  it('la reseña de tipo ARRENDADOR de 1 sobre R1 existe y no entra al promedio del Bien 1', async () => {
    const resena = await prisma.resena.findUnique({
      where: { reservaId_tipo: { reservaId: reserva(1), tipo: 'ARRENDADOR' } },
    });
    expect(resena?.puntuacion).toBe(1);

    // Con ella, el promedio del Bien 1 sería (5 + 4 + 1) / 3 = 3.3, no 4.5.
    expect(
      await delSeed(arrendadorA, PeriodoReporte.ULTIMO_MES),
    ).toContainEqual([1, 4.5, 2]);
  });

  it('último año: además el Bien 2 = 5.0 con 1 reseña', async () => {
    expect(
      await delSeed(arrendadorA, PeriodoReporte.ULTIMO_ANIO),
    ).toContainEqual([2, 5, 1]);
  });

  it('el Bien 5 del arrendador B no aparece para el A; el B ve su reseña de 2', async () => {
    const delA = await delSeed(arrendadorA, PeriodoReporte.ULTIMO_ANIO);
    expect(delA.map(([n]) => n)).not.toContain(5);

    expect(await delSeed(arrendadorB, PeriodoReporte.ULTIMO_ANIO)).toEqual([
      [5, 2, 1],
    ]);
  });
});
