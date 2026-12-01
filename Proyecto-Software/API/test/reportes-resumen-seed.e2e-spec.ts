import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '@Prisma/services';
import {
  IngresosService,
  OcupacionService,
  ReportesService,
  ResumenService,
} from '@Reportes/services';
import { PeriodoReporte } from '@Reportes/utils';
import { crearApp } from './helpers/crear-app.js';

const ejecutar = promisify(execFile);

/**
 * Resumen comparativo (H26, BE-26.1) contra la base con el seed.
 *
 * Antes de probar carga el seed (`npm run db:seed`), que es idempotente y
 * vuelve a fijar las fechas relativas a hoy, así que los números de los
 * criterios de aceptación salen exactos aunque la base se haya sembrado otro
 * día. Los datos del seed se quedan en la base.
 *
 * Solo se miran los bienes 1 a 5 del seed: en develop el arrendador A tiene
 * además los bienes de otras historias.
 */
describe('Resumen comparativo con el seed (integración)', () => {
  let app: INestApplication;
  let resumen: ResumenService;
  let arrendadorA = '';
  let arrendadorB = '';

  const bien = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const BIENES_SEED = [1, 2, 3, 4, 5].map(bien);

  /** [bien del seed, ingresos, tasa, promedio, reseñas], en el orden del resumen. */
  const delSeed = async (
    arrendadorId: string,
    periodo: PeriodoReporte = PeriodoReporte.ULTIMO_MES,
  ) => {
    const { bienes } = await resumen.resumen(arrendadorId, { periodo });
    return bienes
      .filter((b) => BIENES_SEED.includes(b.bienId))
      .map((b) => [
        BIENES_SEED.indexOf(b.bienId) + 1,
        b.ingresos,
        b.tasaOcupacion,
        b.calificacionPromedio,
        b.totalResenas,
      ]);
  };

  beforeAll(async () => {
    await ejecutar('npm', ['run', 'db:seed'], { env: process.env });

    app = await crearApp();
    resumen = app.get(ResumenService);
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

  it('último mes: las 4 filas del arrendador A por título, con el Bien 2 sin días disponibles ni calificaciones', async () => {
    expect(await delSeed(arrendadorA)).toEqual([
      [4, 0, 100, 3, 1], // Mesa de sonido
      [3, 0, 0, null, 0], // Proyector 4K
      [1, 250, 50, 4.5, 2], // Salón de eventos
      [2, 0, null, null, 0], // Taladro industrial
    ]);
  });

  it('el Bien 5 del arrendador B no aparece para el A', async () => {
    const delA = await delSeed(arrendadorA);
    expect(delA.map(([n]) => n)).not.toContain(5);

    const delB = await delSeed(arrendadorB);
    expect(delB.map(([n]) => n)).toEqual([5]);
  });

  it.each([PeriodoReporte.ULTIMO_MES, PeriodoReporte.ULTIMO_ANIO])(
    '%s: cada fila coincide con los tres reportes individuales',
    async (periodo) => {
      const solicitud = { periodo };
      const [filas, ingresos, ocupacion, calificaciones] = await Promise.all([
        resumen.resumen(arrendadorA, solicitud),
        app.get(IngresosService).ingresos(arrendadorA, solicitud),
        app.get(OcupacionService).ocupacion(arrendadorA, solicitud),
        app.get(ReportesService).calificaciones(arrendadorA, solicitud),
      ]);

      expect(filas.totalBienes).toBe(ingresos.totalBienes);
      for (const fila of filas.bienes) {
        const calificacion = calificaciones.bienes.find(
          (b) => b.bienId === fila.bienId,
        );
        expect([
          fila.ingresos,
          fila.tasaOcupacion,
          fila.calificacionPromedio,
          fila.totalResenas,
        ]).toEqual([
          ingresos.bienes.find((b) => b.bienId === fila.bienId)?.ingresos,
          ocupacion.bienes.find((b) => b.bienId === fila.bienId)?.tasaOcupacion,
          calificacion?.promedio,
          calificacion?.totalResenas,
        ]);
      }
    },
  );
});
