import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { EstadoSolicitudVerificacion } from '@PrismaClient';
import { PrismaService } from '@Prisma/services';
import { crearApp } from './helpers/crear-app.js';

/**
 * Consulta del propio estado de verificación (H17, BE-17.2) sobre
 * `GET /verificaciones/mi-estado`, contra la base real (DATABASE_URL).
 *
 * Crea un arrendatario, un arrendador y un tercer usuario con sufijo único.
 * Antes de cada prueba borra sus solicitudes. Las solicitudes resueltas se
 * escriben con Prisma, como lo haría la revisión de BE-18.1; los documentos
 * son bytes sintéticos.
 */
describe('GET /verificaciones/mi-estado (e2e)', () => {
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
  const arrendatario = nuevoUsuario('verif_est_ten', 'ARRENDATARIO');
  const arrendador = nuevoUsuario('verif_est_arr', 'ARRENDADOR');
  const tercero = nuevoUsuario('verif_est_otro', 'ARRENDATARIO');

  let tokenArrendatario = '';
  let tokenArrendador = '';
  let tokenTercero = '';
  let arrendatarioId = '';
  let arrendadorId = '';
  let terceroId = '';

  const MOTIVO = 'Documento no válido (revisión simulada).';
  const jpg = () =>
    Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(256)]);

  const consultar = (token: string | null, query = '') => {
    const peticion = request(app.getHttpServer()).get(
      `/api/v1/verificaciones/mi-estado${query}`,
    );
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion;
  };

  const cargar = (token: string, nombre = 'dui.jpg') =>
    request(app.getHttpServer())
      .post('/api/v1/verificaciones')
      .set('Authorization', `Bearer ${token}`)
      .attach('documento', jpg(), {
        filename: nombre,
        contentType: 'image/jpeg',
      })
      .expect(201);

  /** Lo que haría la revisión de BE-18.1 con una solicitud. */
  const resolver = (
    id: string,
    estado: EstadoSolicitudVerificacion,
    motivo: string | null = null,
    revisadoEn = new Date('2026-11-16T15:00:10.000Z'),
  ) =>
    prisma.solicitudVerificacion.update({
      where: { id },
      data: { estado, motivo, revisadoEn },
    });

  const crearSolicitud = (
    usuarioId: string,
    estado: EstadoSolicitudVerificacion,
    creadaEn: Date,
    motivo: string | null = null,
  ) =>
    prisma.solicitudVerificacion.create({
      data: { usuarioId, estado, creadaEn, motivo },
    });

  const usuarios = () =>
    [arrendatarioId, arrendadorId, terceroId].filter(Boolean);

  const registrarEIniciarSesion = async (usuario: typeof arrendatario) => {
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

    ({ token: tokenArrendatario, id: arrendatarioId } =
      await registrarEIniciarSesion(arrendatario));
    ({ token: tokenArrendador, id: arrendadorId } =
      await registrarEIniciarSesion(arrendador));
    ({ token: tokenTercero, id: terceroId } =
      await registrarEIniciarSesion(tercero));
  });

  beforeEach(async () => {
    await prisma.solicitudVerificacion.deleteMany({
      where: { usuarioId: { in: usuarios() } },
    });
  });

  afterAll(async () => {
    // Las solicitudes van primero: la FK a Usuarios es RESTRICT.
    try {
      if (prisma) {
        if (usuarios().length > 0) {
          await prisma.solicitudVerificacion.deleteMany({
            where: { usuarioId: { in: usuarios() } },
          });
        }
        await prisma.usuario.deleteMany({
          where: {
            email: {
              in: [arrendatario.email, arrendador.email, tercero.email],
            },
          },
        });
      }
    } finally {
      await app?.close();
    }
  });

  describe('autenticación', () => {
    it('responde 401 sin token', async () => {
      await consultar(null).expect(401);
    });

    it('responde 401 con un token inválido', async () => {
      await consultar('token-invalido').expect(401);
    });
  });

  describe('los cuatro estados', () => {
    it('sin solicitudes es NO_VERIFICADO, con todo lo demás en null', async () => {
      const res = await consultar(tokenArrendatario).expect(200);

      expect(res.body).toEqual({
        estado: 'NO_VERIFICADO',
        motivo: null,
        solicitudId: null,
        revisadoEn: null,
      });
    });

    it('después de enviar el documento es EN_REVISION', async () => {
      const carga = await cargar(tokenArrendatario);

      const res = await consultar(tokenArrendatario).expect(200);

      expect(res.body).toEqual({
        estado: 'EN_REVISION',
        motivo: null,
        solicitudId: carga.body.id,
        revisadoEn: null,
      });
    });

    it('con la solicitud APROBADA es VERIFICADO, con la fecha de revisión', async () => {
      const carga = await cargar(tokenArrendatario);
      await resolver(carga.body.id as string, 'APROBADA');

      const res = await consultar(tokenArrendatario).expect(200);

      expect(res.body).toEqual({
        estado: 'VERIFICADO',
        motivo: null,
        solicitudId: carga.body.id,
        revisadoEn: '2026-11-16T15:00:10.000Z',
      });
    });

    it('con la solicitud RECHAZADA es RECHAZADO, con su motivo', async () => {
      const carga = await cargar(tokenArrendatario);
      await resolver(carga.body.id as string, 'RECHAZADA', MOTIVO);

      const res = await consultar(tokenArrendatario).expect(200);

      expect(res.body).toEqual({
        estado: 'RECHAZADO',
        motivo: MOTIVO,
        solicitudId: carga.body.id,
        revisadoEn: '2026-11-16T15:00:10.000Z',
      });
    });

    it('un rechazo sin motivo guardado devuelve motivo null', async () => {
      const carga = await cargar(tokenArrendatario);
      await resolver(carga.body.id as string, 'RECHAZADA', null);

      const res = await consultar(tokenArrendatario).expect(200);

      expect(res.body).toMatchObject({ estado: 'RECHAZADO', motivo: null });
    });
  });

  describe('historial: cuenta la solicitud más reciente', () => {
    it('una renovación tras una APROBADA deja al usuario EN_REVISION', async () => {
      const primera = await cargar(tokenArrendatario);
      await resolver(primera.body.id as string, 'APROBADA');

      const renovacion = await cargar(tokenArrendatario, 'dui-nuevo.jpg');
      const res = await consultar(tokenArrendatario).expect(200);

      expect(res.body).toEqual({
        estado: 'EN_REVISION',
        motivo: null,
        solicitudId: renovacion.body.id,
        revisadoEn: null,
      });
    });

    it('un nuevo envío tras una RECHAZADA deja al usuario EN_REVISION, sin el motivo anterior', async () => {
      const primera = await cargar(tokenArrendatario);
      await resolver(primera.body.id as string, 'RECHAZADA', MOTIVO);

      const segunda = await cargar(tokenArrendatario, 'dui-corregido.jpg');
      const res = await consultar(tokenArrendatario).expect(200);

      expect(res.body).toEqual({
        estado: 'EN_REVISION',
        motivo: null,
        solicitudId: segunda.body.id,
        revisadoEn: null,
      });
    });

    it('con varias solicitudes históricas devuelve la de creadaEn más reciente', async () => {
      await crearSolicitud(
        arrendatarioId,
        'APROBADA',
        new Date('2026-11-01T10:00:00.000Z'),
      );
      const reciente = await crearSolicitud(
        arrendatarioId,
        'RECHAZADA',
        new Date('2026-11-12T10:00:00.000Z'),
        MOTIVO,
      );
      await crearSolicitud(
        arrendatarioId,
        'APROBADA',
        new Date('2026-11-05T10:00:00.000Z'),
      );

      const res = await consultar(tokenArrendatario).expect(200);

      expect(res.body).toMatchObject({
        estado: 'RECHAZADO',
        motivo: MOTIVO,
        solicitudId: reciente.id,
      });
    });

    it('con la misma creadaEn desempata por id, siempre igual', async () => {
      const mismaFecha = new Date('2026-11-12T10:00:00.000Z');
      const a = await crearSolicitud(arrendatarioId, 'APROBADA', mismaFecha);
      const b = await crearSolicitud(arrendatarioId, 'RECHAZADA', mismaFecha);
      const esperado = [a, b].sort((x, y) => (x.id < y.id ? -1 : 1)).at(-1)!;

      for (let i = 0; i < 3; i++) {
        const res = await consultar(tokenArrendatario).expect(200);
        expect(res.body.solicitudId).toBe(esperado.id);
      }
    });
  });

  describe('solo el estado propio', () => {
    it('la solicitud de otro usuario no cambia el estado propio', async () => {
      const ajena = await cargar(tokenTercero);
      await resolver(ajena.body.id as string, 'APROBADA');

      const propio = await consultar(tokenArrendatario).expect(200);
      const delTercero = await consultar(tokenTercero).expect(200);

      expect(propio.body.estado).toBe('NO_VERIFICADO');
      expect(delTercero.body).toMatchObject({
        estado: 'VERIFICADO',
        solicitudId: ajena.body.id,
      });
    });

    it('un usuarioId en la URL se ignora: siempre responde el del token', async () => {
      const ajena = await cargar(tokenTercero);
      await resolver(ajena.body.id as string, 'APROBADA');

      const res = await consultar(
        tokenArrendatario,
        `?usuarioId=${terceroId}`,
      ).expect(200);

      expect(res.body).toEqual({
        estado: 'NO_VERIFICADO',
        motivo: null,
        solicitudId: null,
        revisadoEn: null,
      });
    });

    it('el arrendador también consulta su estado', async () => {
      const carga = await cargar(tokenArrendador);

      const res = await consultar(tokenArrendador).expect(200);

      expect(res.body).toMatchObject({
        estado: 'EN_REVISION',
        solicitudId: carga.body.id,
      });
    });
  });

  describe('protección del documento', () => {
    it('responde exactamente estado, motivo, solicitudId y revisadoEn', async () => {
      await cargar(tokenArrendatario);

      const res = await consultar(tokenArrendatario).expect(200);

      expect(Object.keys(res.body as object).sort()).toEqual([
        'estado',
        'motivo',
        'revisadoEn',
        'solicitudId',
      ]);
    });

    it('no incluye el contenido ni el nombre del documento', async () => {
      const carga = await cargar(tokenArrendatario, 'mi-dui-secreto.jpg');
      await resolver(carga.body.id as string, 'RECHAZADA', MOTIVO);

      const res = await consultar(tokenArrendatario).expect(200);

      expect(res.text).not.toContain('mi-dui-secreto');
      expect(res.text).not.toContain('contenido');
      expect(res.text).not.toContain('image/jpeg');
    });
  });
});
