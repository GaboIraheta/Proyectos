import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '@Prisma/services';
import type { EstadoReserva } from '@PrismaClient';
import { crearApp } from './helpers/crear-app.js';

/**
 * Registro de la devolución (H10, BE-10.1) contra la base real (DATABASE_URL).
 *
 * Crea un arrendador dueño, otro arrendador, un arrendatario y, por cada
 * reserva de prueba, un bien propio: la base impide solapar reservas
 * confirmadas o en curso del mismo bien, y así cada caso es independiente.
 * Todo lleva un sufijo único y se borra al final.
 */
describe('POST /reservas/:reservaId/devolucion (e2e)', () => {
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
  const dueno = usuario('dev_dueno', 'ARRENDADOR');
  const ajeno = usuario('dev_ajeno', 'ARRENDADOR');
  const inquilino = usuario('dev_inq', 'ARRENDATARIO');

  let tokenDueno = '';
  let tokenAjeno = '';
  let tokenInquilino = '';
  let duenoId = '';
  let ajenoId = '';
  let inquilinoId = '';

  const MS_POR_DIA = 24 * 60 * 60 * 1000;
  const dia = (n: number) => new Date(Date.UTC(2026, 0, n));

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

  /** Crea un bien del dueño con una reserva del inquilino en ese estado. */
  const crearReserva = async (
    estado: EstadoReserva,
    {
      cierreAutomatico = false,
      deposito,
    }: {
      cierreAutomatico?: boolean;
      deposito?: 'PENDIENTE' | 'LIBERADO';
    } = {},
  ) => {
    const bien = await prisma.bien.create({
      data: {
        arrendadorId: duenoId,
        tipo: 'PROPIEDAD',
        categoria: 'Casa',
        titulo: `Bien devolucion ${sufijo}`,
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
    if (deposito) {
      await prisma.deposito.create({
        data: {
          reservaId: reserva.id,
          importeOriginal: 100,
          estado: deposito,
          ...(deposito === 'LIBERADO' ? { importeLiberado: 100 } : {}),
        },
      });
    }
    return reserva.id;
  };

  const cuerpoValido = {
    fechaDevolucion: '2026-01-06T15:30:00Z',
    estadoFinalBien: 'DANADO',
    observaciones: 'Rayón en la puerta.',
  };

  const registrar = (
    reservaId: string,
    cuerpo: Record<string, unknown> = cuerpoValido,
    token: string | null = tokenDueno,
  ) => {
    const peticion = request(app.getHttpServer()).post(
      `/api/v1/reservas/${reservaId}/devolucion`,
    );
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion.send(cuerpo);
  };

  const estadoDe = async (reservaId: string) =>
    prisma.reserva.findUniqueOrThrow({
      where: { id: reservaId },
      select: { estado: true, finalizadaEn: true, cierreAutomatico: true },
    });

  const devolucionesDe = (reservaId: string) =>
    prisma.devolucion.count({ where: { reservaId } });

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
        const ids = [duenoId, ajenoId, inquilinoId].filter(Boolean);
        if (ids.length > 0) {
          const deLosBienes = { bien: { arrendadorId: { in: ids } } };
          await prisma.devolucion.deleteMany({
            where: { reserva: deLosBienes },
          });
          await prisma.deposito.deleteMany({ where: { reserva: deLosBienes } });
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

  describe('registro válido', () => {
    it('responde 201, guarda la devolución y finaliza la reserva', async () => {
      const reservaId = await crearReserva('EN_CURSO');
      const antes = Date.now();

      const res = await registrar(reservaId).expect(201);

      expect(res.body).toEqual({
        devolucionId: expect.any(String),
        reservaId,
        fechaDevolucion: '2026-01-06T15:30:00.000Z',
        estadoFinalBien: 'DANADO',
        registradoPor: duenoId,
        registradoEn: expect.any(String),
        estadoReserva: 'FINALIZADA',
      });

      const devolucion = await prisma.devolucion.findUniqueOrThrow({
        where: { reservaId },
      });
      expect(devolucion).toMatchObject({
        id: res.body.devolucionId,
        registradoPorId: duenoId,
        estadoFinalBien: 'DANADO',
        observaciones: 'Rayón en la puerta.',
      });
      expect(devolucion.fechaDevolucion.toISOString()).toBe(
        '2026-01-06T15:30:00.000Z',
      );
      // Auditoría: queda la fecha y hora en que se registró.
      expect(devolucion.creadoEn.getTime()).toBeGreaterThanOrEqual(
        antes - 1000,
      );
      expect(res.body.registradoEn).toBe(devolucion.creadoEn.toISOString());

      const reserva = await estadoDe(reservaId);
      expect(reserva).toMatchObject({
        estado: 'FINALIZADA',
        cierreAutomatico: false,
      });
      expect(reserva.finalizadaEn!.getTime()).toBeGreaterThanOrEqual(
        antes - 1000,
      );
    });

    it('fija el plazo del depósito PENDIENTE en 3 días desde que finaliza', async () => {
      const reservaId = await crearReserva('EN_CURSO', {
        deposito: 'PENDIENTE',
      });

      await registrar(reservaId).expect(201);

      const { finalizadaEn } = await estadoDe(reservaId);
      const deposito = await prisma.deposito.findUniqueOrThrow({
        where: { reservaId },
      });
      expect(deposito.estado).toBe('PENDIENTE');
      expect(deposito.plazoResolucion!.getTime()).toBe(
        finalizadaEn!.getTime() + 3 * MS_POR_DIA,
      );
    });

    it('registra aunque la reserva no tenga depósito', async () => {
      const reservaId = await crearReserva('EN_CURSO');

      await registrar(reservaId).expect(201);

      expect(await prisma.deposito.count({ where: { reservaId } })).toBe(0);
    });

    it('no toca un depósito que ya no está PENDIENTE', async () => {
      const reservaId = await crearReserva('EN_CURSO', {
        deposito: 'LIBERADO',
      });

      await registrar(reservaId).expect(201);

      const deposito = await prisma.deposito.findUniqueOrThrow({
        where: { reservaId },
      });
      expect(deposito.estado).toBe('LIBERADO');
      expect(deposito.plazoResolucion).toBeNull();
    });

    it('acepta una fecha sin hora y observaciones omitidas', async () => {
      const reservaId = await crearReserva('EN_CURSO');

      await registrar(reservaId, {
        fechaDevolucion: '2026-01-06',
        estadoFinalBien: 'BUEN_ESTADO',
      }).expect(201);

      const devolucion = await prisma.devolucion.findUniqueOrThrow({
        where: { reservaId },
      });
      expect(devolucion.observaciones).toBeNull();
      // Inicio del día en El Salvador (-06:00), no medianoche UTC.
      expect(devolucion.fechaDevolucion.toISOString()).toBe(
        '2026-01-06T06:00:00.000Z',
      );
    });
  });

  describe('detalle de la reserva', () => {
    const detalle = (reservaId: string, token: string) =>
      request(app.getHttpServer())
        .get(`/api/v1/reservas/${reservaId}`)
        .set('Authorization', `Bearer ${token}`);

    it('sin devolución registrada, devolucion es null', async () => {
      const reservaId = await crearReserva('EN_CURSO');

      const res = await detalle(reservaId, tokenDueno).expect(200);

      expect(res.body.devolucion).toBeNull();
    });

    it.each([
      ['el arrendador', () => tokenDueno],
      ['el arrendatario', () => tokenInquilino],
    ])(
      '%s ve fecha, estado final, quién y cuándo se registró',
      async (_quien, token) => {
        const reservaId = await crearReserva('EN_CURSO');
        const registro = await registrar(reservaId).expect(201);

        const res = await detalle(reservaId, token()).expect(200);

        expect(res.body.estado).toBe('FINALIZADA');
        expect(res.body.devolucion).toEqual({
          id: registro.body.devolucionId,
          fechaDevolucion: '2026-01-06T15:30:00.000Z',
          estadoFinalBien: 'DANADO',
          observaciones: 'Rayón en la puerta.',
          registradoPor: duenoId,
          registradoEn: registro.body.registradoEn,
        });
      },
    );
  });

  describe('estado de la reserva', () => {
    it.each(['EN_COLA', 'CONFIRMADA', 'RECHAZADA', 'CANCELADA'] as const)(
      'una reserva %s responde 409 porque el alquiler no ha iniciado',
      async (estado) => {
        const reservaId = await crearReserva(estado);

        const res = await registrar(reservaId).expect(409);

        expect(res.body.message).toBe(
          'No se puede registrar la devolución porque el alquiler no ha iniciado.',
        );
        expect((await estadoDe(reservaId)).estado).toBe(estado);
        expect(await devolucionesDe(reservaId)).toBe(0);
      },
    );

    it('una segunda devolución responde 409 y no cambia nada', async () => {
      const reservaId = await crearReserva('EN_CURSO');
      await registrar(reservaId).expect(201);
      const { finalizadaEn } = await estadoDe(reservaId);

      const res = await registrar(reservaId, {
        ...cuerpoValido,
        estadoFinalBien: 'INCOMPLETO',
      }).expect(409);

      expect(res.body.message).toBe(
        'La devolución de esta reserva ya fue registrada.',
      );
      expect(await devolucionesDe(reservaId)).toBe(1);
      expect(
        (await prisma.devolucion.findUniqueOrThrow({ where: { reservaId } }))
          .estadoFinalBien,
      ).toBe('DANADO');
      expect((await estadoDe(reservaId)).finalizadaEn).toEqual(finalizadaEn);
    });

    it('una reserva cerrada automáticamente responde 409 con su propio mensaje', async () => {
      const reservaId = await crearReserva('FINALIZADA', {
        cierreAutomatico: true,
      });

      const res = await registrar(reservaId).expect(409);

      expect(res.body.message).toBe(
        'La reserva ya fue cerrada automáticamente por vencimiento del plazo.',
      );
      expect(await devolucionesDe(reservaId)).toBe(0);
    });

    it('con peticiones simultáneas solo una se registra y las demás responden 409', async () => {
      const reservaId = await crearReserva('EN_CURSO', {
        deposito: 'PENDIENTE',
      });

      const respuestas = await Promise.all(
        Array.from({ length: 5 }, () => registrar(reservaId)),
      );

      const estados = respuestas.map((r) => r.status).sort((a, b) => a - b);
      expect(estados).toEqual([201, 409, 409, 409, 409]);
      expect(await devolucionesDe(reservaId)).toBe(1);
      expect((await estadoDe(reservaId)).estado).toBe('FINALIZADA');
    });

    it('bloquea la fila de la reserva: dos peticiones que se pisan no dan 500', async () => {
      const reservaId = await crearReserva('EN_CURSO');

      // Una transacción ajena retiene la fila de la reserva mientras llegan
      // las dos peticiones, así ambas se encuentran con la reserva EN_CURSO al
      // mismo tiempo. Si el servicio no bloquea la fila antes de leer, las dos
      // insertan la devolución y la segunda choca con la restricción única
      // (500) en vez de ver la reserva FINALIZADA (409).
      let fila!: () => void;
      const bloqueada = new Promise<void>((resolve) => (fila = resolve));
      const retencion = prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT 1 FROM "Reservas" WHERE id = ${reservaId}::uuid FOR UPDATE`;
          fila();
          await new Promise((resolve) => setTimeout(resolve, 600));
        },
        { timeout: 10_000 },
      );
      await bloqueada;

      const peticiones = [registrar(reservaId), registrar(reservaId)];
      await new Promise((resolve) => setTimeout(resolve, 200));
      await retencion;
      const respuestas = await Promise.all(peticiones);

      expect(respuestas.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      expect(await devolucionesDe(reservaId)).toBe(1);
    });
  });

  describe('permisos', () => {
    it('un arrendatario recibe 403', async () => {
      const reservaId = await crearReserva('EN_CURSO');

      await registrar(reservaId, cuerpoValido, tokenInquilino).expect(403);

      expect((await estadoDe(reservaId)).estado).toBe('EN_CURSO');
      expect(await devolucionesDe(reservaId)).toBe(0);
    });

    it('otro arrendador que no es dueño del bien recibe 403', async () => {
      const reservaId = await crearReserva('EN_CURSO');

      const res = await registrar(reservaId, cuerpoValido, tokenAjeno).expect(
        403,
      );

      expect(res.body.message).toBe(
        'No tienes permiso para registrar esta devolución.',
      );
      expect((await estadoDe(reservaId)).estado).toBe('EN_CURSO');
      expect(await devolucionesDe(reservaId)).toBe(0);
    });

    it('sin token responde 401', async () => {
      const reservaId = await crearReserva('EN_CURSO');

      await registrar(reservaId, cuerpoValido, null).expect(401);

      expect(await devolucionesDe(reservaId)).toBe(0);
    });

    it('quien registra sale del token: registradoPor en el cuerpo se rechaza', async () => {
      const reservaId = await crearReserva('EN_CURSO');

      await registrar(reservaId, {
        ...cuerpoValido,
        registradoPor: ajenoId,
      }).expect(400);

      expect(await devolucionesDe(reservaId)).toBe(0);
    });
  });

  describe('validación', () => {
    it('una reserva que no existe responde 404', async () => {
      const res = await registrar(
        '00000000-0000-4000-8000-000000000000',
      ).expect(404);

      expect(res.body.message).toBe('La reserva no existe.');
    });

    it('un id que no es UUID responde 400', async () => {
      await registrar('no-es-uuid').expect(400);
    });

    it('una fecha futura responde 422 y la reserva sigue EN_CURSO', async () => {
      const reservaId = await crearReserva('EN_CURSO');
      const manana = new Date(Date.now() + MS_POR_DIA).toISOString();

      const res = await registrar(reservaId, {
        ...cuerpoValido,
        fechaDevolucion: manana,
      }).expect(422);

      expect(res.body.message).toBe(
        'La fecha de devolución no puede ser futura.',
      );
      expect((await estadoDe(reservaId)).estado).toBe('EN_CURSO');
      expect(await devolucionesDe(reservaId)).toBe(0);
    });

    it.each([
      ['sin cuerpo', {}],
      ['sin fecha', { estadoFinalBien: 'BUEN_ESTADO' }],
      ['sin estado final', { fechaDevolucion: '2026-01-06' }],
      ['fecha inválida', { ...cuerpoValido, fechaDevolucion: '2026-02-30' }],
      [
        'hora sin zona',
        { ...cuerpoValido, fechaDevolucion: '2026-01-06T15:30:00' },
      ],
      [
        'estado final desconocido',
        { ...cuerpoValido, estadoFinalBien: 'ROTO' },
      ],
      [
        'observaciones de 501 caracteres',
        { ...cuerpoValido, observaciones: 'a'.repeat(501) },
      ],
    ])('responde 400 %s', async (_caso, cuerpo) => {
      const reservaId = await crearReserva('EN_CURSO');

      await registrar(reservaId, cuerpo).expect(400);

      expect((await estadoDe(reservaId)).estado).toBe('EN_CURSO');
      expect(await devolucionesDe(reservaId)).toBe(0);
    });

    it('acepta observaciones de exactamente 500 caracteres', async () => {
      const reservaId = await crearReserva('EN_CURSO');

      await registrar(reservaId, {
        ...cuerpoValido,
        observaciones: 'a'.repeat(500),
      }).expect(201);
    });
  });
});
