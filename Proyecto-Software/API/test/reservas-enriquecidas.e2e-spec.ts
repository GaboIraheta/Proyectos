import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from './../src/app.module.js';
import { PrismaService } from '@Prisma/services';
import { EstadoPago } from '@PrismaClient';

describe('BE-6.5 GET /reservas/mias (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';

  const arrendador = {
    nombreUsuario: `enr_dueno_${sufijo}`,
    email: `enr_dueno_${sufijo}@example.com`,
    password,
    rol: 'ARRENDADOR',
  };

  const arrendatario = {
    nombreUsuario: `enr_inq_${sufijo}`,
    email: `enr_inq_${sufijo}@example.com`,
    password,
    rol: 'ARRENDATARIO',
  };

  const otroArrendatario = {
    nombreUsuario: `enr_otro_${sufijo}`,
    email: `enr_otro_${sufijo}@example.com`,
    password,
    rol: 'ARRENDATARIO',
  };

  let arrendadorId = '';
  let arrendatarioId = '';
  let otroArrendatarioId = '';
  let bienId = '';
  let reservaId = '';
  let token = '';

  const registrar = async (usuario: typeof arrendador) => {
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(usuario)
      .expect(201);

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        email: usuario.email,
        password: usuario.password,
      })
      .expect(200);

    return {
      id: login.body.user.id as string,
      token: login.body.accessToken as string,
    };
  };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modulo.createNestApplication();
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

    const dueno = await registrar(arrendador);
    const inquilino = await registrar(arrendatario);
    const otro = await registrar(otroArrendatario);

    arrendadorId = dueno.id;
    arrendatarioId = inquilino.id;
    otroArrendatarioId = otro.id;
    token = inquilino.token;

    const bien = await prisma.bien.create({
      data: {
        arrendadorId,
        tipo: 'PROPIEDAD',
        categoria: 'Casa',
        titulo: `Bien enriquecido ${sufijo}`,
        descripcion: 'Bien de prueba E2E',
        precio: 50,
        unidadCobro: 'NOCHE',
        departamento: 'San Salvador',
        municipio: 'San Salvador',

        fotos: {
          create: {
            url: '/uploads/prueba-enriquecida.jpg',
            orden: 1,
            esPrincipal: true,
          },
        },
      },
    });

    bienId = bien.id;

    const reserva = await prisma.reserva.create({
      data: {
        bienId,
        arrendatarioId,
        fechaInicio: new Date('2030-01-10T00:00:00Z'),
        fechaFin: new Date('2030-01-12T00:00:00Z'),
      },
    });

    reservaId = reserva.id;

    await prisma.pago.create({
      data: {
        reservaId,
        modalidad: 'TARJETA',
        importeAlquiler: 100,
        importeDeposito: 50,
        total: 150,
        estado: EstadoPago.SIMULADO_EXITOSO,
      },
    });

    await prisma.deposito.create({
      data: {
        reservaId,
        importeOriginal: 50,
      },
    });

    // Reserva ajena: no debe aparecer en /mias.
    await prisma.reserva.create({
      data: {
        bienId,
        arrendatarioId: otroArrendatarioId,
        fechaInicio: new Date('2030-02-10T00:00:00Z'),
        fechaFin: new Date('2030-02-12T00:00:00Z'),
      },
    });
  });

  afterAll(async () => {
    if (bienId) {
      await prisma.deposito.deleteMany({
        where: {
          reserva: { bienId },
        },
      });

      await prisma.pago.deleteMany({
        where: {
          reserva: { bienId },
        },
      });

      await prisma.reserva.deleteMany({
        where: { bienId },
      });

      await prisma.fotoBien.deleteMany({
        where: { bienId },
      });

      await prisma.bien.delete({
        where: { id: bienId },
      });
    }

    await prisma.usuario.deleteMany({
      where: {
        email: {
          in: [arrendador.email, arrendatario.email, otroArrendatario.email],
        },
      },
    });

    await app?.close();
  });

  it('devuelve las relaciones enriquecidas desde PostgreSQL', async () => {
    const respuesta = await request(app.getHttpServer())
      .get('/api/v1/reservas/mias')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const reservas = respuesta.body as Array<Record<string, any>>;

    const reserva = reservas.find((item) => item.id === reservaId);

    expect(reserva).toBeDefined();

    if (!reserva) {
      throw new Error(
        `La reserva ${reservaId} no fue devuelta por GET /reservas/mias`,
      );
    }

    expect(reserva).toMatchObject({
      id: reservaId,
      bienId,
      arrendatarioId,

      bien: {
        id: bienId,
        titulo: `Bien enriquecido ${sufijo}`,
        fotoPrincipalUrl: '/uploads/prueba-enriquecida.jpg',
        precio: 50,
        unidadCobro: 'NOCHE',
      },

      arrendatario: {
        id: arrendatarioId,
        nombreUsuario: arrendatario.nombreUsuario,
      },

      arrendador: {
        id: arrendadorId,
        nombreUsuario: arrendador.nombreUsuario,
      },

      pago: {
        estado: 'SIMULADO_EXITOSO',
        total: 150,
      },

      deposito: {
        estado: 'PENDIENTE',
        importeOriginal: 50,
      },

      finalizadaEn: null,
    });

    expect(reserva.pago.id).toEqual(expect.any(String));

    expect(typeof reserva.bien.precio).toBe('number');

    expect(typeof reserva.pago.total).toBe('number');

    expect(typeof reserva.deposito.importeOriginal).toBe('number');
  });

  it('no devuelve reservas de otros arrendatarios', async () => {
    const respuesta = await request(app.getHttpServer())
      .get('/api/v1/reservas/mias')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const reservas = respuesta.body as Array<{
      arrendatarioId: string;
    }>;

    expect(
      reservas.every((reserva) => reserva.arrendatarioId === arrendatarioId),
    ).toBe(true);
  });

  it('rechaza consultas sin autenticación', async () => {
    await request(app.getHttpServer()).get('/api/v1/reservas/mias').expect(401);
  });
});
