import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '@Prisma/services';
import type { EstadoDeposito } from '@PrismaClient';
import { crearApp } from './helpers/crear-app.js';

/**
 * Consulta del depósito (H12, BE-12.1) contra la base real (DATABASE_URL).
 *
 * Participan un arrendador dueño, otro arrendador, el arrendatario de las
 * reservas y otro arrendatario. Cada caso crea su bien, reserva y depósito
 * (la base impide solapar reservas del mismo bien). Todo lleva un sufijo único
 * y se borra al final.
 */
describe('GET /reservas/:reservaId/deposito (e2e)', () => {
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
  const dueno = usuario('cdep_dueno', 'ARRENDADOR');
  const ajeno = usuario('cdep_ajeno', 'ARRENDADOR');
  const inquilino = usuario('cdep_inq', 'ARRENDATARIO');
  const otroInquilino = usuario('cdep_otro', 'ARRENDATARIO');

  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const UUID_INEXISTENTE = '00000000-0000-4000-8000-000000000000';
  const dia = (n: number) => new Date(Date.UTC(2026, 0, n));

  const registrarse = async (
    clave: string,
    datos: ReturnType<typeof usuario>,
  ) => {
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(datos)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: datos.email, password: datos.password })
      .expect(200);
    tokens[clave] = login.body.accessToken;
    ids[clave] = login.body.user.id;
  };

  const crearReserva = async (
    deposito: {
      estado: EstadoDeposito;
      retenido?: number;
      liberado?: number;
      justificacion?: string;
      resolucionAutomatica?: boolean;
      fechaResolucion?: Date;
    } | null = { estado: 'PENDIENTE' },
  ) => {
    const bien = await prisma.bien.create({
      data: {
        arrendadorId: ids.dueno,
        tipo: 'PROPIEDAD',
        categoria: 'Casa',
        titulo: `Bien consulta deposito ${sufijo}`,
        descripcion: 'Bien de prueba e2e',
        precio: 50,
        unidadCobro: 'NOCHE',
        departamento: 'San Salvador',
        municipio: 'San Salvador',
      },
    });
    const reserva = await prisma.reserva.create({
      data: {
        bienId: bien.id,
        arrendatarioId: ids.inquilino,
        fechaInicio: dia(1),
        fechaFin: dia(5),
        estado: 'FINALIZADA',
        finalizadaEn: dia(6),
      },
    });
    if (deposito) {
      await prisma.deposito.create({
        data: {
          reservaId: reserva.id,
          importeOriginal: 100,
          estado: deposito.estado,
          importeRetenido: deposito.retenido ?? 0,
          importeLiberado: deposito.liberado ?? 0,
          justificacion: deposito.justificacion,
          resolucionAutomatica: deposito.resolucionAutomatica ?? false,
          fechaResolucion: deposito.fechaResolucion,
          resueltoPorId: deposito.resolucionAutomatica ? null : ids.dueno,
        },
      });
    }
    return reserva.id;
  };

  const consultar = (reservaId: string, clave: string | null = 'inquilino') => {
    const peticion = request(app.getHttpServer()).get(
      `/api/v1/reservas/${reservaId}/deposito`,
    );
    if (clave) peticion.set('Authorization', `Bearer ${tokens[clave]}`);
    return peticion;
  };

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);
    await registrarse('dueno', dueno);
    await registrarse('ajeno', ajeno);
    await registrarse('inquilino', inquilino);
    await registrarse('otro', otroInquilino);
  });

  afterAll(async () => {
    // Si beforeAll falló a medias, `prisma` y los ids pueden no existir: no hay
    // que filtrar por una columna UUID con '' ni tapar el error original.
    try {
      if (prisma) {
        const todos = Object.values(ids).filter(Boolean);
        if (todos.length > 0) {
          const deLosBienes = { bien: { arrendadorId: { in: todos } } };
          await prisma.deposito.deleteMany({ where: { reserva: deLosBienes } });
          await prisma.reserva.deleteMany({ where: deLosBienes });
          await prisma.bien.deleteMany({
            where: { arrendadorId: { in: todos } },
          });
        }
        await prisma.usuario.deleteMany({
          where: {
            email: {
              in: [dueno, ajeno, inquilino, otroInquilino].map((u) => u.email),
            },
          },
        });
      }
    } finally {
      await app?.close();
    }
  });

  describe('detalle del depósito', () => {
    it('PENDIENTE: importes completos y sin justificación ni fecha de resolución', async () => {
      const reservaId = await crearReserva();

      const res = await consultar(reservaId).expect(200);

      expect(res.body).toEqual({
        depositoId: expect.any(String),
        reservaId,
        importeOriginal: 100,
        importeDisponible: 100,
        importeRetenido: 0,
        importeLiberado: 0,
        estado: 'PENDIENTE',
        resolucionAutomatica: false,
      });
      expect(res.body).not.toHaveProperty('fechaResolucion');
      expect(res.body).not.toHaveProperty('justificacion');
    });

    it('PARCIALMENTE_RETENIDO: muestra importes, justificación y fecha', async () => {
      const reservaId = await crearReserva({
        estado: 'PARCIALMENTE_RETENIDO',
        retenido: 25.5,
        liberado: 74.5,
        justificacion: 'Puerta dañada.',
        fechaResolucion: new Date('2026-01-08T16:00:00Z'),
      });

      const res = await consultar(reservaId).expect(200);

      expect(res.body).toEqual({
        depositoId: expect.any(String),
        reservaId,
        importeOriginal: 100,
        importeDisponible: 0,
        importeRetenido: 25.5,
        importeLiberado: 74.5,
        estado: 'PARCIALMENTE_RETENIDO',
        resolucionAutomatica: false,
        justificacion: 'Puerta dañada.',
        fechaResolucion: '2026-01-08T16:00:00.000Z',
      });
    });

    it('RETENIDO: muestra justificación y fecha', async () => {
      const reservaId = await crearReserva({
        estado: 'RETENIDO',
        retenido: 100,
        justificacion: 'Bien destruido.',
        fechaResolucion: new Date('2026-01-08T16:00:00Z'),
      });

      const res = await consultar(reservaId).expect(200);

      expect(res.body).toMatchObject({
        estado: 'RETENIDO',
        importeRetenido: 100,
        importeLiberado: 0,
        justificacion: 'Bien destruido.',
        fechaResolucion: '2026-01-08T16:00:00.000Z',
      });
    });

    it('liberado automáticamente: lo indica, con fecha y sin autor', async () => {
      const reservaId = await crearReserva({
        estado: 'LIBERADO',
        liberado: 100,
        resolucionAutomatica: true,
        fechaResolucion: new Date('2026-01-09T06:05:00Z'),
      });

      const res = await consultar(reservaId).expect(200);

      expect(res.body).toMatchObject({
        estado: 'LIBERADO',
        importeLiberado: 100,
        importeDisponible: 0,
        resolucionAutomatica: true,
        fechaResolucion: '2026-01-09T06:05:00.000Z',
      });
      expect(res.body).not.toHaveProperty('resueltoPor');
    });

    it('no modifica el depósito', async () => {
      const reservaId = await crearReserva();
      const antes = await prisma.deposito.findUniqueOrThrow({
        where: { reservaId },
      });

      await consultar(reservaId).expect(200);
      await consultar(reservaId, 'dueno').expect(200);

      const despues = await prisma.deposito.findUniqueOrThrow({
        where: { reservaId },
      });
      expect(despues).toEqual(antes);
    });
  });

  describe('autorización por participante', () => {
    it('el arrendatario de la reserva consulta', async () => {
      const reservaId = await crearReserva();
      await consultar(reservaId, 'inquilino').expect(200);
    });

    it('el arrendador dueño del bien consulta', async () => {
      const reservaId = await crearReserva();
      await consultar(reservaId, 'dueno').expect(200);
    });

    it('otro arrendatario recibe 403 y no ve importes', async () => {
      const reservaId = await crearReserva();

      const res = await consultar(reservaId, 'otro').expect(403);

      expect(res.body).not.toHaveProperty('importeOriginal');
      expect(res.body).not.toHaveProperty('depositoId');
      expect(res.body.message).toBe(
        'No tienes permiso para consultar este depósito.',
      );
    });

    it('otro arrendador que no es dueño del bien recibe 403', async () => {
      const reservaId = await crearReserva();
      const res = await consultar(reservaId, 'ajeno').expect(403);
      expect(res.body).not.toHaveProperty('importeOriginal');
    });

    it('403 a un ajeno aunque la reserva no tenga depósito (no revela si existe)', async () => {
      const reservaId = await crearReserva(null);
      await consultar(reservaId, 'otro').expect(403);
    });

    it('401 sin token', async () => {
      const reservaId = await crearReserva();
      await consultar(reservaId, null).expect(401);
    });
  });

  describe('errores', () => {
    it('404 si la reserva no existe', async () => {
      const res = await consultar(UUID_INEXISTENTE).expect(404);
      expect(res.body.message).toBe('La reserva no existe.');
    });

    it('404 si la reserva no tiene depósito', async () => {
      const reservaId = await crearReserva(null);
      const res = await consultar(reservaId).expect(404);
      expect(res.body.message).toBe('La reserva no tiene depósito.');
    });

    it('400 si el id no es un UUID', async () => {
      await consultar('no-es-uuid').expect(400);
    });
  });
});
