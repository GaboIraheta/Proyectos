import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from '@Prisma/services';

/**
 * Solicitud de reserva contra la base real (DATABASE_URL).
 *
 * Crea un arrendador, un arrendatario y tres bienes con sufijo único, y borra
 * todo al final. Las fechas se calculan a partir de hoy (día de El Salvador),
 * porque la solicitud no puede empezar en el pasado ni a más de 12 meses.
 */
describe('POST /reservas (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';

  const arrendador = {
    nombreUsuario: `res_dueno_${sufijo}`,
    email: `res_dueno_${sufijo}@example.com`,
    password,
    rol: 'ARRENDADOR',
  };
  const arrendatario = {
    nombreUsuario: `res_inq_${sufijo}`,
    email: `res_inq_${sufijo}@example.com`,
    password,
    rol: 'ARRENDATARIO',
  };

  let tokenArrendador = '';
  let tokenArrendatario = '';
  let arrendadorId = '';
  let arrendatarioId = '';
  let bienId = '';
  let bienVerificadosId = '';
  let bienPropioId = '';

  const MS_POR_DIA = 24 * 60 * 60 * 1000;
  const hoy = new Date(
    `${new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/El_Salvador',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())}T00:00:00.000Z`,
  );
  /**
   * Un día a partir de hoy. dia(0) es hoy + 7: deja margen para que la prueba
   * no cruce la medianoche, y dia(320) sigue dentro de los 12 meses permitidos.
   */
  const dia = (offset: number) =>
    new Date(hoy.getTime() + (7 + offset) * MS_POR_DIA);
  const texto = (fecha: Date) => fecha.toISOString().slice(0, 10);

  const datosBien = (duenoId: string, titulo: string) => ({
    arrendadorId: duenoId,
    tipo: 'PROPIEDAD' as const,
    categoria: 'Casa',
    titulo,
    descripcion: 'Bien de prueba e2e',
    precio: 50,
    unidadCobro: 'NOCHE' as const,
    departamento: 'San Salvador',
    municipio: 'San Salvador',
  });

  const solicitar = (token: string, cuerpo: object) =>
    request(app.getHttpServer())
      .post('/api/v1/reservas')
      .set('Authorization', `Bearer ${token}`)
      .send(cuerpo);

  const cuerpo = (inicio: Date, fin: Date, id = bienId) => ({
    bienId: id,
    fechaInicio: texto(inicio),
    fechaFin: texto(fin),
  });

  const contarReservas = (id: string) =>
    prisma.reserva.count({ where: { bienId: id } });

  const registrarYEntrar = async (usuario: typeof arrendador) => {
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
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    // Misma configuración que main.ts.
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    prisma = app.get(PrismaService);

    ({ token: tokenArrendador, id: arrendadorId } =
      await registrarYEntrar(arrendador));
    ({ token: tokenArrendatario, id: arrendatarioId } =
      await registrarYEntrar(arrendatario));

    bienId = (
      await prisma.bien.create({
        data: datosBien(arrendadorId, `Bien ${sufijo}`),
      })
    ).id;
    bienVerificadosId = (
      await prisma.bien.create({
        data: {
          ...datosBien(arrendadorId, `Verificados ${sufijo}`),
          politicaVerificacion: { create: { soloVerificados: true } },
        },
      })
    ).id;
    bienPropioId = (
      await prisma.bien.create({
        data: datosBien(arrendatarioId, `Propio ${sufijo}`),
      })
    ).id;
  });

  afterAll(async () => {
    // Si beforeAll falló antes de crear algo, los ids siguen vacíos: filtrarlos
    // evita un segundo error que taparía el original.
    const bienes = [bienId, bienVerificadosId, bienPropioId].filter(Boolean);
    if (bienes.length > 0) {
      await prisma.reserva.deleteMany({ where: { bienId: { in: bienes } } });
      await prisma.bien.deleteMany({ where: { id: { in: bienes } } });
    }
    const emails = [arrendador.email, arrendatario.email];
    await prisma.solicitudVerificacion.deleteMany({
      where: { usuario: { email: { in: emails } } },
    });

    // Eliminar las notificaciones de los usuarios de prueba
    // antes de eliminar los usuarios destinatarios.
    await prisma.notificacion.deleteMany({
      where: {
        destinatario: {
          email: {
            in: emails,
          },
        },
      },
    });

    await prisma.usuario.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  });

  it('con fechas libres responde 202 y deja la solicitud EN_COLA', async () => {
    const res = await solicitar(
      tokenArrendatario,
      cuerpo(dia(10), dia(12)),
    ).expect(202);

    expect(Object.keys(res.body).sort()).toEqual([
      'arrendatarioId',
      'bienId',
      'creadaEn',
      'estado',
      'fechaFin',
      'fechaInicio',
      'id',
      'motivoResolucion',
      'procesadaEn',
    ]);

    expect(res.body).toMatchObject({
      bienId,
      arrendatarioId,
      fechaInicio: texto(dia(10)),
      fechaFin: texto(dia(12)),
      estado: 'EN_COLA',
      motivoResolucion: null,
      procesadaEn: null,
    });

    expect(res.body.creadaEn).toEqual(expect.any(String));

    const guardada = await prisma.reserva.findUnique({
      where: { id: res.body.id as string },
    });

    expect(guardada).toMatchObject({
      arrendatarioId,
      estado: 'EN_COLA',
      procesadaEn: null,
    });
  });

  it('no retiene fechas: otro usuario puede solicitar las mismas', async () => {
    // Una solicitud EN_COLA de otro usuario no retiene las fechas.
    await prisma.reserva.create({
      data: {
        bienId,
        arrendatarioId: arrendadorId,
        fechaInicio: dia(30),
        fechaFin: dia(32),
        estado: 'EN_COLA',
      },
    });

    await solicitar(tokenArrendatario, cuerpo(dia(30), dia(32))).expect(202);
  });

  it('responde 409 y no inserta si ya tiene una solicitud EN_COLA solapada del mismo bien', async () => {
    // Usa la solicitud de dia(10)-dia(12) que dejó la primera prueba.
    const antes = await contarReservas(bienId);

    await solicitar(tokenArrendatario, cuerpo(dia(11), dia(14))).expect(409);

    expect(await contarReservas(bienId)).toBe(antes);
  });

  it('responde 409 y no inserta si choca con una reserva CONFIRMADA', async () => {
    await prisma.reserva.create({
      data: {
        bienId,
        arrendatarioId: arrendadorId,
        fechaInicio: dia(50),
        fechaFin: dia(55),
        estado: 'CONFIRMADA',
      },
    });
    const antes = await contarReservas(bienId);

    await solicitar(tokenArrendatario, cuerpo(dia(55), dia(57))).expect(409);

    expect(await contarReservas(bienId)).toBe(antes);
  });

  it('responde 409 y no inserta si choca con una reserva EN_CURSO', async () => {
    await prisma.reserva.create({
      data: {
        bienId,
        arrendatarioId: arrendadorId,
        fechaInicio: dia(60),
        fechaFin: dia(65),
        estado: 'EN_CURSO',
      },
    });

    await solicitar(tokenArrendatario, cuerpo(dia(58), dia(60))).expect(409);
  });

  it('responde 409 si choca con una reserva FINALIZADA, igual que la disponibilidad', async () => {
    // Una devolución anticipada deja FINALIZADA una reserva de fechas futuras.
    await prisma.reserva.create({
      data: {
        bienId,
        arrendatarioId: arrendadorId,
        fechaInicio: dia(300),
        fechaFin: dia(305),
        estado: 'FINALIZADA',
      },
    });

    await solicitar(tokenArrendatario, cuerpo(dia(303), dia(306))).expect(409);
  });

  it('con solicitudes idénticas simultáneas solo encola una', async () => {
    const respuestas = await Promise.all(
      Array.from({ length: 5 }, () =>
        solicitar(tokenArrendatario, cuerpo(dia(320), dia(322))),
      ),
    );

    const estados = respuestas.map((res) => res.status).sort((a, b) => a - b);
    expect(estados).toEqual([202, 409, 409, 409, 409]);
    expect(
      await prisma.reserva.count({
        where: {
          bienId,
          arrendatarioId,
          estado: 'EN_COLA',
          fechaInicio: dia(320),
        },
      }),
    ).toBe(1);
  });

  it('responde 409 y no inserta si choca con un bloqueo', async () => {
    await prisma.bloqueoFecha.create({
      data: { bienId, fechaInicio: dia(70), fechaFin: dia(75) },
    });
    const antes = await contarReservas(bienId);

    await solicitar(tokenArrendatario, cuerpo(dia(74), dia(76))).expect(409);

    expect(await contarReservas(bienId)).toBe(antes);
  });

  it('una reserva RECHAZADA o CANCELADA no bloquea las fechas', async () => {
    await prisma.reserva.createMany({
      data: [
        {
          bienId,
          arrendatarioId: arrendadorId,
          fechaInicio: dia(80),
          fechaFin: dia(82),
          estado: 'RECHAZADA',
        },
        {
          bienId,
          arrendatarioId: arrendadorId,
          fechaInicio: dia(80),
          fechaFin: dia(82),
          estado: 'CANCELADA',
        },
      ],
    });

    await solicitar(tokenArrendatario, cuerpo(dia(80), dia(82))).expect(202);
  });

  describe('422 con un mensaje que explica el motivo', () => {
    it.each([
      [
        'inicio anterior a hoy',
        { fechaInicio: '2020-01-01', fechaFin: '2020-01-03' },
        /anterior a hoy/,
      ],
      [
        'inicio a más de 12 meses de hoy',
        {
          fechaInicio: texto(new Date(hoy.getTime() + 366 * MS_POR_DIA)),
          fechaFin: texto(new Date(hoy.getTime() + 367 * MS_POR_DIA)),
        },
        /12 meses/,
      ],
      [
        'fin anterior a inicio',
        { fechaInicio: texto(dia(90)), fechaFin: texto(dia(88)) },
        /fin no puede ser anterior/,
      ],
      [
        'más de 30 días (del 10 al 40)',
        { fechaInicio: texto(dia(100)), fechaFin: texto(dia(130)) },
        /más de 30 días/,
      ],
    ])('%s', async (_caso, fechas, mensaje) => {
      const antes = await contarReservas(bienId);

      const res = await solicitar(tokenArrendatario, {
        bienId,
        ...fechas,
      }).expect(422);

      expect(res.body.message).toMatch(mensaje);
      expect(await contarReservas(bienId)).toBe(antes);
    });

    it('un bien propio', async () => {
      const res = await solicitar(
        tokenArrendatario,
        cuerpo(dia(10), dia(12), bienPropioId),
      ).expect(422);

      expect(res.body.message).toMatch(/bien propio/);
      expect(await contarReservas(bienPropioId)).toBe(0);
    });
  });

  it('30 días contados inclusivos es válido (del 10 al 39)', async () => {
    await solicitar(tokenArrendatario, cuerpo(dia(200), dia(229))).expect(202);
  });

  it('responde 403 si el rol no es ARRENDATARIO', async () => {
    await solicitar(tokenArrendador, cuerpo(dia(10), dia(12))).expect(403);
  });

  describe('política de verificación', () => {
    it('responde 403 con el código VERIFICACION_REQUERIDA si el usuario no está verificado', async () => {
      const res = await solicitar(
        tokenArrendatario,
        cuerpo(dia(10), dia(12), bienVerificadosId),
      ).expect(403);

      expect(res.body).toEqual({
        codigo: 'VERIFICACION_REQUERIDA',
        mensaje: 'Este bien solo se renta a usuarios verificados.',
      });
      expect(await contarReservas(bienVerificadosId)).toBe(0);
    });

    it('con una solicitud de verificación APROBADA sí se encola', async () => {
      await prisma.solicitudVerificacion.create({
        data: { usuarioId: arrendatarioId, estado: 'APROBADA' },
      });

      await solicitar(
        tokenArrendatario,
        cuerpo(dia(10), dia(12), bienVerificadosId),
      ).expect(202);
    });
  });

  it('responde 404 si el bien no existe', async () => {
    await solicitar(
      tokenArrendatario,
      cuerpo(dia(10), dia(12), '00000000-0000-4000-8000-000000000000'),
    ).expect(404);
  });

  it.each([
    ['formato de fecha inválido', { fechaInicio: '10-12-2040' }],
    ['día inexistente', { fechaInicio: '2040-02-30' }],
    ['bienId que no es UUID', { bienId: 'no-es-uuid' }],
    ['campo desconocido', { foo: 'bar' }],
  ])('responde 400 con %s', async (_caso, cambio) => {
    await solicitar(tokenArrendatario, {
      ...cuerpo(dia(10), dia(12)),
      ...cambio,
    }).expect(400);
  });

  it('responde 400 si falta un campo', async () => {
    await solicitar(tokenArrendatario, { bienId }).expect(400);
  });

  it('responde 401 sin sesión', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/reservas')
      .send(cuerpo(dia(10), dia(12)))
      .expect(401);
  });
});
