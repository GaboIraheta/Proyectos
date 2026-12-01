import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { EstadoSolicitudVerificacion } from '@PrismaClient';
import { PrismaService } from '@Prisma/services';
import { crearApp } from './helpers/crear-app.js';

/**
 * Política "Solo usuarios verificados" de un bien (H19, BE-19.1) sobre
 * `GET` y `PUT /bienes/:bienId/politica-verificacion`, contra la base real
 * (DATABASE_URL).
 *
 * Crea dos arrendadores y un arrendatario con sufijo único, y los bienes con
 * Prisma. El estado de verificación del dueño sale de solicitudes de
 * verificación reales (la regla de AF-98): antes de cada prueba se borran sus
 * solicitudes y las políticas de sus bienes.
 */
describe('Política de verificación del bien (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';
  const nuevoUsuario = (prefijo: string, rol: string) => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const dueno = nuevoUsuario('verif_pol_dueno', 'ARRENDADOR');
  const otro = nuevoUsuario('verif_pol_otro', 'ARRENDADOR');
  const inquilino = nuevoUsuario('verif_pol_ten', 'ARRENDATARIO');

  const sesion = { dueno: '', otro: '', inquilino: '' };
  const ids = { dueno: '', otro: '', inquilino: '' };
  let bienId = '';
  let bienInactivoId = '';
  let bienDelOtroId = '';

  const INEXISTENTE = '00000000-0000-4000-8000-000000000000';
  const ruta = (id: string) => `/api/v1/bienes/${id}/politica-verificacion`;

  const consultar = (id: string, token: string | null) => {
    const peticion = request(app.getHttpServer()).get(ruta(id));
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion;
  };

  const cambiar = (id: string, token: string | null, cuerpo: unknown) => {
    const peticion = request(app.getHttpServer()).put(ruta(id));
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion.send(cuerpo as object);
  };

  /** Deja al dueño con una solicitud de verificación en ese estado. */
  const verificarDueno = (estado: EstadoSolicitudVerificacion) =>
    prisma.solicitudVerificacion.create({
      data: {
        usuarioId: ids.dueno,
        estado,
        ...(estado !== 'EN_REVISION'
          ? {
              revisadoEn: new Date(),
              motivo:
                estado === 'RECHAZADA'
                  ? 'Documento no válido (revisión simulada).'
                  : null,
            }
          : {}),
      },
    });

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

  const bienes = () => [bienId, bienInactivoId, bienDelOtroId].filter(Boolean);
  const usuarios = () => Object.values(ids).filter(Boolean);

  const registrarEIniciarSesion = async (usuario: typeof dueno) => {
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(usuario)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: usuario.email, password: usuario.password })
      .expect(200);
    return {
      token: login.body.accessToken as string,
      id: login.body.user.id as string,
    };
  };

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    ({ token: sesion.dueno, id: ids.dueno } =
      await registrarEIniciarSesion(dueno));
    ({ token: sesion.otro, id: ids.otro } =
      await registrarEIniciarSesion(otro));
    ({ token: sesion.inquilino, id: ids.inquilino } =
      await registrarEIniciarSesion(inquilino));

    bienId = (
      await prisma.bien.create({
        data: datosBien(ids.dueno, `Bien política ${sufijo}`),
      })
    ).id;
    bienInactivoId = (
      await prisma.bien.create({
        data: datosBien(ids.dueno, `Bien inactivo ${sufijo}`, 'INACTIVA'),
      })
    ).id;
    bienDelOtroId = (
      await prisma.bien.create({
        data: datosBien(ids.otro, `Bien ajeno ${sufijo}`),
      })
    ).id;
  });

  beforeEach(async () => {
    await prisma.solicitudVerificacion.deleteMany({
      where: { usuarioId: { in: usuarios() } },
    });
    await prisma.politicaVerificacionBien.deleteMany({
      where: { bienId: { in: bienes() } },
    });
  });

  afterAll(async () => {
    // Reservas y solicitudes primero: sus FK a Bienes y Usuarios son RESTRICT.
    try {
      if (prisma) {
        if (bienes().length > 0) {
          await prisma.reserva.deleteMany({
            where: { bienId: { in: bienes() } },
          });
          await prisma.bien.deleteMany({ where: { id: { in: bienes() } } });
        }
        if (usuarios().length > 0) {
          await prisma.solicitudVerificacion.deleteMany({
            where: { usuarioId: { in: usuarios() } },
          });
          await prisma.usuario.deleteMany({
            where: { id: { in: usuarios() } },
          });
        }
      }
    } finally {
      await app?.close();
    }
  });

  describe('autenticación y validación', () => {
    it('responde 401 sin token en GET y en PUT', async () => {
      await consultar(bienId, null).expect(401);
      await cambiar(bienId, null, { soloVerificados: false }).expect(401);
    });

    it('responde 400 si el bienId no es un UUID', async () => {
      await consultar('no-es-uuid', sesion.dueno).expect(400);
      await cambiar('no-es-uuid', sesion.dueno, {
        soloVerificados: false,
      }).expect(400);
    });

    it.each([
      ['el texto "true"', { soloVerificados: 'true' }],
      ['null', { soloVerificados: null }],
      ['un número', { soloVerificados: 1 }],
      ['un cuerpo sin el campo', {}],
      ['campos de más', { soloVerificados: false, bienId: 'otro' }],
    ])('responde 400 con %s', async (_caso, cuerpo) => {
      await verificarDueno('APROBADA');

      await cambiar(bienId, sesion.dueno, cuerpo).expect(400);

      expect(
        await prisma.politicaVerificacionBien.count({ where: { bienId } }),
      ).toBe(0);
    });
  });

  describe('permisos', () => {
    it('un ARRENDATARIO no puede cambiar la política (403)', async () => {
      await cambiar(bienId, sesion.inquilino, {
        soloVerificados: false,
      }).expect(403);
    });

    it('otro arrendador no puede cambiar la política (403), aunque esté verificado', async () => {
      await prisma.solicitudVerificacion.create({
        data: {
          usuarioId: ids.otro,
          estado: 'APROBADA',
          revisadoEn: new Date(),
        },
      });

      const res = await cambiar(bienId, sesion.otro, {
        soloVerificados: true,
      }).expect(403);

      expect(res.body.message).toBe('El bien no es tuyo.');
      expect(
        await prisma.politicaVerificacionBien.count({ where: { bienId } }),
      ).toBe(0);
    });

    it.each([
      ['NO_VERIFICADO', null],
      ['EN_REVISION', 'EN_REVISION'],
      ['RECHAZADO', 'RECHAZADA'],
    ] as const)(
      'el dueño %s no puede activarla (403)',
      async (_estado, solicitud) => {
        if (solicitud) await verificarDueno(solicitud);

        const res = await cambiar(bienId, sesion.dueno, {
          soloVerificados: true,
        }).expect(403);

        expect(res.body.message).toBe(
          'Debes estar verificado para exigir usuarios verificados.',
        );
        expect(
          await prisma.politicaVerificacionBien.count({ where: { bienId } }),
        ).toBe(0);
      },
    );

    it('responde 404 si el bien no existe, en GET y en PUT', async () => {
      await consultar(INEXISTENTE, sesion.inquilino).expect(404);
      await cambiar(INEXISTENTE, sesion.dueno, {
        soloVerificados: false,
      }).expect(404);
    });
  });

  describe('activar, desactivar y consultar', () => {
    it('sin política registrada, el GET devuelve false', async () => {
      const res = await consultar(bienId, sesion.inquilino).expect(200);

      expect(res.body).toEqual({ bienId, soloVerificados: false });
    });

    it('el dueño VERIFICADO la activa y el GET lo refleja para cualquier usuario', async () => {
      await verificarDueno('APROBADA');

      const res = await cambiar(bienId, sesion.dueno, {
        soloVerificados: true,
      }).expect(200);
      expect(res.body).toEqual({ bienId, soloVerificados: true });

      for (const token of [sesion.dueno, sesion.otro, sesion.inquilino]) {
        const consulta = await consultar(bienId, token).expect(200);
        expect(consulta.body).toEqual({ bienId, soloVerificados: true });
      }
    });

    it('activar y desactivar se reflejan en el GET', async () => {
      await verificarDueno('APROBADA');

      await cambiar(bienId, sesion.dueno, { soloVerificados: true }).expect(
        200,
      );
      expect((await consultar(bienId, sesion.dueno)).body.soloVerificados).toBe(
        true,
      );

      await cambiar(bienId, sesion.dueno, { soloVerificados: false }).expect(
        200,
      );
      expect((await consultar(bienId, sesion.dueno)).body.soloVerificados).toBe(
        false,
      );
      expect(
        await prisma.politicaVerificacionBien.count({ where: { bienId } }),
      ).toBe(1);
    });

    it('un dueño no verificado puede desactivarla', async () => {
      await prisma.politicaVerificacionBien.create({
        data: { bienId, soloVerificados: true },
      });

      const res = await cambiar(bienId, sesion.dueno, {
        soloVerificados: false,
      }).expect(200);

      expect(res.body).toEqual({ bienId, soloVerificados: false });
    });

    it('volver a activar una política activa exige otra vez estar VERIFICADO', async () => {
      await verificarDueno('APROBADA');
      await cambiar(bienId, sesion.dueno, { soloVerificados: true }).expect(
        200,
      );

      // Renueva el documento: queda EN_REVISION.
      await verificarDueno('EN_REVISION');
      await cambiar(bienId, sesion.dueno, { soloVerificados: true }).expect(
        403,
      );

      expect((await consultar(bienId, sesion.dueno)).body.soloVerificados).toBe(
        true,
      );
    });

    it('un bien INACTIVA también se consulta y se modifica', async () => {
      await verificarDueno('APROBADA');

      await cambiar(bienInactivoId, sesion.dueno, {
        soloVerificados: true,
      }).expect(200);

      const res = await consultar(bienInactivoId, sesion.inquilino).expect(200);
      expect(res.body).toEqual({
        bienId: bienInactivoId,
        soloVerificados: true,
      });
    });
  });

  describe('reservas', () => {
    it('activar y desactivar no modifica una reserva CONFIRMADA existente', async () => {
      const reserva = await prisma.reserva.create({
        data: {
          bienId,
          arrendatarioId: ids.inquilino,
          fechaInicio: new Date('2031-05-10T00:00:00.000Z'),
          fechaFin: new Date('2031-05-12T00:00:00.000Z'),
          estado: 'CONFIRMADA',
          procesadaEn: new Date('2031-01-01T00:00:00.000Z'),
        },
      });
      await verificarDueno('APROBADA');

      try {
        await cambiar(bienId, sesion.dueno, { soloVerificados: true }).expect(
          200,
        );
        await cambiar(bienId, sesion.dueno, { soloVerificados: false }).expect(
          200,
        );

        expect(
          await prisma.reserva.findUniqueOrThrow({ where: { id: reserva.id } }),
        ).toEqual(reserva);
      } finally {
        await prisma.reserva.delete({ where: { id: reserva.id } });
      }
    });
  });
});
