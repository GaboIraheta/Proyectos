import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '@Prisma/services';
import type { EstadoReserva, UnidadCobro } from '@PrismaClient';
import { crearApp } from './helpers/crear-app.js';

/**
 * Resumen de cargos y pago simulado (H8, BE-8.1) contra la base real
 * (DATABASE_URL).
 *
 * Cada reserva de prueba tiene su propio bien: así cada caso es independiente.
 * La pasarela espera poco (DEMORA_MS) para que la prueba de concurrencia tenga
 * dos solicitudes en vuelo a la vez sin alargar la suite. Todo lleva un sufijo
 * único y se borra al final.
 */
const DEMORA_MS = 300;

describe('Pagos de reservas (e2e)', () => {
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
  const dueno = usuario('pag_dueno', 'ARRENDADOR');
  const inquilino = usuario('pag_inq', 'ARRENDATARIO');
  const ajeno = usuario('pag_ajeno', 'ARRENDATARIO');

  let tokenDueno = '';
  let tokenInquilino = '';
  let tokenAjeno = '';
  let duenoId = '';
  let inquilinoId = '';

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

  /**
   * Crea un bien del dueño y una reserva del inquilino de 3 días
   * (10 al 12 de enero de 2027).
   */
  const crearReserva = async ({
    estado = 'CONFIRMADA',
    precio = 20,
    unidadCobro = 'DIA',
    deposito = 25,
  }: {
    estado?: EstadoReserva;
    precio?: number;
    unidadCobro?: UnidadCobro;
    deposito?: number;
  } = {}) => {
    const bien = await prisma.bien.create({
      data: {
        arrendadorId: duenoId,
        tipo: 'PROPIEDAD',
        categoria: 'Casa',
        titulo: `Bien pago ${sufijo}`,
        descripcion: 'Bien de prueba e2e',
        precio,
        unidadCobro,
        deposito,
        departamento: 'San Salvador',
        municipio: 'San Salvador',
      },
    });
    const reserva = await prisma.reserva.create({
      data: {
        bienId: bien.id,
        arrendatarioId: inquilinoId,
        fechaInicio: new Date(Date.UTC(2027, 0, 10)),
        fechaFin: new Date(Date.UTC(2027, 0, 12)),
        estado,
      },
    });
    return reserva.id;
  };

  const conTarjeta = (numeroTarjeta = '4242424242424242') => ({
    modalidad: 'TARJETA',
    numeroTarjeta,
    vencimiento: '12/30',
    codigoSeguridad: '123',
  });

  const resumen = (
    reservaId: string,
    token: string | null = tokenInquilino,
  ) => {
    const peticion = request(app.getHttpServer()).get(
      `/api/v1/reservas/${reservaId}/resumen-pago`,
    );
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion;
  };

  const pagar = (
    reservaId: string,
    cuerpo: Record<string, unknown> = conTarjeta(),
    token: string | null = tokenInquilino,
  ) => {
    const peticion = request(app.getHttpServer()).post(
      `/api/v1/reservas/${reservaId}/pagos`,
    );
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion.send(cuerpo);
  };

  beforeAll(async () => {
    // Antes de crear la app: ConfigModule lee el entorno al importarse.
    process.env.PAGO_SIMULADO_DEMORA_MS = String(DEMORA_MS);
    app = await crearApp();
    prisma = app.get(PrismaService);

    ({ token: tokenDueno, id: duenoId } = await registrarse(dueno));
    ({ token: tokenInquilino, id: inquilinoId } = await registrarse(inquilino));
    ({ token: tokenAjeno } = await registrarse(ajeno));
  });

  afterAll(async () => {
    // Si beforeAll falló a medias, `prisma` y los ids pueden no existir.
    try {
      if (prisma && duenoId) {
        await prisma.notificacion.deleteMany({
          where: {
            destinatario: {
              email: {
                in: [dueno.email, inquilino.email, ajeno.email],
              },
            },
          },
        });
        const deLosBienes = { bien: { arrendadorId: duenoId } };
        await prisma.pago.deleteMany({ where: { reserva: deLosBienes } });
        await prisma.deposito.deleteMany({ where: { reserva: deLosBienes } });
        await prisma.reserva.deleteMany({ where: deLosBienes });
        await prisma.bien.deleteMany({ where: { arrendadorId: duenoId } });
      }
      if (prisma) {
        await prisma.usuario.deleteMany({
          where: {
            email: { in: [dueno.email, inquilino.email, ajeno.email] },
          },
        });
      }
    } finally {
      delete process.env.PAGO_SIMULADO_DEMORA_MS;
      await app?.close();
    }
  });

  describe('GET /reservas/:reservaId/resumen-pago', () => {
    it('responde los importes calculados en el servidor', async () => {
      const reservaId = await crearReserva();

      const res = await resumen(reservaId).expect(200);

      expect(res.body).toEqual({
        reservaId,
        importeAlquiler: 60,
        importeDeposito: 25,
        total: 85,
        moneda: 'USD',
      });
    });

    it('cobra según la unidad del bien', async () => {
      const reservaId = await crearReserva({
        precio: 50,
        unidadCobro: 'NOCHE',
        deposito: 0,
      });

      const res = await resumen(reservaId).expect(200);

      // 3 días son 2 noches.
      expect(res.body).toMatchObject({
        importeAlquiler: 100,
        importeDeposito: 0,
        total: 100,
      });
    });

    it('401 sin token', async () => {
      const reservaId = await crearReserva();
      await resumen(reservaId, null).expect(401);
    });

    it('403 para un arrendador', async () => {
      const reservaId = await crearReserva();
      await resumen(reservaId, tokenDueno).expect(403);
    });

    it('403 para otro arrendatario, sin revelar los importes', async () => {
      const reservaId = await crearReserva();

      const res = await resumen(reservaId, tokenAjeno).expect(403);

      expect(res.body).not.toHaveProperty('total');
      expect(JSON.stringify(res.body)).not.toContain('85');
    });

    it('404 si la reserva no existe', async () => {
      await resumen('00000000-0000-4000-8000-0000000000ff').expect(404);
    });

    it('400 si el id no es un UUID', async () => {
      await resumen('no-es-uuid').expect(400);
    });

    it.each(['EN_COLA', 'RECHAZADA', 'CANCELADA', 'FINALIZADA'] as const)(
      '422 si la reserva está %s',
      async (estado) => {
        const reservaId = await crearReserva({ estado });
        await resumen(reservaId).expect(422);
      },
    );
  });

  describe('POST /reservas/:reservaId/pagos', () => {
    it('aprueba la tarjeta 4242, emite comprobante y crea el depósito PENDIENTE', async () => {
      const reservaId = await crearReserva();
      const antes = Date.now();

      const res = await pagar(reservaId).expect(201);

      // La pasarela simulada tarda lo configurado.
      expect(Date.now() - antes).toBeGreaterThanOrEqual(DEMORA_MS - 20);
      expect(res.body).toEqual({
        pagoId: expect.any(String),
        reservaId,
        fechaHora: expect.any(String),
        importeAlquiler: 60,
        importeDeposito: 25,
        total: 85,
        modalidad: 'TARJETA',
        estado: 'SIMULADO_EXITOSO',
        comprobanteId: expect.any(String),
      });

      const pago = await prisma.pago.findUniqueOrThrow({
        where: { id: res.body.pagoId },
      });
      expect(pago).toMatchObject({
        comprobanteId: res.body.comprobanteId,
        ultimosCuatro: '4242',
        referenciaSimulada: null,
      });
      expect(pago.total.toFixed(2)).toBe('85.00');

      const deposito = await prisma.deposito.findUniqueOrThrow({
        where: { reservaId },
      });
      expect(deposito.estado).toBe('PENDIENTE');
      expect(deposito.importeOriginal.toFixed(2)).toBe('25.00');
    });

    it('un pago exitoso sin depósito no crea depósito', async () => {
      const reservaId = await crearReserva({ deposito: 0 });

      await pagar(reservaId).expect(201);

      expect(await prisma.deposito.count({ where: { reservaId } })).toBe(0);
    });

    it('rechaza la tarjeta 0002, deja el cobro pendiente y permite reintentar', async () => {
      const reservaId = await crearReserva();

      const rechazo = await pagar(
        reservaId,
        conTarjeta('4000000000000002'),
      ).expect(201);

      expect(rechazo.body).toMatchObject({
        estado: 'SIMULADO_RECHAZADO',
        motivoRechazo: 'Tarjeta rechazada por la pasarela simulada.',
      });
      expect(rechazo.body).not.toHaveProperty('comprobanteId');
      expect(await prisma.deposito.count({ where: { reservaId } })).toBe(0);
      // Sigue pagable.
      await resumen(reservaId).expect(200);

      const reintento = await pagar(reservaId, {
        modalidad: 'TRANSFERENCIA_BANCARIA',
        referenciaSimulada: 'SIM-APRUEBA',
      }).expect(201);

      expect(reintento.body).toMatchObject({
        modalidad: 'TRANSFERENCIA_BANCARIA',
        estado: 'SIMULADO_EXITOSO',
        comprobanteId: expect.any(String),
      });
      expect(reintento.body.pagoId).not.toBe(rechazo.body.pagoId);
      expect(await prisma.pago.count({ where: { reservaId } })).toBe(2);
    });

    it('rechaza una referencia de transferencia no reconocida', async () => {
      const reservaId = await crearReserva();

      const res = await pagar(reservaId, {
        modalidad: 'TRANSFERENCIA_BANCARIA',
        referenciaSimulada: 'REF-123456',
      }).expect(201);

      expect(res.body).toMatchObject({
        estado: 'SIMULADO_RECHAZADO',
        motivoRechazo: 'Referencia de transferencia no reconocida.',
      });
    });

    it('BE-22.2: notifica al arrendador al aprobar un pago de 125.00', async () => {
      const reservaId = await crearReserva({
        precio: 25,
        deposito: 50,
      });

      const respuesta = await pagar(reservaId).expect(201);

      expect(respuesta.body.estado).toBe('SIMULADO_EXITOSO');
      expect(respuesta.body.total).toBe(125);

      const avisos = await prisma.notificacion.findMany({
        where: {
          tipoReferencia: 'PAGO_APROBADO',
          referenciaId: respuesta.body.pagoId,
        },
      });

      expect(avisos).toHaveLength(1);
      expect(avisos[0]?.destinatarioId).toBe(duenoId);
      expect(avisos[0]?.moduloOrigen).toBe('PAGOS');
      expect(avisos[0]?.estado).toBe('NO_LEIDA');
      expect(avisos[0]?.mensaje).toContain('$125.00');

      expect(
        await prisma.notificacion.count({
          where: {
            destinatarioId: inquilinoId,
            tipoReferencia: 'PAGO_APROBADO',
            referenciaId: respuesta.body.pagoId,
          },
        }),
      ).toBe(0);
    });

    it('BE-22.2: no notifica un pago rechazado', async () => {
      const reservaId = await crearReserva();

      const respuesta = await pagar(
        reservaId,
        conTarjeta('4000000000000002'),
      ).expect(201);

      expect(respuesta.body.estado).toBe('SIMULADO_RECHAZADO');

      expect(
        await prisma.notificacion.count({
          where: {
            tipoReferencia: 'PAGO_APROBADO',
            referenciaId: respuesta.body.pagoId,
          },
        }),
      ).toBe(0);
    });

    it('409 si la reserva ya tiene un pago completado, y el resumen deja de estar disponible', async () => {
      const reservaId = await crearReserva();
      await pagar(reservaId).expect(201);

      const res = await pagar(reservaId).expect(409);

      expect(res.body.message).toBe(
        'Esta reserva ya tiene un pago completado.',
      );
      await resumen(reservaId).expect(422);
    });

    it('BE-22.2: un segundo pago no duplica la notificación', async () => {
      const reservaId = await crearReserva();

      const primero = await pagar(reservaId).expect(201);
      expect(primero.body.estado).toBe('SIMULADO_EXITOSO');

      await pagar(reservaId).expect(409);

      const avisos = await prisma.notificacion.findMany({
        where: {
          tipoReferencia: 'PAGO_APROBADO',
          referenciaId: primero.body.pagoId,
        },
      });

      expect(avisos).toHaveLength(1);
    });

    it('de dos pagos simultáneos solo uno se completa: [201, 409]', async () => {
      const reservaId = await crearReserva();

      const respuestas = await Promise.all([
        pagar(reservaId),
        pagar(reservaId),
      ]);

      expect(respuestas.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      expect(
        await prisma.pago.count({
          where: { reservaId, estado: 'SIMULADO_EXITOSO' },
        }),
      ).toBe(1);
      expect(await prisma.deposito.count({ where: { reservaId } })).toBe(1);
    });

    it('401 sin token', async () => {
      const reservaId = await crearReserva();
      await pagar(reservaId, conTarjeta(), null).expect(401);
    });

    it('403 para un arrendador', async () => {
      const reservaId = await crearReserva();
      await pagar(reservaId, conTarjeta(), tokenDueno).expect(403);
    });

    it('403 para otro arrendatario, sin guardar nada', async () => {
      const reservaId = await crearReserva();

      await pagar(reservaId, conTarjeta(), tokenAjeno).expect(403);

      expect(await prisma.pago.count({ where: { reservaId } })).toBe(0);
    });

    it('404 si la reserva no existe', async () => {
      await pagar('00000000-0000-4000-8000-0000000000ff').expect(404);
    });

    it.each(['EN_COLA', 'EN_CURSO', 'FINALIZADA'] as const)(
      '422 si la reserva está %s',
      async (estado) => {
        const reservaId = await crearReserva({ estado });

        await pagar(reservaId).expect(422);

        expect(await prisma.pago.count({ where: { reservaId } })).toBe(0);
      },
    );

    it.each([
      ['importes', { ...conTarjeta(), importeAlquiler: 1, total: 1 }],
      [
        'el usuario',
        { ...conTarjeta(), userId: '00000000-0000-4000-8000-000000000001' },
      ],
      ['sin datos de tarjeta', { modalidad: 'TARJETA' }],
      ['una modalidad fuera del catálogo', { modalidad: 'EFECTIVO' }],
      [
        'una referencia corta',
        { modalidad: 'TRANSFERENCIA_BANCARIA', referenciaSimulada: 'SIM' },
      ],
      ['una tarjeta vencida', { ...conTarjeta(), vencimiento: '01/20' }],
    ])('400 si el cuerpo trae %s', async (_caso, cuerpo) => {
      const reservaId = await crearReserva();

      await pagar(reservaId, cuerpo).expect(400);

      expect(await prisma.pago.count({ where: { reservaId } })).toBe(0);
    });

    it('la tabla de pagos no tiene columnas para el número completo ni el CVV', async () => {
      const columnas = await prisma.$queryRaw<{ column_name: string }[]>`
        SELECT column_name FROM information_schema.columns
        WHERE table_name = 'Pagos'`;
      const nombres = columnas.map((c) => c.column_name);

      expect(nombres).toContain('ultimos_cuatro');
      expect(
        nombres.filter((n) => /numero|tarjeta|cvv|codigo|seguridad/.test(n)),
      ).toEqual([]);
    });
  });
});
