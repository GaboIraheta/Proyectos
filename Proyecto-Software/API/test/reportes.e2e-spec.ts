import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { crearApp } from './helpers/crear-app.js';
import { PrismaService } from '@Prisma/services';
import { ReportesService } from '@Reportes/services';

/**
 * Base de los reportes del arrendador contra la base real (DATABASE_URL).
 *
 * Crea dos arrendadores y un arrendatario con sufijo único, y tres bienes del
 * primero (uno inactivo) más uno del segundo; lo borra todo al final.
 */
describe('Reportes: periodo y acceso (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let reportes: ReportesService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';

  const usuario = (prefijo: string, rol: 'ARRENDADOR' | 'ARRENDATARIO') => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const arrendador = usuario('rep_dueno', 'ARRENDADOR');
  const otroArrendador = usuario('rep_otro', 'ARRENDADOR');
  const arrendatario = usuario('rep_inq', 'ARRENDATARIO');

  let tokenArrendador = '';
  let tokenArrendatario = '';
  let arrendadorId = '';
  let otroArrendadorId = '';
  let arrendatarioId = '';

  const MS_POR_DIA = 24 * 60 * 60 * 1000;
  const texto = (fecha: Date) => fecha.toISOString().slice(0, 10);
  /** El día de hoy en El Salvador, a medianoche UTC. */
  const hoy = () =>
    new Date(
      `${new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/El_Salvador',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date())}T00:00:00.000Z`,
    );

  const datosBien = (
    duenoId: string,
    titulo: string,
    estado: 'ACTIVA' | 'INACTIVA' = 'ACTIVA',
  ) => ({
    arrendadorId: duenoId,
    tipo: 'PROPIEDAD' as const,
    categoria: 'Casa',
    titulo,
    descripcion: 'Bien de prueba e2e',
    precio: 50,
    unidadCobro: 'NOCHE' as const,
    departamento: 'San Salvador',
    municipio: 'San Salvador',
    estado,
  });

  const consultar = (query = '', token = tokenArrendador) =>
    request(app.getHttpServer())
      .get(`/api/v1/reportes/periodo${query}`)
      .set('Authorization', `Bearer ${token}`);

  const registrarYEntrar = async (datos: ReturnType<typeof usuario>) => {
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(datos)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: datos.email, password: datos.password })
      .expect(200);
    return {
      token: login.body.accessToken as string,
      id: login.body.user.id as string,
    };
  };

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);
    reportes = app.get(ReportesService);

    ({ token: tokenArrendador, id: arrendadorId } =
      await registrarYEntrar(arrendador));
    ({ id: otroArrendadorId } = await registrarYEntrar(otroArrendador));
    ({ token: tokenArrendatario, id: arrendatarioId } =
      await registrarYEntrar(arrendatario));

    await prisma.bien.createMany({
      data: [
        datosBien(arrendadorId, `B Casa ${sufijo}`),
        datosBien(arrendadorId, `A Casa ${sufijo}`),
        datosBien(arrendadorId, `Inactivo ${sufijo}`, 'INACTIVA'),
        datosBien(otroArrendadorId, `Ajeno ${sufijo}`),
      ],
    });
  });

  afterAll(async () => {
    // Si beforeAll falló antes de crear algo, los ids siguen vacíos: filtrarlos
    // evita un segundo error que taparía el original.
    const duenos = [arrendadorId, otroArrendadorId].filter(Boolean);
    if (duenos.length > 0) {
      await prisma.bien.deleteMany({ where: { arrendadorId: { in: duenos } } });
    }
    await prisma.usuario.deleteMany({
      where: {
        email: {
          in: [arrendador.email, otroArrendador.email, arrendatario.email],
        },
      },
    });
    await app.close();
  });

  describe('acceso', () => {
    it('un arrendador pasa el guard', async () => {
      await consultar().expect(200);
    });

    it('un arrendatario recibe 403', async () => {
      await consultar('', tokenArrendatario).expect(403);
    });

    it('sin token recibe 401', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/reportes/periodo')
        .expect(401);
    });

    it('con un token inválido recibe 401', async () => {
      await consultar('', 'no-es-un-token').expect(401);
    });

    it('rechaza un arrendadorId en la query: el arrendador sale del token', async () => {
      await consultar(`?arrendadorId=${otroArrendadorId}`).expect(400);
    });
  });

  describe('periodos fijos', () => {
    it('sin parámetros devuelve el último mes, que termina hoy', async () => {
      const res = await consultar().expect(200);

      expect(res.body).toEqual({
        periodo: 'ULTIMO_MES',
        desde: texto(new Date(hoy().getTime() - 29 * MS_POR_DIA)),
        hasta: texto(hoy()),
      });
    });

    it.each([
      ['ULTIMO_MES', 30],
      ['ULTIMOS_3_MESES', 90],
      ['ULTIMO_ANIO', 365],
    ])('%s cubre %i días y termina hoy', async (periodo, dias) => {
      const res = await consultar(`?periodo=${periodo}`).expect(200);

      expect(res.body).toEqual({
        periodo,
        desde: texto(new Date(hoy().getTime() - (dias - 1) * MS_POR_DIA)),
        hasta: texto(hoy()),
      });
    });

    it('ignora desde y hasta con un periodo distinto de RANGO', async () => {
      const res = await consultar(
        '?periodo=ULTIMO_MES&desde=basura&hasta=2020-02-30',
      ).expect(200);

      expect(res.body.hasta).toBe(texto(hoy()));
    });

    it('rechaza un periodo desconocido', async () => {
      await consultar('?periodo=SIEMPRE').expect(400);
    });
  });

  describe('RANGO', () => {
    const rango = (dias: number) => {
      const desde = new Date(Date.UTC(2026, 0, 1));
      const hasta = new Date(desde.getTime() + (dias - 1) * MS_POR_DIA);
      return `?periodo=RANGO&desde=${texto(desde)}&hasta=${texto(hasta)}`;
    };

    it('devuelve las fechas recibidas', async () => {
      const res = await consultar(
        '?periodo=RANGO&desde=2026-10-01&hasta=2026-10-31',
      ).expect(200);

      expect(res.body).toEqual({
        periodo: 'RANGO',
        desde: '2026-10-01',
        hasta: '2026-10-31',
      });
    });

    it('acepta un rango de 1 día', async () => {
      await consultar(
        '?periodo=RANGO&desde=2026-10-01&hasta=2026-10-01',
      ).expect(200);
    });

    it('acepta un rango de 365 días', async () => {
      await consultar(rango(365)).expect(200);
    });

    it('rechaza un rango de 366 días', async () => {
      const res = await consultar(rango(366)).expect(400);

      expect(res.body.message).toBe('El rango no puede ser mayor a 365 días.');
    });

    it.each([
      [
        'sin desde',
        '?periodo=RANGO&hasta=2026-10-31',
        'Completa las fechas del rango.',
      ],
      [
        'sin hasta',
        '?periodo=RANGO&desde=2026-10-01',
        'Completa las fechas del rango.',
      ],
      ['sin fechas', '?periodo=RANGO', 'Completa las fechas del rango.'],
      [
        'con formato inválido',
        '?periodo=RANGO&desde=01-10-2026&hasta=2026-10-31',
        'Usa el formato AAAA-MM-DD.',
      ],
      [
        'con un día que no existe',
        '?periodo=RANGO&desde=2026-02-30&hasta=2026-03-10',
        'Usa el formato AAAA-MM-DD.',
      ],
      [
        'con la fecha final anterior a la inicial',
        '?periodo=RANGO&desde=2026-10-31&hasta=2026-10-01',
        'La fecha final no puede ser anterior a la inicial.',
      ],
    ])(
      'responde 400 %s con el mensaje exacto',
      async (_caso, query, mensaje) => {
        const res = await consultar(query).expect(400);

        expect(res.body.message).toBe(mensaje);
      },
    );
  });

  describe('bienes activos del arrendador', () => {
    it('devuelve solo los ACTIVA del arrendador, sin los inactivos ni los de otro', async () => {
      const bienes = await reportes.bienesActivosDelArrendador(arrendadorId);

      expect(bienes.map((bien) => bien.titulo)).toEqual([
        `A Casa ${sufijo}`,
        `B Casa ${sufijo}`,
      ]);
      for (const bien of bienes) {
        expect(Object.keys(bien).sort()).toEqual(['id', 'titulo']);
      }
    });

    it('no mezcla los bienes de dos arrendadores', async () => {
      const bienes =
        await reportes.bienesActivosDelArrendador(otroArrendadorId);

      expect(bienes.map((bien) => bien.titulo)).toEqual([`Ajeno ${sufijo}`]);
    });

    it('devuelve una lista vacía si no tiene bienes ACTIVA', async () => {
      await expect(
        reportes.bienesActivosDelArrendador(arrendatarioId),
      ).resolves.toEqual([]);
    });
  });
});
