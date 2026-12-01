import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { formatDia, hoyEn, ZONA_HORARIA } from '@Bienes/utils';
import { PrismaService } from '@Prisma/services';
import { ReportesRepository } from '@Reportes/repositories';
import type { EstadoReserva } from '@PrismaClient';
import { crearApp } from './helpers/crear-app.js';

/**
 * Reporte de tasa de ocupación por bien (H24, BE-24.2) contra la base real
 * (DATABASE_URL).
 *
 * Reproduce el escenario del seed de DB-24.1 con datos propios (sufijo único),
 * más reservas que cruzan el borde del periodo, bienes inactivos y de otro
 * arrendador. Las fechas se calculan desde hoy en El Salvador. Todo se borra al
 * final.
 */
describe('GET /reportes/ocupacion (e2e)', () => {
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
  const arrendadorA = usuario('ocu_a', 'ARRENDADOR');
  const arrendadorB = usuario('ocu_b', 'ARRENDADOR');
  const sinBienes = usuario('ocu_vacio', 'ARRENDADOR');
  const inquilino = usuario('ocu_inq', 'ARRENDATARIO');
  const usuarios = [arrendadorA, arrendadorB, sinBienes, inquilino];

  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const bienes: Record<string, string> = {};

  const MS_POR_DIA = 24 * 60 * 60 * 1000;
  const hoy = hoyEn(ZONA_HORARIA);
  /** Día `n` días desde hoy (negativo: en el pasado), a medianoche UTC. */
  const dia = (n: number) => new Date(hoy.getTime() + n * MS_POR_DIA);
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
  };

  const reservar = (
    nombre: string,
    desde: number,
    hasta: number,
    estado: EstadoReserva,
  ) =>
    prisma.reserva.create({
      data: {
        bienId: bienes[nombre],
        arrendatarioId: ids[inquilino.email],
        fechaInicio: dia(desde),
        fechaFin: dia(hasta),
        estado,
      },
    });

  const bloquear = (nombre: string, desde: number, hasta: number) =>
    prisma.bloqueoFecha.create({
      data: {
        bienId: bienes[nombre],
        fechaInicio: dia(desde),
        fechaFin: dia(hasta),
      },
    });

  const consultar = (
    query: Record<string, string> = {},
    token: string | null = tokens[arrendadorA.email],
  ) => {
    const peticion = request(app.getHttpServer())
      .get('/api/v1/reportes/ocupacion')
      .query(query);
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion;
  };

  /** [título sin sufijo, disponibles, ocupados, tasa], en el orden de la respuesta. */
  const resumen = (body: {
    bienes: {
      titulo: string;
      diasDisponibles: number;
      diasOcupados: number;
      tasaOcupacion: number | null;
    }[];
  }) =>
    body.bienes.map((b) => [
      b.titulo.replace(` ${sufijo}`, ''),
      b.diasDisponibles,
      b.diasOcupados,
      b.tasaOcupacion,
    ]);

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);
    for (const u of usuarios) await registrarse(u);

    // Escenario de DB-24.1 (último mes = de hoy-29 a hoy).
    await crearBien('Bien 1');
    await reservar('Bien 1', -25, -21, 'FINALIZADA'); // 5 días
    await reservar('Bien 1', -15, -11, 'FINALIZADA'); // 5 días
    await reservar('Bien 1', -9, 0, 'CANCELADA');
    await reservar('Bien 1', -9, -6, 'EN_COLA');
    await reservar('Bien 1', -5, -2, 'RECHAZADA');
    await bloquear('Bien 1', -9, 0); // 10 días bloqueados
    await crearBien('Bien 2');
    await bloquear('Bien 2', -29, 0); // todo el periodo
    await crearBien('Bien 3'); // sin reservas ni bloqueos
    await crearBien('Bien 4');
    await reservar('Bien 4', -29, -12, 'FINALIZADA');
    await reservar('Bien 4', -11, 0, 'EN_CURSO');

    // Reservas que cruzan los bordes del periodo: solo cuentan los días de adentro.
    await crearBien('Cruza');
    await reservar('Cruza', -35, -27, 'CONFIRMADA'); // 3 días adentro
    await reservar('Cruza', 1, 5, 'CONFIRMADA'); // futura, fuera
    // Un decimal: 10 de 30 = 33.3.
    await crearBien('Tercio');
    await reservar('Tercio', -9, 0, 'CONFIRMADA');

    // EN_COLA, RECHAZADA y CANCELADA en días libres: no ocupan.
    await crearBien('Pendientes');
    await reservar('Pendientes', -20, -10, 'EN_COLA');
    await reservar('Pendientes', -15, -5, 'RECHAZADA');
    await reservar('Pendientes', -9, 0, 'CANCELADA');

    // No aparecen para el arrendador A.
    await crearBien('Retirado', arrendadorA, 'INACTIVA');
    await reservar('Retirado', -29, 0, 'CONFIRMADA');
    await crearBien('Bien 5', arrendadorB);
    await reservar('Bien 5', -29, 0, 'CONFIRMADA');
  });

  afterAll(async () => {
    // Si beforeAll falló a medias, `prisma` y los ids pueden no existir: no hay
    // que filtrar por una columna UUID con '' ni tapar el error original.
    try {
      if (prisma) {
        const todos = Object.values(ids).filter(Boolean);
        if (todos.length > 0) {
          const deLosBienes = { bien: { arrendadorId: { in: todos } } };
          await prisma.reserva.deleteMany({ where: deLosBienes });
          await prisma.bloqueoFecha.deleteMany({ where: deLosBienes });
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
    it('devuelve días y tasa de cada bien, de mayor a menor y con los null al final', async () => {
      const res = await consultar().expect(200);

      expect(res.body).toMatchObject({
        periodo: { desde: formatDia(dia(-29)), hasta: formatDia(hoy) },
        totalBienes: 7,
      });
      expect(resumen(res.body)).toEqual([
        ['Bien 4', 30, 30, 100],
        ['Bien 1', 20, 10, 50],
        ['Tercio', 30, 10, 33.3],
        ['Cruza', 30, 3, 10],
        ['Bien 3', 30, 0, 0],
        ['Pendientes', 30, 0, 0],
        ['Bien 2', 0, 0, null],
      ]);
    });

    it('cada bien trae solo id, título, días y tasa', async () => {
      const res = await consultar().expect(200);
      const bien4 = res.body.bienes.find(
        (b: { bienId: string }) => b.bienId === bienes['Bien 4'],
      );
      expect(bien4).toEqual({
        bienId: bienes['Bien 4'],
        titulo: titulo('Bien 4'),
        diasDisponibles: 30,
        diasOcupados: 30,
        tasaOcupacion: 100,
      });
    });

    it('no incluye bienes INACTIVA ni de otro arrendador', async () => {
      const res = await consultar().expect(200);
      const enRespuesta = res.body.bienes.map(
        (b: { bienId: string }) => b.bienId,
      );
      expect(enRespuesta).not.toContain(bienes['Retirado']);
      expect(enRespuesta).not.toContain(bienes['Bien 5']);
    });
  });

  describe('otros periodos', () => {
    it('con un RANGO de un día cuenta solo ese día', async () => {
      const res = await consultar({
        periodo: 'RANGO',
        desde: formatDia(dia(-29)),
        hasta: formatDia(dia(-29)),
      }).expect(200);

      // Hace 29 días: Bien 4 y Cruza tienen reserva, Bien 2 está bloqueado.
      expect(resumen(res.body)).toEqual([
        ['Bien 4', 1, 1, 100],
        ['Cruza', 1, 1, 100],
        ['Bien 1', 1, 0, 0],
        ['Bien 3', 1, 0, 0],
        ['Pendientes', 1, 0, 0],
        ['Tercio', 1, 0, 0],
        ['Bien 2', 0, 0, null],
      ]);
    });

    it('en los últimos 3 meses los días ocupados de Cruza suben con la parte que antes quedaba fuera', async () => {
      const res = await consultar({ periodo: 'ULTIMOS_3_MESES' }).expect(200);
      // De hoy-35 a hoy-27 son 9 días, todos dentro de los 90.
      expect(resumen(res.body)).toContainEqual(['Cruza', 90, 9, 10]);
    });
  });

  describe('arrendador B y arrendador sin bienes', () => {
    it('el repositorio no devuelve días de un bien ajeno aunque se pida su id', async () => {
      const { reservas, bloqueos } = await app
        .get(ReportesRepository)
        .intervalosDeOcupacion(
          ids[arrendadorA.email],
          [bienes['Bien 5']],
          formatDia(dia(-29)),
          formatDia(hoy),
        );
      expect(reservas).toEqual([]);
      expect(bloqueos).toEqual([]);
    });

    it('el arrendador B solo ve su bien', async () => {
      const res = await consultar({}, tokens[arrendadorB.email]).expect(200);
      expect(resumen(res.body)).toEqual([['Bien 5', 30, 30, 100]]);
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
        'un rango sin desde',
        { hasta: '2026-01-01' },
        'Completa las fechas del rango.',
      ],
      [
        'una fecha que no existe',
        { desde: '2026-02-30', hasta: '2026-03-05' },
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

    it('no acepta un arrendadorId en la query', async () => {
      await consultar({ arrendadorId: ids[arrendadorB.email] }).expect(400);
    });
  });
});
