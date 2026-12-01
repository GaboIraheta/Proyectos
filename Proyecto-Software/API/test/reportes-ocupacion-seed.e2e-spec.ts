import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '@Prisma/services';
import { OcupacionService } from '@Reportes/services';
import { PeriodoReporte } from '@Reportes/utils';
import { crearApp } from './helpers/crear-app.js';

const ejecutar = promisify(execFile);

/**
 * Reporte de ocupación (H24, BE-24.2) contra la base con el seed de DB-24.1.
 *
 * Antes de probar carga el seed (`npm run db:seed`) en la base de DATABASE_URL.
 * Es idempotente y vuelve a fijar las fechas relativas a hoy, así que los
 * números del criterio de aceptación salen exactos aunque la base se haya
 * sembrado otro día. Los datos del seed se quedan en la base, como después de
 * un `npm run db:seed` manual.
 *
 * Pide ULTIMO_MES igual que el frontend. El seed calcula sus días con "hoy" en
 * El Salvador, igual que los reportes: si lo calculara en UTC, entre las 18:00
 * y la medianoche quedaría corrido un día y esta prueba fallaría.
 *
 * Solo se miran los bienes 1 a 5 del seed: en develop el arrendador A tiene
 * además los bienes de otras historias.
 */
describe('Reporte de ocupación con el seed (integración)', () => {
  let app: INestApplication;
  let ocupacion: OcupacionService;
  let arrendadorA = '';
  let arrendadorB = '';

  const bien = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const BIENES_SEED = [1, 2, 3, 4, 5].map(bien);

  /** [bien del seed, disponibles, ocupados, tasa], en el orden del reporte. */
  const delSeed = async (arrendadorId: string) => {
    const { bienes } = await ocupacion.ocupacion(arrendadorId, {
      periodo: PeriodoReporte.ULTIMO_MES,
    });
    return bienes
      .filter((b) => BIENES_SEED.includes(b.bienId))
      .map((b) => [
        BIENES_SEED.indexOf(b.bienId) + 1,
        b.diasDisponibles,
        b.diasOcupados,
        b.tasaOcupacion,
      ]);
  };

  beforeAll(async () => {
    await ejecutar('npm', ['run', 'db:seed'], { env: process.env });

    app = await crearApp();
    ocupacion = app.get(OcupacionService);
    const prisma = app.get(PrismaService);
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

  it('último mes: Bien 4 = 100.0, Bien 1 = 50.0, Bien 3 = 0.0 y Bien 2 sin días disponibles, en ese orden', async () => {
    expect(await delSeed(arrendadorA)).toEqual([
      [4, 30, 30, 100],
      [1, 20, 10, 50],
      [3, 30, 0, 0],
      [2, 0, 0, null],
    ]);
  });

  it('el Bien 5 del arrendador B no aparece para el A', async () => {
    const delA = await delSeed(arrendadorA);
    expect(delA.map(([n]) => n)).not.toContain(5);

    const delB = await delSeed(arrendadorB);
    expect(delB.map(([n]) => n)).toEqual([5]);
  });
});
