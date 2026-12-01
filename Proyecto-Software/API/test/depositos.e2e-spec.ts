import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DepositoService } from '@Depositos/services';
import { PrismaService } from '@Prisma/services';
import type { EstadoDeposito, EstadoReserva } from '@PrismaClient';
import { crearApp } from './helpers/crear-app.js';

/**
 * Resolución del depósito (H11, BE-11.1) contra la base real (DATABASE_URL).
 *
 * Por cada caso se crea un bien propio con su reserva y su depósito de 100:
 * la base impide solapar reservas confirmadas o en curso del mismo bien, y así
 * cada caso es independiente. Todo lleva un sufijo único y se borra al final.
 */
describe('Depósito de la reserva (e2e)', () => {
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
  const dueno = usuario('dep_dueno', 'ARRENDADOR');
  const ajeno = usuario('dep_ajeno', 'ARRENDADOR');
  const inquilino = usuario('dep_inq', 'ARRENDATARIO');

  let tokenDueno = '';
  let tokenAjeno = '';
  let tokenInquilino = '';
  let duenoId = '';
  let ajenoId = '';
  let inquilinoId = '';

  const dia = (n: number) => new Date(Date.UTC(2026, 0, n));
  const UUID_INEXISTENTE = '00000000-0000-4000-8000-000000000000';

  const registrarse = async (datos: ReturnType<typeof usuario>) => {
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

  interface OpcionesReserva {
    estado?: EstadoReserva;
    devolucion?: boolean;
    cierreAutomatico?: boolean;
    deposito?: EstadoDeposito | null;
    resolucionAutomatica?: boolean;
  }

  /** Bien del dueño con una reserva del inquilino y, por defecto, su depósito. */
  const crearReserva = async ({
    estado = 'FINALIZADA',
    devolucion = estado === 'FINALIZADA',
    cierreAutomatico = false,
    deposito = 'PENDIENTE',
    resolucionAutomatica = false,
  }: OpcionesReserva = {}) => {
    const bien = await prisma.bien.create({
      data: {
        arrendadorId: duenoId,
        tipo: 'PROPIEDAD',
        categoria: 'Casa',
        titulo: `Bien deposito ${sufijo}`,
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
        arrendatarioId: inquilinoId,
        fechaInicio: dia(1),
        fechaFin: dia(5),
        estado,
        cierreAutomatico,
        finalizadaEn: estado === 'FINALIZADA' ? dia(6) : null,
      },
    });
    if (devolucion) {
      await prisma.devolucion.create({
        data: {
          reservaId: reserva.id,
          registradoPorId: duenoId,
          fechaDevolucion: dia(6),
          estadoFinalBien: 'BUEN_ESTADO',
        },
      });
    }
    if (deposito) {
      await prisma.deposito.create({
        data: {
          reservaId: reserva.id,
          importeOriginal: 100,
          estado: deposito,
          ...(deposito === 'LIBERADO'
            ? {
                importeLiberado: 100,
                resolucionAutomatica,
                fechaResolucion: dia(9),
              }
            : {}),
        },
      });
    }
    return reserva.id;
  };

  const resolver = (
    reservaId: string,
    cuerpo: Record<string, unknown>,
    token: string | null = tokenDueno,
  ) => {
    const peticion = request(app.getHttpServer()).post(
      `/api/v1/reservas/${reservaId}/deposito/resolucion`,
    );
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion.send(cuerpo);
  };

  const depositoDe = (reservaId: string) =>
    prisma.deposito.findUniqueOrThrow({ where: { reservaId } });

  /** El depósito sigue exactamente como se creó: PENDIENTE y sin resolver. */
  const esperarSinResolver = async (reservaId: string) => {
    const deposito = await depositoDe(reservaId);
    expect(deposito).toMatchObject({
      estado: 'PENDIENTE',
      resolucionAutomatica: false,
      fechaResolucion: null,
      resueltoPorId: null,
      justificacion: null,
    });
    expect(deposito.importeRetenido.toNumber()).toBe(0);
    expect(deposito.importeLiberado.toNumber()).toBe(0);
  };

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    ({ token: tokenDueno, id: duenoId } = await registrarse(dueno));
    ({ token: tokenAjeno, id: ajenoId } = await registrarse(ajeno));
    ({ token: tokenInquilino, id: inquilinoId } = await registrarse(inquilino));
  });

  afterAll(async () => {
    // Si beforeAll falló a medias, `prisma` y los ids pueden no existir: no hay
    // que filtrar por una columna UUID con '' ni tapar el error original.
    try {
      if (prisma) {
        await prisma.notificacion.deleteMany({
          where: {
            destinatario: {
              email: {
                in: [dueno.email, inquilino.email, ajeno.email],
              },
            },
          },
        });
        const ids = [duenoId, ajenoId, inquilinoId].filter(Boolean);
        if (ids.length > 0) {
          const deLosBienes = { bien: { arrendadorId: { in: ids } } };
          await prisma.deposito.deleteMany({ where: { reserva: deLosBienes } });
          await prisma.devolucion.deleteMany({
            where: { reserva: deLosBienes },
          });
          await prisma.reserva.deleteMany({ where: deLosBienes });
          await prisma.bien.deleteMany({
            where: { arrendadorId: { in: ids } },
          });
        }
        await prisma.usuario.deleteMany({
          where: {
            email: { in: [dueno.email, ajeno.email, inquilino.email] },
          },
        });
      }
    } finally {
      await app?.close();
    }
  });

  describe('POST /reservas/:reservaId/deposito/resolucion: LIBERAR', () => {
    it('libera todo el saldo y registra quién y cuándo', async () => {
      const reservaId = await crearReserva();
      const antes = Date.now();

      const res = await resolver(reservaId, { accion: 'LIBERAR' }).expect(200);

      expect(res.body).toEqual({
        depositoId: expect.any(String),
        estado: 'LIBERADO',
        importeOriginal: 100,
        importeRetenido: 0,
        importeLiberado: 100,
        justificacion: null,
        fechaResolucion: expect.any(String),
        resueltoPor: duenoId,
      });
      expect(
        new Date(res.body.fechaResolucion).getTime(),
      ).toBeGreaterThanOrEqual(antes - 1000);
      expect(await depositoDe(reservaId)).toMatchObject({
        estado: 'LIBERADO',
        resolucionAutomatica: false,
        resueltoPorId: duenoId,
      });
    });

    it('acepta importeRetenido 0 y guarda la justificación si se envía', async () => {
      const reservaId = await crearReserva();

      const res = await resolver(reservaId, {
        accion: 'LIBERAR',
        importeRetenido: 0,
        justificacion: 'Todo en orden.',
      }).expect(200);

      expect(res.body).toMatchObject({
        estado: 'LIBERADO',
        importeLiberado: 100,
        justificacion: 'Todo en orden.',
      });
    });
  });

  describe('POST /reservas/:reservaId/deposito/resolucion: RETENER', () => {
    it('retiene una parte y libera el resto', async () => {
      const reservaId = await crearReserva();

      const res = await resolver(reservaId, {
        accion: 'RETENER',
        importeRetenido: 25.5,
        justificacion: '  Puerta dañada.  ',
      }).expect(200);

      expect(res.body).toMatchObject({
        estado: 'PARCIALMENTE_RETENIDO',
        importeRetenido: 25.5,
        importeLiberado: 74.5,
        justificacion: 'Puerta dañada.',
        resueltoPor: duenoId,
      });
      const deposito = await depositoDe(reservaId);
      expect(deposito.importeRetenido.toString()).toBe('25.5');
      expect(deposito.importeLiberado.toString()).toBe('74.5');
    });

    it('retener todo el saldo da RETENIDO', async () => {
      const reservaId = await crearReserva();

      const res = await resolver(reservaId, {
        accion: 'RETENER',
        importeRetenido: 100,
        justificacion: 'Bien destruido.',
      }).expect(200);

      expect(res.body).toMatchObject({
        estado: 'RETENIDO',
        importeRetenido: 100,
        importeLiberado: 0,
      });
    });

    it('retener un centavo es una retención parcial', async () => {
      const reservaId = await crearReserva();
      const res = await resolver(reservaId, {
        accion: 'RETENER',
        importeRetenido: 0.01,
        justificacion: 'Mancha.',
      }).expect(200);
      expect(res.body).toMatchObject({
        estado: 'PARCIALMENTE_RETENIDO',
        importeRetenido: 0.01,
        importeLiberado: 99.99,
      });
    });

    it('acepta una justificación de exactamente 500 caracteres', async () => {
      const reservaId = await crearReserva();
      await resolver(reservaId, {
        accion: 'RETENER',
        importeRetenido: 10,
        justificacion: 'a'.repeat(500),
      }).expect(200);
    });

    it('422 si el importe supera el saldo, aunque sea por un centavo', async () => {
      const reservaId = await crearReserva();

      const res = await resolver(reservaId, {
        accion: 'RETENER',
        importeRetenido: 100.01,
        justificacion: 'Demasiado.',
      }).expect(422);

      expect(res.body.message).toBe(
        'El importe a retener supera el saldo disponible del depósito.',
      );
      await esperarSinResolver(reservaId);
    });
  });

  describe('validación del cuerpo (400)', () => {
    it.each([
      ['sin acción', {}],
      ['acción desconocida', { accion: 'DEVOLVER' }],
      ['acción en minúsculas', { accion: 'liberar' }],
      ['RETENER sin importe', { accion: 'RETENER', justificacion: 'x' }],
      [
        'RETENER con importe 0',
        { accion: 'RETENER', importeRetenido: 0, justificacion: 'x' },
      ],
      [
        'RETENER con importe negativo',
        { accion: 'RETENER', importeRetenido: -5, justificacion: 'x' },
      ],
      [
        'importe como texto',
        { accion: 'RETENER', importeRetenido: '10', justificacion: 'x' },
      ],
      [
        'importe con 3 decimales',
        { accion: 'RETENER', importeRetenido: 10.123, justificacion: 'x' },
      ],
      ['RETENER sin justificación', { accion: 'RETENER', importeRetenido: 10 }],
      [
        'RETENER con justificación en blanco',
        { accion: 'RETENER', importeRetenido: 10, justificacion: '   ' },
      ],
      [
        'justificación de 501 caracteres',
        {
          accion: 'RETENER',
          importeRetenido: 10,
          justificacion: 'a'.repeat(501),
        },
      ],
      [
        'LIBERAR con importe a retener',
        { accion: 'LIBERAR', importeRetenido: 10 },
      ],
      ['campo desconocido', { accion: 'LIBERAR', otro: 1 }],
    ])('%s', async (_caso, cuerpo) => {
      const reservaId = await crearReserva();

      await resolver(reservaId, cuerpo).expect(400);

      await esperarSinResolver(reservaId);
    });

    it('400 si el id no es un UUID', async () => {
      await resolver('no-es-uuid', { accion: 'LIBERAR' }).expect(400);
    });
  });

  describe('la renta debe estar FINALIZADA con devolución (422)', () => {
    const mensaje =
      'Debe registrarse la devolución antes de resolver el depósito';

    it.each<[string, OpcionesReserva]>([
      ['EN_CURSO', { estado: 'EN_CURSO' }],
      ['CONFIRMADA', { estado: 'CONFIRMADA' }],
      [
        'FINALIZADA sin devolución',
        { estado: 'FINALIZADA', devolucion: false },
      ],
    ])('reserva %s', async (_caso, opciones) => {
      const reservaId = await crearReserva(opciones);

      const res = await resolver(reservaId, { accion: 'LIBERAR' }).expect(422);

      expect(res.body.message).toBe(mensaje);
      await esperarSinResolver(reservaId);
    });
  });

  describe('depósito ya resuelto (409)', () => {
    it('no se resuelve dos veces y conserva la primera resolución', async () => {
      const reservaId = await crearReserva();
      await resolver(reservaId, {
        accion: 'RETENER',
        importeRetenido: 40,
        justificacion: 'Primera.',
      }).expect(200);

      const res = await resolver(reservaId, { accion: 'LIBERAR' }).expect(409);

      expect(res.body.message).toBe('El depósito ya fue resuelto.');
      expect(await depositoDe(reservaId)).toMatchObject({
        estado: 'PARCIALMENTE_RETENIDO',
        justificacion: 'Primera.',
      });
    });

    it('BE-22.2: resolver dos veces no duplica el aviso', async () => {
      const reservaId = await crearReserva();

      const primera = await resolver(reservaId, { accion: 'LIBERAR' }).expect(
        200,
      );

      await resolver(reservaId, { accion: 'LIBERAR' }).expect(409);

      const avisos = await prisma.notificacion.findMany({
        where: {
          tipoReferencia: 'DEPOSITO_RESUELTO',
          referenciaId: primera.body.depositoId,
        },
      });

      expect(avisos).toHaveLength(1);
    });

    it('un depósito liberado automáticamente no se puede resolver', async () => {
      const reservaId = await crearReserva({
        deposito: 'LIBERADO',
        resolucionAutomatica: true,
      });

      const res = await resolver(reservaId, {
        accion: 'RETENER',
        importeRetenido: 10,
        justificacion: 'Tarde.',
      }).expect(409);

      expect(res.body.message).toBe(
        'El plazo para resolver el depósito venció y fue liberado',
      );
      expect(await depositoDe(reservaId)).toMatchObject({
        estado: 'LIBERADO',
        resolucionAutomatica: true,
      });
    });

    it('cinco resoluciones simultáneas: una gana y el resto recibe 409', async () => {
      const reservaId = await crearReserva();

      const respuestas = await Promise.all(
        Array.from({ length: 5 }, () =>
          resolver(reservaId, { accion: 'LIBERAR' }),
        ),
      );

      expect(respuestas.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409, 409, 409, 409,
      ]);
    });

    it('bloquea la fila del depósito: dos resoluciones que se pisan no ganan las dos', async () => {
      const reservaId = await crearReserva();
      const { id: depositoId } = await depositoDe(reservaId);

      // Una transacción ajena retiene la fila del depósito mientras llegan las
      // dos peticiones, así ambas se encuentran con el depósito PENDIENTE al
      // mismo tiempo. Si el servicio no bloquea la fila antes de leer, las dos
      // lo resuelven y las dos responden 200.
      let fila!: () => void;
      const bloqueada = new Promise<void>((resolve) => (fila = resolve));
      const retencion = prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT 1 FROM "Depositos" WHERE id = ${depositoId}::uuid FOR UPDATE`;
          fila();
          await new Promise((resolve) => setTimeout(resolve, 600));
        },
        { timeout: 10_000 },
      );
      await bloqueada;

      const peticiones = [
        resolver(reservaId, { accion: 'LIBERAR' }),
        resolver(reservaId, {
          accion: 'RETENER',
          importeRetenido: 10,
          justificacion: 'Otra.',
        }),
      ];
      await new Promise((resolve) => setTimeout(resolve, 200));
      await retencion;
      const respuestas = await Promise.all(peticiones);

      expect(respuestas.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409,
      ]);
    });
  });

  describe('permisos', () => {
    it('401 sin token', async () => {
      const reservaId = await crearReserva();
      await resolver(reservaId, { accion: 'LIBERAR' }, null).expect(401);
      await esperarSinResolver(reservaId);
    });

    it('403 para un arrendatario', async () => {
      const reservaId = await crearReserva();
      await resolver(reservaId, { accion: 'LIBERAR' }, tokenInquilino).expect(
        403,
      );
      await esperarSinResolver(reservaId);
    });

    it('403 para otro arrendador que no es dueño del bien', async () => {
      const reservaId = await crearReserva();

      const res = await resolver(
        reservaId,
        { accion: 'LIBERAR' },
        tokenAjeno,
      ).expect(403);

      expect(res.body.message).toBe(
        'No tienes permiso para resolver este depósito.',
      );
      await esperarSinResolver(reservaId);
    });

    it('404 si la reserva no existe', async () => {
      await resolver(UUID_INEXISTENTE, { accion: 'LIBERAR' }).expect(404);
    });

    it('404 si la reserva no tiene depósito', async () => {
      const reservaId = await crearReserva({ deposito: null });
      await resolver(reservaId, { accion: 'LIBERAR' }).expect(404);
    });
  });

  describe('DepositoService.resolver con el actor SISTEMA (BE-10.2)', () => {
    it('libera por completo, sin autor, como liberación automática', async () => {
      // El cierre automático finaliza reservas que nunca tuvieron devolución.
      const reservaId = await crearReserva({
        estado: 'FINALIZADA',
        devolucion: false,
        cierreAutomatico: true,
      });
      const { id } = await depositoDe(reservaId);

      const deposito = await app
        .get(DepositoService)
        .resolver(id, { tipo: 'SISTEMA' }, 'LIBERAR');

      expect(deposito).toMatchObject({
        estado: 'LIBERADO',
        resolucionAutomatica: true,
        resueltoPorId: null,
      });
      expect(deposito.importeRetenido.toNumber()).toBe(0);
      expect(deposito.importeLiberado.toNumber()).toBe(100);
      expect(deposito.fechaResolucion).toBeInstanceOf(Date);
    });

    it('no libera si la reserva no está FINALIZADA', async () => {
      const reservaId = await crearReserva({ estado: 'EN_CURSO' });
      const { id } = await depositoDe(reservaId);

      await expect(
        app.get(DepositoService).resolver(id, { tipo: 'SISTEMA' }, 'LIBERAR'),
      ).rejects.toThrow('Debe registrarse la devolución');
      await esperarSinResolver(reservaId);
    });

    it('un depósito liberado por el sistema ya no lo resuelve el arrendador', async () => {
      const reservaId = await crearReserva({
        estado: 'FINALIZADA',
        devolucion: true,
      });
      const { id } = await depositoDe(reservaId);
      await app
        .get(DepositoService)
        .resolver(id, { tipo: 'SISTEMA' }, 'LIBERAR');

      const res = await resolver(reservaId, { accion: 'LIBERAR' }).expect(409);

      expect(res.body.message).toBe(
        'El plazo para resolver el depósito venció y fue liberado',
      );
    });

    it('BE-22.2: notifica únicamente al arrendatario al liberar el depósito', async () => {
      const reservaId = await crearReserva();

      const respuesta = await resolver(reservaId, { accion: 'LIBERAR' }).expect(
        200,
      );

      const avisos = await prisma.notificacion.findMany({
        where: {
          tipoReferencia: 'DEPOSITO_RESUELTO',
          referenciaId: respuesta.body.depositoId,
        },
      });

      expect(avisos).toHaveLength(1);
      expect(avisos[0]?.destinatarioId).toBe(inquilinoId);
      expect(avisos[0]?.titulo).toBe('Depósito resuelto');
      expect(avisos[0]?.moduloOrigen).toBe('PAGOS');
      expect(avisos[0]?.estado).toBe('NO_LEIDA');
      expect(avisos[0]?.mensaje).toContain('$100.00');
      expect(avisos[0]?.mensaje).toContain('fue liberado');

      expect(
        await prisma.notificacion.count({
          where: {
            destinatarioId: duenoId,
            tipoReferencia: 'DEPOSITO_RESUELTO',
            referenciaId: respuesta.body.depositoId,
          },
        }),
      ).toBe(0);
    });

    it('BE-22.2: notifica la liberación automática del depósito', async () => {
      const reservaId = await crearReserva({
        estado: 'FINALIZADA',
        devolucion: false,
      });

      const deposito = await prisma.deposito.findUniqueOrThrow({
        where: { reservaId },
      });

      const servicio = app.get(DepositoService);

      await servicio.resolver(deposito.id, { tipo: 'SISTEMA' }, 'LIBERAR');

      const avisos = await prisma.notificacion.findMany({
        where: {
          tipoReferencia: 'DEPOSITO_RESUELTO',
          referenciaId: deposito.id,
        },
      });

      expect(avisos).toHaveLength(1);
      expect(avisos[0]?.destinatarioId).toBe(inquilinoId);
      expect(avisos[0]?.mensaje).toContain(
        'liberado automáticamente por vencimiento del plazo',
      );
    });
  });
});
