import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { formatDia, hoyEn, ZONA_HORARIA } from '@Bienes/utils';
import { PrismaService } from '@Prisma/services';
import type { EstadoReserva, TipoResena } from '@PrismaClient';
import { crearApp } from './helpers/crear-app.js';

/**
 * Reporte de calificaciones por bien (H25, BE-25.1) contra la base real
 * (DATABASE_URL).
 *
 * Reproduce los escenarios del seed de DB-25.1 con datos propios (sufijo
 * único), más bordes del periodo, redondeo y reseñas que no deben contar. Las
 * fechas se calculan desde hoy en El Salvador. Todo se borra al final.
 */
describe('GET /reportes/calificaciones (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';
  const usuario = (prefijo: string, rol: string) => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const arrendadorA = usuario('cal_a', 'ARRENDADOR');
  const arrendadorB = usuario('cal_b', 'ARRENDADOR');
  const sinBienes = usuario('cal_vacio', 'ARRENDADOR');
  const inquilino = usuario('cal_inq', 'ARRENDATARIO');
  const usuarios = [arrendadorA, arrendadorB, sinBienes, inquilino];

  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const bienes: Record<string, string> = {};

  const MS_POR_DIA = 24 * 60 * 60 * 1000;
  const hoy = hoyEn(ZONA_HORARIA);
  /** Día `n` días antes de hoy, a medianoche UTC (para columnas DATE). */
  const haceDias = (n: number) => new Date(hoy.getTime() - n * MS_POR_DIA);
  const titulo = (nombre: string) => `${nombre} ${sufijo}`;

  const registrarse = async (datos: ReturnType<typeof usuario>) => {
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(datos)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: datos.email, password: datos.password })
      .expect(200);
    tokens[datos.email] = login.body.accessToken;
    ids[datos.email] = login.body.user.id;
  };

  const crearBien = async (
    nombre: string,
    dueno = arrendadorA,
    estado: 'ACTIVA' | 'INACTIVA' = 'ACTIVA',
  ) => {
    const bien = await prisma.bien.create({
      data: {
        arrendadorId: ids[dueno.email],
        tipo: 'PROPIEDAD',
        categoria: 'Casa',
        titulo: titulo(nombre),
        descripcion: 'Bien de prueba e2e',
        precio: 50,
        unidadCobro: 'DIA',
        departamento: 'San Salvador',
        municipio: 'San Salvador',
        estado,
      },
    });
    bienes[nombre] = bien.id;
    return bien.id;
  };

  /**
   * Una reserva del bien, de `inicio` a `fin` días atrás, con sus reseñas.
   * Las reservas de un mismo bien no deben solaparse: la base lo impide para
   * las que ocupan días.
   */
  const reservaConResenas = async (
    nombreBien: string,
    inicio: number,
    fin: number,
    resenas: [TipoResena, number][],
    estado: EstadoReserva = 'FINALIZADA',
  ) => {
    const reserva = await prisma.reserva.create({
      data: {
        bienId: bienes[nombreBien],
        arrendatarioId: ids[inquilino.email],
        fechaInicio: haceDias(inicio),
        fechaFin: haceDias(fin),
        estado,
        finalizadaEn: estado === 'FINALIZADA' ? haceDias(fin) : null,
      },
    });
    for (const [tipo, puntuacion] of resenas) {
      await prisma.resena.create({
        data: {
          reservaId: reserva.id,
          autorId: ids[inquilino.email],
          tipo,
          puntuacion,
        },
      });
    }
  };

  const consultar = (
    query: Record<string, string> = {},
    token: string | null = tokens[arrendadorA.email],
  ) => {
    const peticion = request(app.getHttpServer())
      .get('/api/v1/reportes/calificaciones')
      .query(query);
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion;
  };

  /** Lo que importa de cada bien, sin el sufijo, en el orden de la respuesta. */
  const resumen = (body: {
    bienes: { titulo: string; promedio: number | null; totalResenas: number }[];
  }) =>
    body.bienes.map((b) => [
      b.titulo.replace(` ${sufijo}`, ''),
      b.promedio,
      b.totalResenas,
    ]);

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);
    for (const u of usuarios) await registrarse(u);

    // Escenario del seed (DB-25.1), para el arrendador A.
    await crearBien('Bien 1');
    await crearBien('Bien 2');
    await crearBien('Bien 3');
    await crearBien('Bien 4');
    // R1 y R2: Bien 1 = 4.5 con 2. La reseña ARRENDADOR de 1 no cuenta.
    await reservaConResenas('Bien 1', 27, 25, [
      ['BIEN', 5],
      ['ARRENDADOR', 1],
    ]);
    await reservaConResenas('Bien 1', 17, 15, [['BIEN', 4]]);
    // Bien 4 = 3.0 con 1. La reseña ARRENDATARIO no cuenta.
    await reservaConResenas('Bien 4', 29, 12, [
      ['BIEN', 3],
      ['ARRENDATARIO', 5],
    ]);
    // Rentas del periodo sin reseña de tipo BIEN: no suman reseñas.
    await reservaConResenas('Bien 4', 8, 6, [['ARRENDADOR', 1]]);
    await reservaConResenas('Bien 3', 20, 18, []);
    // R4: Bien 2 termina hace 100 días: fuera del último mes, dentro del año.
    await reservaConResenas('Bien 2', 102, 100, [['BIEN', 5]]);
    // Bien 3: una reseña BIEN de una renta que todavía no está FINALIZADA.
    await reservaConResenas('Bien 3', 2, 0, [['BIEN', 1]], 'EN_CURSO');

    // Bordes del último mes (de hoy-29 a hoy).
    await crearBien('Bordes');
    await reservaConResenas('Bordes', 32, 30, [['BIEN', 1]]); // un día antes: no
    await reservaConResenas('Bordes', 29, 29, [['BIEN', 4]]); // primer día: sí
    await reservaConResenas('Bordes', 1, 0, [['BIEN', 2]]); // hoy: sí

    // Redondeo a un decimal: (5 + 5 + 4) / 3 = 4.67 → 4.7.
    await crearBien('Redondeo');
    await reservaConResenas('Redondeo', 20, 19, [['BIEN', 5]]);
    await reservaConResenas('Redondeo', 10, 9, [['BIEN', 5]]);
    await reservaConResenas('Redondeo', 5, 4, [['BIEN', 4]]);

    // Un bien INACTIVA con reseñas no aparece.
    await crearBien('Retirado', arrendadorA, 'INACTIVA');
    await reservaConResenas('Retirado', 10, 8, [['BIEN', 1]]);

    // R5: Bien 5 es del arrendador B y no aparece para el A.
    await crearBien('Bien 5', arrendadorB);
    await reservaConResenas('Bien 5', 10, 8, [['BIEN', 2]]);
  });

  afterAll(async () => {
    // Si beforeAll falló a medias, `prisma` y los ids pueden no existir: no hay
    // que filtrar por una columna UUID con '' ni tapar el error original.
    try {
      if (prisma) {
        const todos = Object.values(ids).filter(Boolean);
        if (todos.length > 0) {
          const deLosBienes = { bien: { arrendadorId: { in: todos } } };
          await prisma.resena.deleteMany({
            where: { reserva: deLosBienes },
          });
          await prisma.reserva.deleteMany({ where: deLosBienes });
          await prisma.bien.deleteMany({
            where: { arrendadorId: { in: todos } },
          });
        }
        await prisma.usuario.deleteMany({
          where: { email: { in: usuarios.map((u) => u.email) } },
        });
      }
    } finally {
      await app?.close();
    }
  });

  describe('último mes (por defecto)', () => {
    it('devuelve promedio y reseñas de cada bien, en el orden del reporte', async () => {
      const res = await consultar().expect(200);

      expect(res.body).toMatchObject({
        periodo: {
          desde: formatDia(haceDias(29)),
          hasta: formatDia(hoy),
        },
        escalaMaxima: 5,
        totalBienes: 6,
      });
      // De menor a mayor; a igual promedio por título; sin calificaciones al final.
      expect(resumen(res.body)).toEqual([
        ['Bien 4', 3, 1],
        ['Bordes', 3, 2],
        ['Bien 1', 4.5, 2],
        ['Redondeo', 4.7, 3],
        ['Bien 2', null, 0],
        ['Bien 3', null, 0],
      ]);
    });

    it('cada bien trae solo id, título, promedio y número de reseñas', async () => {
      const res = await consultar().expect(200);
      const bien1 = res.body.bienes.find(
        (b: { bienId: string }) => b.bienId === bienes['Bien 1'],
      );
      expect(bien1).toEqual({
        bienId: bienes['Bien 1'],
        titulo: titulo('Bien 1'),
        promedio: 4.5,
        totalResenas: 2,
      });
    });

    it('no incluye bienes INACTIVA ni de otro arrendador', async () => {
      const res = await consultar().expect(200);
      const idsEnRespuesta = res.body.bienes.map(
        (b: { bienId: string }) => b.bienId,
      );
      expect(idsEnRespuesta).not.toContain(bienes['Retirado']);
      expect(idsEnRespuesta).not.toContain(bienes['Bien 5']);
    });
  });

  describe('otros periodos', () => {
    it('en el último año el Bien 2 cuenta su reseña de hace 100 días', async () => {
      const res = await consultar({ periodo: 'ULTIMO_ANIO' }).expect(200);

      expect(resumen(res.body)).toContainEqual(['Bien 2', 5, 1]);
      // El borde de hace 30 días ya entra: (1 + 4 + 2) / 3 = 2.3.
      expect(resumen(res.body)).toContainEqual(['Bordes', 2.3, 3]);
      expect(res.body.periodo.desde).toBe(formatDia(haceDias(364)));
    });

    it('con RANGO usa las fechas pedidas, inclusivas', async () => {
      const res = await consultar({
        periodo: 'RANGO',
        desde: formatDia(haceDias(30)),
        hasta: formatDia(haceDias(29)),
      }).expect(200);

      // Solo las reservas de Bordes que terminan hace 30 y 29 días: (1 + 4) / 2.
      expect(resumen(res.body)).toContainEqual(['Bordes', 2.5, 2]);
      expect(resumen(res.body)).toContainEqual(['Bien 1', null, 0]);
    });

    it('ignora desde y hasta si el periodo no es RANGO', async () => {
      const res = await consultar({
        periodo: 'ULTIMO_MES',
        desde: 'basura',
        hasta: '2000-01-01',
      }).expect(200);
      expect(res.body.periodo.hasta).toBe(formatDia(hoy));
    });
  });

  describe('arrendador B y arrendador sin bienes', () => {
    it('el arrendador B solo ve su bien', async () => {
      const res = await consultar({}, tokens[arrendadorB.email]).expect(200);
      expect(resumen(res.body)).toEqual([['Bien 5', 2, 1]]);
    });

    it('un arrendador sin bienes recibe una lista vacía', async () => {
      const res = await consultar({}, tokens[sinBienes.email]).expect(200);
      expect(res.body).toMatchObject({ totalBienes: 0, bienes: [] });
    });
  });

  describe('acceso y validación', () => {
    it('401 sin sesión', async () => {
      await consultar({}, null).expect(401);
    });

    it('403 para un arrendatario', async () => {
      await consultar({}, tokens[inquilino.email]).expect(403);
    });

    it.each([
      [
        'un rango de 366 días',
        { desde: '2026-01-01', hasta: '2027-01-01' },
        'El rango no puede ser mayor a 365 días.',
      ],
      [
        'un rango sin hasta',
        { desde: '2026-01-01' },
        'Completa las fechas del rango.',
      ],
      [
        'una fecha con otro formato',
        { desde: '01/01/2026', hasta: '2026-01-05' },
        'Usa el formato AAAA-MM-DD.',
      ],
      [
        'fechas invertidas',
        { desde: '2026-01-05', hasta: '2026-01-01' },
        'La fecha final no puede ser anterior a la inicial.',
      ],
    ])('400 con %s', async (_caso, fechas, mensaje) => {
      const res = await consultar({ periodo: 'RANGO', ...fechas }).expect(400);
      expect(res.body.message).toBe(mensaje);
    });

    it('acepta un rango de exactamente 365 días', async () => {
      await consultar({
        periodo: 'RANGO',
        desde: '2026-01-01',
        hasta: '2026-12-31',
      }).expect(200);
    });

    it('no acepta un arrendadorId en la query', async () => {
      await consultar({ arrendadorId: ids[arrendadorB.email] }).expect(400);
    });
  });
});
